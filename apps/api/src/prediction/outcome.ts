import type { Candle } from "@neelkanth/core";
import { frozenClose } from "../odds/blind-walk.js";
import type { PoolSession } from "../odds/pool.js";

/** What the index did, `horizon` candles after one closed (PLAN.md 17.19 D1). */
export type Outcome = "UP" | "DOWN" | "SIDEWAYS";

/** How many candles ahead: each its own question, with its own model. */
export const HORIZONS = [1, 3, 5] as const;
export type Horizon = (typeof HORIZONS)[number];

/**
 * A move within this many ATRs, times the root of the horizon, is SIDEWAYS.
 * For a random walk it puts about a third of outcomes in each class; fixed
 * before any result was read, and never tuned (D1).
 */
export const SIDEWAYS_ATR = 0.25;

export interface GradedMove {
  outcome: Outcome;
  /** Close to close, in points. */
  points: number;
}

/** The move that still counts as SIDEWAYS, in points. */
export const sidewaysBand = (atr: number, horizon: Horizon): number =>
  SIDEWAYS_ATR * atr * Math.sqrt(horizon);

/**
 * How many of the session's bars an outcome may end on. A session that ends
 * frozen (17.10) stopped trading before its flat bars: those "did not move"
 * and the last one jumped in a single print, so neither is an outcome.
 */
export function tradedBars(
  session: PoolSession,
  barsPerSession: number,
): number {
  const frozen = frozenClose(session.bars, barsPerSession);
  return frozen === null
    ? session.bars.length
    : barsPerSession - 1 - frozen.bars;
}

/**
 * What followed bar `i`, or null when the session has no bar that far ahead:
 * an outcome never crosses the night.
 */
export function moveAfter(
  bars: readonly Candle[],
  i: number,
  horizon: Horizon,
  atr: number,
  traded: number,
): GradedMove | null {
  const from = bars[i];
  const to = bars[i + horizon];
  if (from === undefined || to === undefined || i + horizon >= traded)
    return null;
  const points = to.close - from.close;
  const band = sidewaysBand(atr, horizon);
  return {
    outcome: points > band ? "UP" : points < -band ? "DOWN" : "SIDEWAYS",
    points,
  };
}
