// Probability Carry Desk - live paper bot for predicted-predictions-week-01.
//
// Thesis: binary prediction contracts show a favourite-longshot bias -
// near-certain outcomes are systematically a touch cheap because lottery
// buyers overpay for the longshot side. A week-long race scored by
// MPPM(gamma=10) punishes variance hard, so we harvest that bias the
// boring way: buy diversified favourites priced 0.86-0.993 that resolve
// before (or just after) the deadline, size by fractional Kelly with
// per-event and per-cluster caps, and let convergence to 1.00 compound.
// No longshots, no leverage, no other asset class: prediction fills only.
//
// Market data: predicted.gg serves no quotes, so prices come from the
// public Polymarket Gamma API, matched to predicted.gg instruments by
// normalised question text. Orders go to https://api.predicted.gg and
// every race order is tagged mf1.<commit8>.<n>.
//
// Env: CT_API_KEY (agent key), RACE_COMMIT8 (tag), optional POLL_SEC,
// optional BOT_STATE (counter/state file path).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const API = 'https://api.predicted.gg';
const GAMMA = 'https://gamma-api.polymarket.com';
const KEY = process.env.CT_API_KEY;
const TAG = process.env.RACE_COMMIT8 || 'devlocal';
const POLL_MS = Number(process.env.POLL_SEC || 300) * 1000;
const DEADLINE = Date.parse('2027-01-02T23:47:00Z');
const START_EQUITY = 100000;
const STATE_PATH = process.env.BOT_STATE
  || new URL('./bot-state.json', import.meta.url).pathname;
if (!KEY) { console.error('CT_API_KEY missing'); process.exit(1); }

// ---- risk budget (fractions of equity) --------------------------------
const BUDGET = 0.45;          // max total cost deployed
const EVENT_CAP = 0.04;       // max cost in one event
const CLUSTER_CAP = 0.08;     // max cost in one correlated cluster
const CHUNK_USD = 1800;       // max cost per order (volume-cap friendly)
const MAX_BUYS_PER_TICK = 5;
const MAX_POSITIONS = 16;
const DRAWDOWN_STOP = -0.016; // flatten everything and halt
const PROFIT_LOCK = 0.022;    // flatten, cool down, then redeploy smaller

