import type { Bar, Indicator } from "./types.js";
import { trueRange } from "./atr.js";

export interface SuperTrendState {
  // Inlined Wilder ATR (same math as atr.ts, private to this fold).
  prevClose: number | null;
  seedSum: number;
  seedCount: number;
  atr: number | null;
  // The ratcheting final bands (plan/16 §7) and the current trend.
  finalUpper: number | null;
  finalLower: number | null;
  /** +1 = uptrend (line below price), −1 = downtrend (line above). */
  dir: 1 | -1 | null;
  line: number | null;
}

/**
 * SuperTrend (plan/16 §7): an ATR-based trailing band that flips with the
 * trend. Emits TWO values — the line (`st10x3`) and the direction
 * (`st10x3dir`, ±1) — because a strategy needs both: the flip is the entry,
 * the line is the trailing stop.
 *
 * The final-band carry-forward rule is the whole point: `finalUpper` may only
 * move DOWN (and `finalLower` only UP) while the trend holds, so the stop
 * ratchets in your favor and never retreats when volatility expands
 * (plan/16 §7 "why the carry-forward rule matters").
 */
export function superTrend(
  period: number,
  multiplier: number,
): Indicator<SuperTrendState> {
  if (!Number.isInteger(period) || period < 1) {
    throw new Error(
      `supertrend period must be a positive integer, got ${period}`,
    );
  }
  if (!(multiplier > 0)) {
    throw new Error(`supertrend multiplier must be > 0, got ${multiplier}`);
  }
  const key = `st${period}x${multiplier}`;
  const dirKey = `${key}dir`;
  return {
    key,
    sessionAnchored: false,
    // ATR needs `period` bars to seed; the band/trend needs one more.
    warmupBars: period + 1,
    init: () => ({
      prevClose: null,
      seedSum: 0,
      seedCount: 0,
      atr: null,
      finalUpper: null,
      finalLower: null,
      dir: null,
      line: null,
    }),
    fold(state, bar: Bar) {
      const prevClose = state.prevClose; // C_{t−1}, needed before overwrite

      // --- Wilder ATR ---
      const tr = trueRange(bar, prevClose);
      if (state.atr === null) {
        state.seedSum += tr;
        state.seedCount += 1;
        if (state.seedCount === period) state.atr = state.seedSum / period;
      } else {
        state.atr = (state.atr * (period - 1) + tr) / period;
      }
      state.prevClose = bar.close;
      if (state.atr === null) return state; // still seeding

      // --- Basic bands ---
      const mid = (bar.high + bar.low) / 2;
      const basicUpper = mid + multiplier * state.atr;
      const basicLower = mid - multiplier * state.atr;

      // --- Final bands: the ratchet (plan/16 §7) ---
      const prevUpper = state.finalUpper;
      const prevLower = state.finalLower;
      state.finalUpper =
        prevUpper === null ||
        basicUpper < prevUpper ||
        (prevClose !== null && prevClose > prevUpper)
          ? basicUpper
          : prevUpper;
      state.finalLower =
        prevLower === null ||
        basicLower > prevLower ||
        (prevClose !== null && prevClose < prevLower)
          ? basicLower
          : prevLower;

      // --- Trend & line ---
      if (state.dir === null) {
        // First evaluated bar: seed from where price sits relative to mid.
        state.dir = bar.close >= mid ? 1 : -1;
      } else if (state.dir === 1 && bar.close < state.finalLower) {
        state.dir = -1;
      } else if (state.dir === -1 && bar.close > state.finalUpper) {
        state.dir = 1;
      }
      state.line = state.dir === 1 ? state.finalLower : state.finalUpper;
      return state;
    },
    read: (state) =>
      state.line === null || state.dir === null
        ? null
        : { [key]: state.line, [dirKey]: state.dir },
    ready: (state) => state.line !== null,
  };
}
