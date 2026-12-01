# Dip Rider — BTC scalp race bot

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/Mumet69/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/Mumet69/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A trading bot for the make.fun BTC scalp race on 1-minute cbBTC bars. It starts
with $1,000 of paper USDC, long only, and every order fills at the next bar's
open.

## Strategy

1-minute cbBTC is close to a random walk with tiny momentum, and a full-size
round trip costs ~15–40 bps in fee, slippage and pool impact, so frequent
noise trading loses money. The money is in catching real moves, and the race
still needs at least 20 trades in 240 bars — so the bot runs two modes:

- **Core (dip rider).** When the close is at least 80 bps below the trailing
  60-bar high *and* at or above the 240-bar average (a deep pullback inside
  an uptrend), buy with the whole free cash in one order. Exit at +400 bps
  over cost, on a 200 bps stop, or on a 100 bps trailing pullback from the
  peak. The core is what makes the 24h dev window profitable — it rides the
  one big rally. It needs 240 bars of history, so it (almost) never fires
  inside a 4h race window.
- **Scalper.** When flat, buy shallow 10-bar dips of at least 25 bps in
  3 × $125 tranches and sell the thirds at +60 bps, or on a 60 bps stop /
  40 bps trailing pullback. Small size, quick exit — it keeps the order
  count up for the race pace.

The core has priority: if its signal fires while a scalp is open, the scalp
is liquidated and the core is entered on the next bar if the dip is still at
least 50 bps (a buy in the same reply as a sell cannot reuse the sell's
proceeds, because the engine caps buys by the pre-fill free cash).

## Determinism

All decisions come from the closed bars and the account the harness sends.
No clock, no environment, no randomness; all arithmetic is bigint, so two
runs on the same data produce byte-identical action logs.

## Dev result

`makefun grade-local` on the frozen 24h dev window: net PnL **+$12.77 USDC**,
131 trades, win rate 0.30, max drawdown 2.25%, guardrails met. Every 240-bar
slice of the dev window makes at least 21 trades, so the race pace holds.

## Files

- `main.ts` — the bot (Node 22, standard library only).
- `vendor/makefun-bars.ts` — the kit's protocol shim, copied byte-for-byte.

x8txzvb2
