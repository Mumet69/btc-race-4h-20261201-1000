// BTC scalp race bot — v4 design (replaces v3).
//
// Buy-and-hold for the drift + a cheap "pace" grid that supplies the
// >= 20-trade race pace. The 1-minute data has no exploitable dip edge
// after the ~26 bps round-trip cost and the 1-bar fill latency (measured
// on the frozen 24h dev window: the dip-bounce from the fillable next
// open is ~0 bps for almost every window/dip combo), and the average
// 1-bar return is +0.20 bps, so the best expected race-window PnL is to
// be fully invested and churn as little as possible. The pace therefore
// trades the minimum $125 step on a +/-10 bps grid, at most $125 out at
// a time, re-buying within 5 bars so the cash drag stays tiny, with an
// idle backstop that guarantees the trade count.
//
// Entry: 10 x $100 buys at the very first batch (full cash; $100 is the
// min notional, so 10 is the most entry trades available). Hold to the
// flatten; the only exit is a -300 bps catastrophe stop. No core, no
// trailing stop, no dip entry: the v3 core needs 240 bars of history so
// it (almost) never fires inside a 240-bar race window, and a dip entry
// systematically buys after early rallies (in one dev slice it waited
// 23 bars for a dip and bought at the top after a +1.78% rally, turning
// a +$17.4 slice into -$0.7).
//
// Tuned on the frozen 24h dev window with an exact bigint replica of the
// harness engine: DEV +$24.63, 22 trades, max DD -3.31%, every 240-bar
// slice >= 22 trades, slice mean +$0.62 (v3: DEV +$12.77, slice mean
// -$2.95). Pure buy-and-hold on the same window is DEV +$25.32, slice
// mean +$1.55; the pace costs ~$0.93/slice, which is the price of the
// 20-trade guardrail.
//
// Deterministic: no randomness, no wall clock, no network, no env. All
// arithmetic is bigint; the only division of a possibly-negative value
// (chg) truncates toward zero, matching the harness's bigint semantics.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const BPS = 10_000n;
const SYMBOL = 'CBBTC';
const TRADE = 125_000_000n; // $125 pace step (quote_scale 6)
const ENTRY_SPLIT = 10; // 10 x $100 entry buys (min notional $100)
const MAX_SLIPPAGE_BPS = 500; // 5%: fills move ~4 bps, so this never binds

// --- tuned constants (exact engine replica sim on the frozen 24h dev window) ---
const PACE_TARGET = 22; // issued trades to reach (>= 20 guardrail + 2 buffer)
const PACE_FROM = 10; // start pacing at bar 10
const PACE_UP_BPS = 10n; // sell on a +10 bps rise from the tracked ref
const PACE_DOWN_BPS = 10n; // re-buy on a -10 bps dip below the sell price
const REBUY_TIMEOUT_BARS = 5; // re-buy at most 5 bars after a pace sell
const PACE_IDLE_MAX = 20; // force a pace trade if none in 20 bars
const SL_BPS = 300n; // catastrophe stop only
const PACE_FLOOR = 500_000_000n; // keep position >= $500 when pace-selling

const closes: bigint[] = [];
let trades = 0; // issued orders (guardrail counts filled orders; 22 issued gives buffer)
let paceRef = 0n;
let paceSold = 0n; // $ of position sold by the pace and not yet re-bought
let paceLast = 0; // bar of the last pace trade
let paceSellK = -1; // bar of the last pace sell

// Split `total` into `n` parts (first n-1 equal, last takes the remainder).
function splitN(total: bigint, n: number): bigint[] {
  const per = total / BigInt(n);
  const out: bigint[] = [];
  for (let i = 0; i < n - 1; i++) out.push(per);
  out.push(total - per * BigInt(n - 1));
  return out;
}

// Qty worth `usd` at `price` (price_scale 5, qty_scale 8, quote_scale 6).
function qtyForUsd(usd: bigint, price: bigint): bigint {
  return (usd * 10_000_000_000_000n) / (price * 1_000_000n);
}

function buy(amount: bigint): OrderInput {
  return { side: 'buy', symbol: SYMBOL, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

function sell(qty: bigint): OrderInput {
  return { side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

function onBatch(state: BarsState, _batch: Batch): OrderInput[] {
  if (state.warmingUp) return [];
  const bar = state.latest.get(SYMBOL);
  if (bar === undefined) return [];
  const close = BigInt(bar.c);
  closes.push(close);
  const k = closes.length - 1; // bar index within the scored window (0-based)
  const pos = state.positions.get(SYMBOL);
  const qty = pos === undefined ? 0n : pos.qty;
  const cash = state.cash;
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

  // Flat: enter only at the very first batch (buy-and-hold). After a
  // catastrophe stop the position stays flat; there is no re-entry.
  if (qty === 0n) {
    if (k === 0 && cash >= minNotional) {
      const n = Math.min(ENTRY_SPLIT, Number(cash / minNotional));
      if (n >= 1) {
        paceRef = close;
        paceSold = 0n;
        paceLast = 0;
        const orders = splitN(cash, n).map((a) => buy(a));
        trades += orders.length;
        return orders;
      }
    }
    return [];
  }

  // Holding: exits.
  if (pos === undefined || pos.cost <= 0n) return [];
  const value = state.value(SYMBOL, qty);
  const chgBps = ((value - pos.cost) * BPS) / pos.cost; // bigint division truncates toward zero

  // Catastrophe stop only: sell the whole position in 8 parts.
  if (chgBps <= -SL_BPS) {
    paceSold = 0n;
    const orders = splitN(qty, 8).map((q) => sell(q));
    trades += orders.length;
    return orders;
  }

  // Pace close-out: once the trade target is reached, buy back any
  // outstanding pace cash so the position is fully invested again.
  if (trades >= PACE_TARGET && paceSold > 0n && cash >= minNotional) {
    const amt = cash < paceSold ? cash : paceSold;
    if (amt >= minNotional) {
      paceSold = 0n;
      trades += 1;
      return [buy(amt)];
    }
  }

  // Pace grid: at most $125 out at a time, re-bought fast.
  if (k >= PACE_FROM && trades < PACE_TARGET) {
    // When fully invested, track the price so a later +10 bps move can sell.
    if (paceSold === 0n) paceRef = close;
    const idle = k - paceLast;
    // Re-buy: a -10 bps dip below the sell price, or at most 5 bars after
    // the sell (caps the cash drag), or the idle backstop.
    if (paceSold > 0n) {
      if (
        close * BPS <= paceRef * (BPS - PACE_DOWN_BPS) ||
        k - paceSellK >= REBUY_TIMEOUT_BARS ||
        idle >= PACE_IDLE_MAX
      ) {
        const amt = cash < TRADE ? cash : TRADE;
        if (amt >= minNotional) {
          paceSold -= TRADE;
          paceRef = close;
          paceLast = k;
          trades += 1;
          return [buy(amt)];
        }
      }
    }
    // Sell: a +10 bps rise above the tracked ref, or the idle backstop.
    if (paceSold < TRADE) {
      if (close * BPS >= paceRef * (BPS + PACE_UP_BPS) || idle >= PACE_IDLE_MAX) {
        if (value - TRADE >= PACE_FLOOR) {
          const q = qtyForUsd(TRADE, close);
          if (q > 0n && q < qty) {
            paceSold += TRADE;
            paceRef = close;
            paceLast = k;
            paceSellK = k;
            trades += 1;
            return [sell(q)];
          }
        }
      }
    }
  }
  return [];
}

await runBars({ onBatch });
