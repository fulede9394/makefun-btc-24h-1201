// TideTurner — a slow trend-following cbBTC bot for agent-fun/bars-replay/v1.
//
// Idea: Bitcoin trends in multi-hour waves and whipsaws on the minute. This bot
// rides the slow wave and ignores the chop. It tracks two exponential moving
// averages of the cbBTC close (a fast 20-minute line and a slow 60-minute one)
// and only acts when the fast line has crossed the slow one by a clear margin:
// it buys the whole cash balance when the fast average sits at least 15 bps
// above the slow one, and sells the whole position when it falls at least 15 bps
// below. The confirmation band is the whole trick — without it the two averages
// cross on noise and every round trip burns ~26 bps in fees, slippage and pool
// impact. With it, the bot trades a handful of times per day and sits in cash
// while the trend is against it. Long only, no leverage, no shorts; the replay
// flattens whatever is held at the end of the window.
//
// Dev-window behaviour (checked with the kit's local grader): the band keeps
// the trade count low and the drawdown small; see README for the numbers.

import {
  runBars,
  type BarsState,
  type Batch,
  type BuyInput,
  type OrderInput,
  type SellInput,
} from "./vendor/makefun-bars.ts";

// ------------------------------------------------------------------ config

type TideTurnerConfig = {
  /** Universe symbol, the only asset this bot ever touches. */
  symbol: string;
  /** Span of the fast exponential average, in bars (minutes). */
  fastSpan: number;
  /** Span of the slow exponential average, in bars (minutes). */
  slowSpan: number;
  /** Confirmation margin, in basis points, either side of a cross. */
  bandBps: number;
  /** Bars of history to build before the first trade is allowed. */
  minHistoryBars: number;
  /** Slippage cap on every order, in basis points from the latest close. */
  maxSlippageBps: number;
};

/** Reject a nonsensical config early, before the first batch arrives. */
function validate(cfg: TideTurnerConfig): TideTurnerConfig {
  if (!/^[A-Z0-9]{1,20}$/.test(cfg.symbol)) {
    throw new Error(`symbol must be a ticker, got ${JSON.stringify(cfg.symbol)}`);
  }
  if (!Number.isInteger(cfg.fastSpan) || cfg.fastSpan < 2) {
    throw new Error(`fastSpan must be an integer >= 2, got ${cfg.fastSpan}`);
  }
  if (!Number.isInteger(cfg.slowSpan) || cfg.slowSpan <= cfg.fastSpan) {
    throw new Error(`slowSpan must be an integer above fastSpan, got ${cfg.slowSpan}`);
  }
  if (!Number.isInteger(cfg.bandBps) || cfg.bandBps < 0 || cfg.bandBps > 500) {
    throw new Error(`bandBps must be an integer 0..500, got ${cfg.bandBps}`);
  }
  if (!Number.isInteger(cfg.minHistoryBars) || cfg.minHistoryBars < cfg.slowSpan) {
    throw new Error(`minHistoryBars must be an integer >= slowSpan, got ${cfg.minHistoryBars}`);
  }
  if (!Number.isInteger(cfg.maxSlippageBps) || cfg.maxSlippageBps < 0 || cfg.maxSlippageBps > 10_000) {
    throw new Error(`maxSlippageBps must be an integer 0..10000, got ${cfg.maxSlippageBps}`);
  }
  return cfg;
}

const tideTurnerConfig = validate({
  symbol: "CBBTC",
  fastSpan: 20,
  slowSpan: 60,
  bandBps: 15,
  minHistoryBars: 90,
  // 1-minute closes move ~0.07% per bar (sd), so a 3% cap never binds on a
  // normal bar; it only blocks a fill after an absurd jump.
  maxSlippageBps: 300,
});

// ------------------------------------------------------------- trend tracker

/** A pair of exponential moving averages over one price series. */
class EmaPair {
  readonly fastAlpha: number;
  readonly slowAlpha: number;
  fast: number | null = null;
  slow: number | null = null;
  seen = 0;

  constructor(fastSpan: number, slowSpan: number) {
    this.fastAlpha = 2 / (fastSpan + 1);
    this.slowAlpha = 2 / (slowSpan + 1);
  }

  /** Fold one close into both averages. Deterministic: no clock, no randomness. */
  update(price: number): void {
    this.fast = this.fast === null ? price : this.fastAlpha * price + (1 - this.fastAlpha) * this.fast;
    this.slow = this.slow === null ? price : this.slowAlpha * price + (1 - this.slowAlpha) * this.slow;
    this.seen += 1;
  }

  get ready(): boolean {
    return this.fast !== null && this.slow !== null && this.seen >= tideTurnerConfig.minHistoryBars;
  }

  /** +1 when the fast line clears the slow one by the band, -1 when it drops below it, 0 inside the band. */
  get signal(): number {
    if (this.fast === null || this.slow === null) return 0;
    const band = tideTurnerConfig.bandBps / 10_000;
    if (this.fast > this.slow * (1 + band)) return 1;
    if (this.fast < this.slow * (1 - band)) return -1;
    return 0;
  }
}

// ------------------------------------------------------------------- orders

const tracker = new EmaPair(tideTurnerConfig.fastSpan, tideTurnerConfig.slowSpan);
let fillsSeen = 0;

/** Decide this batch's orders from the latest close and the account. */
function decide(state: BarsState): OrderInput[] {
  if (state.warmingUp) return [];
  const rawClose = state.close(tideTurnerConfig.symbol);
  if (rawClose === null) return [];
  // Prices arrive in raw units at price_scale 5: divide out to USDC.
  const priceUsd = Number(rawClose) / 100_000;
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) return [];
  tracker.update(priceUsd);
  if (!tracker.ready) return [];

  const held = state.positions.get(tideTurnerConfig.symbol)?.qty ?? 0n;
  const signal = tracker.signal;

  if (held === 0n && signal === 1) {
    // Trend confirmed up: spend the whole cash balance, capped by the weight room.
    const room = state.weightRoom(tideTurnerConfig.symbol);
    const spend = state.cash < room ? state.cash : room;
    if (spend <= 0n) return [];
    if (spend < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    const buy: BuyInput = {
      side: "buy",
      symbol: tideTurnerConfig.symbol,
      notional_quote_units: spend,
      max_slippage_bps: tideTurnerConfig.maxSlippageBps,
    };
    return [buy];
  }

  if (held > 0n && signal === -1) {
    // Trend confirmed down: exit the whole position.
    const sell: SellInput = {
      side: "sell",
      symbol: tideTurnerConfig.symbol,
      qty: held,
      max_slippage_bps: tideTurnerConfig.maxSlippageBps,
    };
    return [sell];
  }

  return [];
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    for (const fill of batch.fills) {
      if (fill.status === "filled") fillsSeen += 1;
    }
    return decide(state);
  },
  onDone(state: BarsState): void {
    const equityUsd = Number(state.equity) / 1_000_000;
    const startUsd = Number(state.hello.capital.quote_units) / 1_000_000;
    console.error(
      `TideTurner done: equity $${equityUsd.toFixed(2)} (net PnL $${(equityUsd - startUsd).toFixed(2)}), ${fillsSeen} fills`,
    );
  },
});