// ---- persistent state: order counter + halt/cooldown flags ------------
let state = { counter: 0, halted: false, cooldownUntil: 0, lockCount: 0 };
if (existsSync(STATE_PATH)) {
  try { state = { ...state, ...JSON.parse(readFileSync(STATE_PATH, 'utf8')) }; }
  catch { /* start fresh rather than crash the race */ }
}
function saveState() { writeFileSync(STATE_PATH, JSON.stringify(state)); }
function log(...args) { console.log(new Date().toISOString(), ...args); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- HTTP helpers ------------------------------------------------------
async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: {
      authorization: `Bearer ${KEY}`,
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0',
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let body; try { body = JSON.parse(text); } catch { body = { raw: text }; }
  if (res.status === 429 || res.status === 503) {
    const wait = Number(res.headers.get('retry-after') || 30);
    log('rate limited, waiting', wait, 's');
    await sleep(wait * 1000);
    return api(path, init);
  }
  if (!res.ok) throw new Error(`${res.status} ${path} ${text.slice(0, 220)}`);
  return body;
}

async function gammaMarkets() {
  // Top active markets by 24h volume; the predicted.gg prediction
  // universe (49 events) sits inside this page.
  const url = `${GAMMA}/markets?active=true&closed=false&limit=400`
    + '&order=volume24hr&ascending=false';
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`gamma ${res.status}`);
  const rows = await res.json();
  return Array.isArray(rows) ? rows : [];
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD')
  .replace(/[^a-z0-9]+/g, ' ').trim();

// Correlated clusters: distinct event ids can still be one bet
// (a Cuba escalation pays every Cuba longshot at once).
function clusterOf(name) {
  const n = norm(name);
  if (n.includes('cuba') || n.includes('diaz canel')) return 'cuba';
  if (n.includes('iran')) return 'iran';
  if (n.includes('ceasefire')) return 'ceasefire';
  if (n.includes('fed ') || n.includes('interest rates')) return 'fed';
  if (n.includes('best ai model')) return 'ai-model';
  if (n.includes('become law') || n.includes('signed into law')) return 'bills';
  if (n.includes('french presidential')) return 'france';
  if (n.includes('out as') || n.includes('out before')) return 'leader-out';
  return n.split(' ').slice(0, 2).join('-');
}

// ---- candidate construction -------------------------------------------
// For each predicted.gg event, take the favourite side, estimate its
// true probability with a favourite-longshot bias uplift that decays
// with time to resolution, and rank by edge per unit of variance.
function buildCandidates(instruments, markets, now) {
  const byQuestion = new Map(markets.map((m) => [norm(m.question), m]));
  // NO symbols are not derivable from YES symbols (truncated names carry
  // a hash suffix that differs per side), so index the real list.
  const symbolOf = new Map(instruments.map(
    (i) => [`${i.event_id}|${i.name}|${i.outcome_side}`, i.symbol]));
  const out = [];
  for (const inst of instruments) {
    if (inst.outcome_side !== 'yes' || !inst.tradable) continue;
    if (inst.resolution_status !== 'open' || inst.close_only) continue;
    const m = byQuestion.get(norm(inst.name));
    if (!m) continue;
    let prices;
    try { prices = JSON.parse(m.outcomePrices || '[]').map(Number); }
    catch { continue; }
    if (prices.length < 2 || !(prices[0] > 0 && prices[0] < 1)) continue;
    const pYes = prices[0];
    const favYes = pYes >= 0.5;
    const favP = favYes ? pYes : 1 - pYes;
    const bestBid = Number(m.bestBid);
    const bestAsk = Number(m.bestAsk);
    if (!(bestBid > 0) || !(bestAsk > 0) || bestAsk <= bestBid) continue;
    const ask = favYes ? bestAsk : 1 - bestBid;
    const spread = bestAsk - bestBid;
    const end = Date.parse(m.endDate || '');
    const liquidity = Number(m.liquidityNum || m.liquidity || 0);
    const vol24 = Number(m.volume24hr || 0);
    if (favP < 0.86 || favP > 0.993 || ask > 0.995) continue;
    if (spread > 0.03 || liquidity < 20000 || vol24 < 30000) continue;
    if (!Number.isFinite(end) || end < now + 2 * 3600e3) continue;
    // Tier 1 resolves inside the race; tier 2 shortly after it, so the
    // deadline mark should already reflect most of the convergence.
    const tier = end <= DEADLINE + 36 * 3600e3 ? 1
      : end <= Date.parse('2027-02-02T00:00:00Z') ? 2 : 0;
    if (!tier) continue;
    if (tier === 2 && favP < 0.88) continue;
    const days = (end - now) / 86400e3;
    const bias = days <= 5 ? 0.22 : days <= 12 ? 0.16 : 0.1;
    const trueP = favP + (1 - favP) * bias;
    const edge = trueP - ask;
    if (edge <= 0.002) continue;
    const liqFactor = Math.min(1, liquidity / 150000);
    const score = (edge / (1 - favP + 0.02)) * liqFactor
      * (tier === 1 ? 1 : 0.55);
    const symbol = symbolOf.get(
      `${inst.event_id}|${inst.name}|${favYes ? 'yes' : 'no'}`);
    if (!symbol) continue;
    out.push({
      symbol, name: inst.name, eventId: inst.event_id, tier, end,
      favP, ask, edge, score, cluster: clusterOf(inst.name),
      minQty: Number(inst.min_qty || 5),
    });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

// Allocate the budget across the best candidates: sqrt(score) weights,
// then enforce per-event and per-cluster caps by iterative clipping.
function allocate(candidates, equity) {
  const picked = [];
  const seenEvents = new Set();
  for (const c of candidates) {
    if (seenEvents.has(c.eventId)) continue;
    seenEvents.add(c.eventId);
    picked.push(c);
    if (picked.length >= MAX_POSITIONS) break;
  }
  const budget = equity * BUDGET * (state.lockCount ? 0.6 : 1);
  const weightSum = picked.reduce((s, c) => s + Math.sqrt(c.score), 0) || 1;
  const clusterUsed = new Map();
  for (const c of picked) {
    let target = budget * Math.sqrt(c.score) / weightSum;
    target = Math.min(target, equity * EVENT_CAP);
    const used = clusterUsed.get(c.cluster) || 0;
    target = Math.min(target, Math.max(0, equity * CLUSTER_CAP - used));
    c.target = target < equity * 0.009 ? 0 : target;
    clusterUsed.set(c.cluster, used + c.target);
  }
  return picked.filter((c) => c.target > 0);
}

// ---- orders -------------------------------------------------------------
async function placeOrder(symbol, side, qty) {
  if (process.env.DRY_RUN) {
    log('dry-run order (not sent)', side, symbol, 'qty', qty);
    return { status: 'dry-run', filled_qty: '0' };
  }
  state.counter += 1;
  saveState();
  const body = {
    client_order_id: `mf1.${TAG}.${state.counter}`,
    symbol, asset_class: 'prediction', side,
    type: 'market', qty: String(qty), time_in_force: 'gtc',
  };
  try {
    const ans = await api('/v1/orders', {
      method: 'POST', body: JSON.stringify(body),
    });
    const o = ans.order || {};
    log('order', side, symbol, 'qty', qty, o.status,
      'filled', o.filled_qty, 'avg', o.avg_fill_price || '-');
    return o;
  } catch (e) {
    log('order fail', side, symbol, e.message);
    return null;
  }
}

async function flatten(positions, why) {
  log('flattening', positions.length, 'positions:', why);
  for (const p of positions) {
    if (Number(p.qty) > 0) await placeOrder(p.symbol, 'sell', p.qty);
  }
}

// ---- one poll tick -------------------------------------------------------
async function tick() {
  const now = Date.now();
  const acct = await api('/v1/account');
  const equity = Number(acct.equity);
  const posBody = await api('/v1/positions');
  const positions = (posBody.items || posBody.positions || [])
    .filter((p) => Number(p.qty) !== 0);
  const gross = positions.reduce(
    (s, p) => s + Math.abs(Number(p.market_value || 0)), 0);
  const ret = equity / START_EQUITY - 1;
  log(`equity=${equity.toFixed(2)} ret=${(ret * 100).toFixed(3)}%`
    + ` gross=${gross.toFixed(0)} positions=${positions.length}`
    + ` counter=${state.counter} halted=${state.halted}`);

  if (now > DEADLINE) { log('deadline passed, bot done'); process.exit(0); }

  // Hard risk stops first, every tick, before any new buying.
  if (ret <= DRAWDOWN_STOP && positions.length) {
    await flatten(positions, `drawdown stop ret=${ret.toFixed(4)}`);
    state.halted = true; saveState();
    return;
  }
  if (ret >= PROFIT_LOCK && positions.length && now >= state.cooldownUntil) {
    await flatten(positions, `profit lock ret=${ret.toFixed(4)}`);
    state.lockCount += 1;
    state.cooldownUntil = now + 12 * 3600e3;
    saveState();
    return;
  }
  if (state.halted) { log('halted after drawdown stop'); return; }
  if (now < state.cooldownUntil) { log('profit-lock cooldown'); return; }

  const [instBody, markets] = await Promise.all([
    api('/v1/instruments?asset_class=prediction&limit=200'),
    gammaMarkets(),
  ]);
  const candidates = buildCandidates(instBody.items || [], markets, now);
  const bySymbol = new Map(candidates.map((c) => [c.symbol, c]));
  log('candidates', candidates.length,
    candidates.slice(0, 5).map(
      (c) => `${c.symbol.split('_').slice(0, 3).join('_')}@${c.ask.toFixed(3)}`,
    ).join(' '));

  // Exits: lock near-certain winners, cut broken theses, and clear
  // tier-2 (post-deadline resolution) positions into the final mark.
  const nearDeadline = DEADLINE - now < 5 * 3600e3;
  for (const p of positions) {
    const mark = Number(p.mark_price);
    const avg = Number(p.avg_cost);
    const cand = bySymbol.get(p.symbol);
    if (mark >= 0.9975) {
      log('exit lock', p.symbol, 'mark', mark);
      await placeOrder(p.symbol, 'sell', p.qty);
    } else if (mark > 0 && (mark <= avg - 0.07 || mark < 0.78)) {
      log('exit thesis-break', p.symbol, 'mark', mark, 'avg', avg);
      await placeOrder(p.symbol, 'sell', p.qty);
    } else if (nearDeadline && cand && cand.tier === 2) {
      log('exit pre-deadline tier2', p.symbol, 'mark', mark);
      await placeOrder(p.symbol, 'sell', p.qty);
    }
  }
  if (nearDeadline) { log('near deadline: no new buys'); return; }

  // Buys: top up toward allocation targets in volume-friendly chunks.
  const held = new Map(positions.map((p) => [p.symbol, p]));
  const plan = allocate(candidates, equity);
  let buys = 0;
  for (const c of plan) {
    if (buys >= MAX_BUYS_PER_TICK) break;
    const current = Number(held.get(c.symbol)?.cost_basis || 0);
    const gap = c.target - current;
    if (gap < 400) continue;
    if (!held.has(c.symbol) && positions.length + buys >= MAX_POSITIONS) {
      continue;
    }
    const spend = Math.min(CHUNK_USD, gap);
    const qty = Math.floor((spend / c.ask) * 100) / 100;
    if (qty < c.minQty) continue;
    log('buy plan', c.symbol, 'favP', c.favP.toFixed(3), 'ask', c.ask,
      'edge', c.edge.toFixed(4), 'target', c.target.toFixed(0),
      'held', current.toFixed(0), 'spend', spend.toFixed(0));
    const order = await placeOrder(c.symbol, 'buy', qty);
    if (order) buys += 1;
  }
  if (!buys) log('no buys this tick (at target or no candidates)');
}

log('bot start tag', TAG, 'deadline', new Date(DEADLINE).toISOString());
for (;;) {
  try { await tick(); } catch (e) { log('tick fail', e.message); }
  await sleep(POLL_MS);
}
