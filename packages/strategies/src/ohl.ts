import { z } from "zod";
import { CandleIntervalSchema, type StrategyVerdict } from "@neelkanth/core";
import type { StrategyDefinition } from "./contract.js";
import { clamp01, hold, intervalMinutes } from "./shared.js";

/**
 * OHL — Open = High / Open = Low (plan/16 §1): read the first bar's verdict on
 * opening sentiment. Evaluated ONCE, on the close of the first reference
 * candle; at most one entry per symbol per day. Equality uses a bps tolerance
 * ε because exact tick equality is rare (plan/16 §0). Its weakness is one bar
 * of evidence — the doji trap test covers the untriggerable middle.
 */
export const OhlParamsSchema = z.object({
  /** Tolerance ε in basis points for the O=L / O=H comparison (default 5). */
  epsilonBps: z.number().positive().default(5),
  /** The reference candle interval (plan/16 §1, default 15m). */
  interval: CandleIntervalSchema.default("15m"),
  targetR: z.number().positive().default(2),
  quantity: z.number().int().positive().default(1),
  allowShort: z.boolean().default(true),
  /** Optional volume floor for the first candle. */
  minVolume: z.number().positive().optional(),
});
export type OhlParams = z.infer<typeof OhlParamsSchema>;

export interface OhlState {
  params: OhlParams;
  sessionMarker: number | null;
  firedThisSession: boolean;
}

export const ohl: StrategyDefinition<OhlParams, OhlState> = {
  type: "OHL",
  paramsSchema: OhlParamsSchema,
  interval: (p) => p.interval,
  requiredIndicators: () => [],
  warmupBars: () => 0, // the first candle IS the evidence
  init: (params) => ({ params, sessionMarker: null, firedThisSession: false }),
  analyze(context, state): StrategyVerdict {
    const p = state.params;
    const mso = context.session.minutesSinceOpen;

    // New session detected (minutesSinceOpen dropped) → re-arm the one-shot.
    if (state.sessionMarker === null || mso < state.sessionMarker) {
      state.firedThisSession = false;
    }
    state.sessionMarker = mso;

    // Only the FIRST reference candle of the session is evidence (plan/16 §1).
    if (mso > intervalMinutes(p.interval)) {
      return hold("past the first reference candle");
    }
    if (state.firedThisSession) return hold("already decided this session");
    state.firedThisSession = true;

    const { open, high, low, close, volume } = context.candle;
    if (p.minVolume !== undefined && volume < p.minVolume) {
      return hold("first-candle volume below floor");
    }

    const epsilon = (p.epsilonBps / 10_000) * open;
    const range = high - low;
    // A wide, high-volume O=L bar is stronger conviction than a doji
    // (plan/16 §1) — confidence scales with the first candle's range.
    const confidence = clamp01(0.4 + (range / open) * 60);

    if (Math.abs(open - low) <= epsilon && close > open) {
      // Sellers never pushed below open — the low IS the thesis (plan/16 §1).
      const stopLoss = low - epsilon;
      const risk = close - stopLoss;
      return {
        side: "BUY",
        confidence,
        qtyProposal: p.quantity,
        stopLoss,
        target: close + p.targetR * risk,
        reason: "open equals first-candle low — buyers held the open",
      };
    }

    if (p.allowShort && Math.abs(open - high) <= epsilon && close < open) {
      const stopLoss = high + epsilon;
      const risk = stopLoss - close;
      return {
        side: "SELL",
        confidence,
        qtyProposal: p.quantity,
        stopLoss,
        target: close - p.targetR * risk,
        reason: "open equals first-candle high — sellers held the open",
      };
    }

    return hold("first candle shows no O=H/O=L conviction");
  },
};
