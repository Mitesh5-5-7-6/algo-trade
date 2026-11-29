import { z } from "zod";
import { CandleIntervalSchema, type StrategyVerdict } from "@neelkanth/core";
import type { StrategyDefinition } from "./contract.js";
import { clamp01, hold } from "./shared.js";

/**
 * SuperTrend (plan/16 §7): entries on trend flips; the line itself is a
 * CONTINUOUSLY TRAILING STOP. While the trend holds and a position is open,
 * every bar emits a HOLD carrying the current line as `stopLoss` — the runner
 * routes that to the exit watcher (plan/15 §5), so the stop ratchets without
 * ever passing through risk as a new signal. No target by default: ride until
 * the flip (pure trend capture). Whipsaw in ranges is the family curse — the
 * trap test.
 */
export const SuperTrendParamsSchema = z.object({
  period: z.number().int().positive().default(10),
  multiplier: z.number().positive().default(3),
  interval: CandleIntervalSchema.default("5m"),
  quantity: z.number().int().positive().default(1),
  allowShort: z.boolean().default(true),
});
export type SuperTrendParams = z.infer<typeof SuperTrendParamsSchema>;

export interface SuperTrendState {
  params: SuperTrendParams;
  prevDir: number | null;
}

const key = (p: SuperTrendParams): string =>
  `st${String(p.period)}x${String(p.multiplier)}`;

export const superTrendStrategy: StrategyDefinition<
  SuperTrendParams,
  SuperTrendState
> = {
  type: "SUPERTREND",
  paramsSchema: SuperTrendParamsSchema,
  interval: (p) => p.interval,
  requiredIndicators: (p) => [
    { kind: "supertrend", period: p.period, multiplier: p.multiplier },
    { kind: "atr", period: p.period }, // confidence in ATR units (plan/16 §7)
  ],
  warmupBars: (p) => p.period + 1,
  init: (params) => ({ params, prevDir: null }),
  analyze(context, state): StrategyVerdict {
    const p = state.params;
    const line = context.indicators[key(p)];
    const dir = context.indicators[`${key(p)}dir`];
    const atr = context.indicators[`atr${String(p.period)}`];
    if (line === undefined || dir === undefined || atr === undefined) {
      return hold("SuperTrend not ready");
    }

    const prevDir = state.prevDir;
    state.prevDir = dir;
    const close = context.candle.close;
    const position = context.position;

    if (prevDir === null) {
      // First evaluated bar: learn the trend; entering mid-trend is not a flip.
      if (position !== null) {
        // …but an existing position still gets its trailing stop maintained.
        return {
          side: "HOLD",
          confidence: 0,
          stopLoss: line,
          reason: "seeding trend state — trailing stop maintained",
        };
      }
      return hold("seeding trend state");
    }

    // Flip decisiveness in ATR units (plan/16 §7): distance beyond the band.
    const confidence = clamp01(0.4 + (Math.abs(close - line) / atr) * 0.2);

    const flippedUp = dir === 1 && prevDir === -1;
    const flippedDown = dir === -1 && prevDir === 1;

    if (flippedDown && position !== null && position.side === "LONG") {
      // The flip is simultaneously the long exit (plan/16 §7).
      return {
        side: "SELL",
        confidence: Math.max(confidence, 0.6),
        qtyProposal: position.qty,
        reason: "SuperTrend flipped down — exit long at the trail",
      };
    }
    if (flippedUp && position !== null && position.side === "SHORT") {
      return {
        side: "BUY",
        confidence: Math.max(confidence, 0.6),
        qtyProposal: position.qty,
        reason: "SuperTrend flipped up — exit short at the trail",
      };
    }

    if (flippedUp && position === null) {
      return {
        side: "BUY",
        confidence,
        qtyProposal: p.quantity,
        stopLoss: line, // the line IS the stop, and it trails (plan/16 §7)
        reason: "SuperTrend flipped up — close above the upper band",
      };
    }
    if (flippedDown && position === null && p.allowShort) {
      return {
        side: "SELL",
        confidence,
        qtyProposal: p.quantity,
        stopLoss: line,
        reason: "SuperTrend flipped down — close below the lower band",
      };
    }

    // Trend unchanged with a position on: push the ratcheted line as the
    // trailing stop (plan/15 §5 dynamic-exit channel).
    if (
      position !== null &&
      ((dir === 1 && position.side === "LONG") ||
        (dir === -1 && position.side === "SHORT"))
    ) {
      return {
        side: "HOLD",
        confidence: 0,
        stopLoss: line,
        reason: "trend intact — trailing stop at the SuperTrend line",
      };
    }

    return hold("no flip");
  },
};
