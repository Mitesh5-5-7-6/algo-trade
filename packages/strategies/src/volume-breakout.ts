import { z } from "zod";
import { CandleIntervalSchema, type StrategyVerdict } from "@neelkanth/core";
import type { StrategyDefinition } from "./contract.js";
import { clamp01, hold } from "./shared.js";

/**
 * Volume Breakout (plan/16 §8): price escaping a consolidation is opinion;
 * volume confirming it is participation. The volume condition is a GATE, not a
 * bonus — cutting it converts this strategy into a false-breakout generator
 * (plan/16 §8). Stop just below the broken resistance (polarity flip) or the
 * breakout bar's low if that is tighter; target is the measured move — the
 * consolidation's height projected from the breakout level.
 */
export const VolumeBreakoutParamsSchema = z.object({
  /** Lookback M for the resistance/support levels (default 20 bars). */
  lookback: z.number().int().positive().default(20),
  /** Volume baseline period P (default 20). */
  avgVolPeriod: z.number().int().positive().default(20),
  /** The gate k: V ≥ k · avgVol (default 2.0). */
  volumeMultiple: z.number().positive().default(2),
  interval: CandleIntervalSchema.default("5m"),
  /** Optional tightness filter: consolidation range / close must be ≤ this. */
  maxConsolidationPct: z.number().positive().optional(),
  /** Fallback target in R when the measured move degenerates. */
  targetR: z.number().positive().default(2),
  quantity: z.number().int().positive().default(1),
  allowShort: z.boolean().default(true),
});
export type VolumeBreakoutParams = z.infer<typeof VolumeBreakoutParamsSchema>;

export interface VolumeBreakoutState {
  params: VolumeBreakoutParams;
}

export const volumeBreakout: StrategyDefinition<
  VolumeBreakoutParams,
  VolumeBreakoutState
> = {
  type: "VOLUME_BREAKOUT",
  paramsSchema: VolumeBreakoutParamsSchema,
  interval: (p) => p.interval,
  requiredIndicators: (p) => [{ kind: "avgVolume", period: p.avgVolPeriod }],
  warmupBars: (p) => Math.max(p.lookback, p.avgVolPeriod) + 1,
  init: (params) => ({ params }),
  analyze(context, state): StrategyVerdict {
    const p = state.params;
    const candle = context.candle;
    // Prior M bars, EXCLUDING the current one (plan/16 §8).
    const prior = context.candles.slice(-(p.lookback + 1), -1);
    if (prior.length < p.lookback) {
      return hold("not enough bars for the consolidation levels");
    }
    const resistance = prior.reduce(
      (m, c) => Math.max(m, c.high),
      Number.NEGATIVE_INFINITY,
    );
    const support = prior.reduce(
      (m, c) => Math.min(m, c.low),
      Number.POSITIVE_INFINITY,
    );
    const height = resistance - support;

    if (
      p.maxConsolidationPct !== undefined &&
      height / candle.close > p.maxConsolidationPct
    ) {
      return hold("consolidation too wide to be a coil");
    }

    // The volume GATE (plan/16 §8) — checked before any price condition.
    const avgVol = context.indicators[`avgvol${p.avgVolPeriod}`];
    if (avgVol === undefined) return hold("avgVol not ready");
    const volumeRatio = avgVol > 0 ? candle.volume / avgVol : 0;
    if (volumeRatio < p.volumeMultiple) {
      return hold("no volume confirmation — breakout not trusted");
    }

    const confidence = (margin: number) =>
      clamp01(0.35 + Math.min(volumeRatio - p.volumeMultiple, 2) * 0.15 + margin * 5);

    if (candle.close > resistance) {
      // Polarity flip: broken resistance should now act as support.
      let stopLoss = Math.max(resistance, candle.low);
      if (stopLoss >= candle.close) stopLoss = resistance;
      const risk = candle.close - stopLoss;
      if (risk <= 0) return hold("degenerate risk at breakout");
      const measured = resistance + height;
      const target =
        measured > candle.close ? measured : candle.close + p.targetR * risk;
      return {
        side: "BUY",
        confidence: confidence((candle.close - resistance) / resistance),
        qtyProposal: p.quantity,
        stopLoss,
        target,
        reason: `close above ${String(p.lookback)}-bar resistance on ${volumeRatio.toFixed(1)}× volume`,
      };
    }

    if (p.allowShort && candle.close < support) {
      let stopLoss = Math.min(support, candle.high);
      if (stopLoss <= candle.close) stopLoss = support;
      const risk = stopLoss - candle.close;
      if (risk <= 0) return hold("degenerate risk at breakdown");
      const measured = support - height;
      const target =
        measured < candle.close ? measured : candle.close - p.targetR * risk;
      return {
        side: "SELL",
        confidence: confidence((support - candle.close) / support),
        qtyProposal: p.quantity,
        stopLoss,
        target,
        reason: `close below ${String(p.lookback)}-bar support on ${volumeRatio.toFixed(1)}× volume`,
      };
    }

    return hold("no breakout beyond the consolidation");
  },
};
