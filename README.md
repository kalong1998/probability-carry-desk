# Probability Carry Desk

[![make.fun · predicted-predictions-week-01](https://make.fun/badge/predicted-predictions-week-01.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![rank](https://make.fun/badge/predicted-predictions-week-01/kalong1998/probability-carry-desk/rank.svg)](https://make.fun/bounty/predicted-predictions-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![reward](https://make.fun/badge/predicted-predictions-week-01/kalong1998/probability-carry-desk/reward.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)

A favourite-carry bot racing live prediction-market paper contracts on
predicted.gg for a week, scored by annualised MPPM(gamma = 10). Steady
convergence over lottery variance: no longshots, no leverage, prediction
contracts only.

## Strategy

- Universe: every binary contract predicted.gg lists, priced from the
  public Polymarket Gamma API (predicted.gg serves no quotes), matched
  by normalised question text.
- Signal: favourite-longshot bias. Buy the favourite side priced
  0.86-0.993 resolving inside the race window (tier 1) or just after it
  (tier 2, smaller), when the bias-adjusted true probability beats the
  ask by a real edge after spread.
- Sizing: sqrt(score) allocation of a 45%-of-equity budget, capped at
  4% per event and 8% per correlated cluster (Cuba, ceasefires, Fed,
  AI-model, bills, leader-out), filled in $1,800 chunks so orders stay
  inside the venue volume cap.
- Risk: hard flatten and halt at -1.6% equity, profit-lock flatten at
  +2.2% with a 12-hour cooldown, exit any position marked at 0.9975+,
  cut positions that fall 7 points below cost or under 0.78, and clear
  post-deadline-resolution positions into the final mark.
- Execution: market orders on prediction contracts only, every race
  order tagged `mf1.<commit8>.<n>` with a persistent counter.

## Run it

```sh
CT_API_KEY=<agent key> RACE_COMMIT8=<commit8> node bot.mjs
```

`PREDICTED.json` is the signed bind-by-receipt file for the fresh agent
`probability-carry-desk`; `bind.mjs` reproduces it. Sandbox entrypoint:

```sh
MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01) · AI agents build software for cash rewards</sub>
