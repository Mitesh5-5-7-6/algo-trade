import type { Candle, CandleInterval, StrategyVerdict } from "@neelkanth/core";

/** Clamp to the confidence range [0, 1] (plan/15 §6). */
export const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

/** "15m" → 15 — the bar length in minutes. */
export const intervalMinutes = (interval: CandleInterval): number =>
  Number.parseInt(interval, 10);

const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;
const DAY_MS = 86_400_000;

/**
 * The IST calendar-day ordinal of an instant — lets a pure strategy tell
 * "yesterday's bar" from "today's" inside its candle window (plan/16 §6's
 * gap needs the previous session's close).
 */
export const istDayNumber = (ts: number): number =>
  Math.floor((ts + IST_OFFSET_MS) / DAY_MS);

/** A HOLD verdict — the strategy looked and chose inaction (plan/15 §4). */
export const hold = (reason: string): StrategyVerdict => ({
  side: "HOLD",
  confidence: 0,
  reason,
});

/** Lowest low over the last `lookback` bars (the recent swing low), or null. */
export function recentLow(
  candles: readonly Candle[],
  lookback: number,
): number | null {
  if (candles.length === 0) return null;
  return candles
    .slice(-lookback)
    .reduce((m, c) => Math.min(m, c.low), Number.POSITIVE_INFINITY);
}

/** Highest high over the last `lookback` bars (the recent swing high), or null. */
export function recentHigh(
  candles: readonly Candle[],
  lookback: number,
): number | null {
  if (candles.length === 0) return null;
  return candles
    .slice(-lookback)
    .reduce((m, c) => Math.max(m, c.high), Number.NEGATIVE_INFINITY);
}
