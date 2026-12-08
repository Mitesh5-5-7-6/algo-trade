import { z } from "zod";
import { CandleIntervalSchema, type StrategyVerdict } from "@neelkanth/core";
import type { StrategyDefinition } from "./contract.js";
import { clamp01, hold, intervalMinutes, istDayNumber } from "./shared.js";

/**
 * Gap Up — gap-and-go continuation (plan/16 §6): overnight repricing as fuel.
 * Qualify on gap% ≥ G at the first candle, demand the gap HOLD above the open
 * through that candle (a gap trading below its open is already filling — the
 * thesis is dead before it starts), then enter on the first-candle-high break
 * with volume confirmation. At most one continuation entry per qualifying day.
 * The classic trap — a gap that fades — is exactly what the filters screen.
 */
export const GapUpParamsSchema = z.object({
  /** Minimum gap percent G to qualify (default 0.75). */
  gapPercent: z.number().positive().default(0.75),
  /** Optional ceiling — very large gaps exhaust, not continue (plan/16 §6). */
  gapMaxPercent: z.number().positive().optional(),
  interval: CandleIntervalSchema.default("5m"),
  /** Volume confirmation k: V ≥ k · avgVol on the breakout bar. */
  volumeMultiple: z.number().positive().default(1.5),
  avgVolPeriod: z.number().int().positive().default(20),
  /** Tolerance (bps) for "held above the open" (default 10). */
  holdEpsilonBps: z.number().positive().default(10),
  targetR: z.number().positive().default(2),
  quantity: z.number().int().positive().default(1),
  /** Enable the symmetric Gap Down short variant (plan/16 §6). */
  allowShort: z.boolean().default(false),
});
export type GapUpParams = z.infer<typeof GapUpParamsSchema>;

interface FirstCandle {
  open: number;
  high: number;
  low: number;
}

export interface GapUpState {
  params: GapUpParams;
  sessionMarker: number | null;
  first: FirstCandle | null;
  /** +1 qualified gap-up, −1 qualified gap-down, 0 not qualified. */
  qualified: -1 | 0 | 1;
  gapPct: number;
  fired: boolean;
}

export const gapUp: StrategyDefinition<GapUpParams, GapUpState> = {
  type: "GAP_UP",
  paramsSchema: GapUpParamsSchema,
  interval: (p) => p.interval,
  requiredIndicators: (p) => [{ kind: "avgVolume", period: p.avgVolPeriod }],
  warmupBars: (p) => p.avgVolPeriod,
  init: (params) => ({
    params,
    sessionMarker: null,
    first: null,
    qualified: 0,
    gapPct: 0,
    fired: false,
  }),
  analyze(context, state): StrategyVerdict {
    const p = state.params;
    const mso = context.session.minutesSinceOpen;

    if (state.sessionMarker === null || mso < state.sessionMarker) {
      state.first = null;
      state.qualified = 0;
      state.gapPct = 0;
      state.fired = false;
    }
    state.sessionMarker = mso;

    const candle = context.candle;

    // --- The session's first candle: qualify the gap (plan/16 §6) ---
    if (mso <= intervalMinutes(p.interval)) {
      const today = istDayNumber(candle.ts);
      const prevDayBar = [...context.candles]
        .reverse()
        .find((c) => istDayNumber(c.ts) < today);
      if (prevDayBar === undefined) {
        return hold("no previous-day close in the window — cannot gap-qualify");
      }
      const gapPct =
        ((candle.open - prevDayBar.close) / prevDayBar.close) * 100;
      state.first = {
        open: candle.open,
        high: candle.high,
        low: candle.low,
      };
      state.gapPct = gapPct;

      const withinCeiling =
        p.gapMaxPercent === undefined || Math.abs(gapPct) <= p.gapMaxPercent;
      const epsilon = (p.holdEpsilonBps / 10_000) * candle.open;
      if (gapPct >= p.gapPercent && withinCeiling) {
        // The hold-above-open filter: a gap already trading below its open is
        // filling, not continuing (plan/16 §6).
        if (candle.low >= candle.open - epsilon) {
          state.qualified = 1;
          return hold("gap up qualified — waiting for first-candle-high break");
        }
        return hold("gap up but price broke below the open — already filling");
      }
      if (p.allowShort && gapPct <= -p.gapPercent && withinCeiling) {
        if (candle.high <= candle.open + epsilon) {
          state.qualified = -1;
          return hold(
            "gap down qualified — waiting for first-candle-low break",
          );
        }
        return hold("gap down but price broke above the open — already filling");
      }
      return hold("no qualifying gap today");
    }

    if (state.qualified === 0 || state.fired || state.first === null) {
      return hold(state.fired ? "gap entry already taken" : "no qualified gap");
    }

    // --- Continuation trigger: break of the first candle's extreme on volume ---
    const avgVol = context.indicators[`avgvol${p.avgVolPeriod}`];
    if (avgVol === undefined) return hold("avgVol not ready");
    const volumeRatio = avgVol > 0 ? candle.volume / avgVol : 0;
    if (volumeRatio < p.volumeMultiple) {
      return hold("breakout volume below threshold");
    }

    const confidence = clamp01(
      0.35 +
        Math.min(Math.abs(state.gapPct) / (3 * p.gapPercent), 1) * 0.3 +
        Math.min(volumeRatio - p.volumeMultiple, 2) * 0.1,
    );

    if (state.qualified === 1 && candle.close > state.first.high) {
      state.fired = true;
      const stopLoss = state.first.low; // the gap day's first defended level
      const risk = candle.close - stopLoss;
      if (risk <= 0) return hold("degenerate risk on gap breakout");
      return {
        side: "BUY",
        confidence,
        qtyProposal: p.quantity,
        stopLoss,
        target: candle.close + p.targetR * risk,
        reason: `gap up ${state.gapPct.toFixed(2)}% held and broke the first-candle high on volume`,
      };
    }

    if (state.qualified === -1 && candle.close < state.first.low) {
      state.fired = true;
      const stopLoss = state.first.high;
      const risk = stopLoss - candle.close;
      if (risk <= 0) return hold("degenerate risk on gap breakdown");
      return {
        side: "SELL",
        confidence,
        qtyProposal: p.quantity,
        stopLoss,
        target: candle.close - p.targetR * risk,
        reason: `gap down ${state.gapPct.toFixed(2)}% held and broke the first-candle low on volume`,
      };
    }

    return hold("qualified gap — trigger not met");
  },
};
