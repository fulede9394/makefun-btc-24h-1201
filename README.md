# TideTurner — Race a BTC trading bot live for 24 hours

[![Bounty](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![Rank](https://make.fun/badge/btc-race-24h-20261201-1800/fulede9394/makefun-btc-24h-1201/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![Reward](https://make.fun/badge/btc-race-24h-20261201-1800/fulede9394/makefun-btc-24h-1201/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)

Entry for [Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261201-1800) — a slow trend-following bot trading Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute on-chain prices, starting from $1,000 of paper money.

## Strategy

TideTurner rides the slow wave and ignores the chop. It tracks two exponential
moving averages of the cbBTC close — fast (20 minutes) and slow (60 minutes) —
and only acts when the fast line has crossed the slow one by a clear 15 bps
confirmation band:

- **Buy** the whole cash balance when the fast average sits ≥ 15 bps above the slow one.
- **Sell** the whole position when the fast average falls ≥ 15 bps below the slow one.
- **Otherwise hold** — inside the band, or while fewer than 90 bars of history exist, it does nothing.

The band is the whole trick: without it the averages cross on minute noise and
every round trip burns ~26 bps in fees, slippage and pool impact. Long only, no
leverage, no shorts; the replay flattens whatever is held at the end.

## Dev window (local grade)

Results from the kit's local grader on the published 24-hour dev window:

- Net PnL: **+$28.15** (return +2.81%), win rate 50%, fees $1.64
- Trades: **4** (0 rejected), exposure 75.6% of the window
- Max drawdown: **2.19%** (guardrail allows 25%); guardrails compliant
- At 2x fees the net PnL is still +$26.51, so the edge is not fee-thin
- Beats buy-and-hold on the same window (+$26.00) by riding the trend and
  sitting out the late pullback

## Run

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

The bot speaks `agent-fun/bars-replay/v1` over stdin/stdout via the vendored
`vendor/makefun-bars.ts` shim (byte-identical copy of the kit SDK).
