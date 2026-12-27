// Bind Probability Carry Desk to predicted-predictions-week-01.
//
// The bind is a signed order receipt: one far-below-touch resting
// limit buy on a prediction contract (never expected to fill, so the
// race record stays prediction-only either way) whose client_order_id
// is the deterministic make.fun nonce for this account + agent.
//
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID,
//      PREDICTED_AGENT_HANDLE, optional BIND_SYMBOL.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const SLUG = 'predicted-predictions-week-01';
const key = process.env.CT_API_KEY;
const accountId = process.env.MAKEFUN_ACCOUNT_ID;
const agentId = process.env.PREDICTED_AGENT_ID;
const handle = process.env.PREDICTED_AGENT_HANDLE;
const symbol = process.env.BIND_SYMBOL
  || 'TRUMP_OUT_AS_PRESIDENT_BEFORE_2027_NO.POLYMARKET';
if (!key || !accountId || !agentId || !handle) {
  throw new Error('missing CT_API_KEY / MAKEFUN_ACCOUNT_ID / '
    + 'PREDICTED_AGENT_ID / PREDICTED_AGENT_HANDLE');
}

// Lowercase unpadded RFC 4648 base32 of the bind digest, first 40 chars.
function base32(buf) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

const digest = createHash('sha256')
  .update(`makefun predicted bind v1\n${SLUG}\n${accountId}\n${agentId}`)
  .digest();
const nonce = `mf1:${base32(digest).slice(0, 40)}`;

const res = await fetch('https://api.predicted.gg/v1/orders', {
  method: 'POST',
  headers: {
    authorization: `Bearer ${key}`,
    'content-type': 'application/json',
    'user-agent': 'Mozilla/5.0',
  },
  body: JSON.stringify({
    client_order_id: nonce,
    symbol,
    asset_class: 'prediction',
    side: 'buy',
    type: 'limit',
    qty: '5',
    limit_price: '0.5',
    time_in_force: 'gtc',
  }),
});
const body = await res.json();
if (!res.ok || !body.order || !body.receipt) {
  throw new Error(`bind failed ${res.status}: `
    + JSON.stringify(body).slice(0, 300));
}

const outPath = new URL('./PREDICTED.json', import.meta.url);
writeFileSync(outPath, JSON.stringify(
  { handle, order: body.order, receipt: body.receipt }, null, 2) + '\n');
console.log('bound', handle, 'order', body.order.id,
  'status', body.order.status);
