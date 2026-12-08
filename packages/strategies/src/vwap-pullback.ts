import { z } from "zod";
import { CandleIntervalSchema, type StrategyVerdict } from "@neelkanth/core";
import type { StrategyDefinition } from "./contract.js";
import { clamp01, hold } from "./shared.js";

/**
 * VWAP bias + pullback (plan/16 §4): trade with the session's institutional
 * benchmark. Bias long when price is established above VWAP; enter on a
 * pullback into the ±b band whose candle CLOSES back above — the close-back is
 * the rejection that confirms buyers defended fair value (touching alone is
 * ambiguous). Exit long on a decisive close below VWAP (bias lost). Its
 * weakness is VWAP-hugging chop — the trap test.
 */
export const VwapPullbackParamsSchema = z.object({
  interval: CandleIntervalSchema.default("5m"),
  /** Pullback tolerance band b around VWAP (default ±0.1%). */
  band: z.number().positive().default(0.001),
  targetR: z.number().positive().default(2),
  quantity: z.number().int().positive().default(1),
  allowShort: z.boolean().default(true),
});
export type VwapPullbackParams = z.infer<typeof VwapPullbackParamsSchema>;

export interface VwapPullbackState {
  params: VwapPullbackParams;
}

export const vwapPullback: StrategyDefinition<
  VwapPullbackParams,
  VwapPullbackState
> = {
  type: "VWAP",
  paramsSchema: VwapPullbackParamsSchema,
  interval: (p) => p.interval,
  requiredIndicators: () => [{ kind: "vwap" }],
  // Early-session VWAP is unstable — few bars of volume (plan/16 §4
  // Weaknesses); demand a handful of bars before trusting it.
  warmupBars: () => 3,
  init: (params) => ({ params }),
  analyze(context, state): StrategyVerdict {
    const p = state.params;
    const vwap = context.indicators["vwap"];
    if (vwap === undefined) return hold("VWAP not ready");

    const candle = context.candle;
    const previous = context.candles[context.candles.length - 2];
    if (previous === undefined) return hold("need a prior bar for the bias");

    const upper = vwap * (1 + p.band);
    const lower = vwap * (1 - p.band);
    const range = candle.high - candle.low;
    // How cleanly the touch was rejected (plan/16 §4): wick through, close
    // back beyond — the close's distance from VWAP relative to the bar.
    const rejection = range > 0 ? Math.abs(candle.close - vwap) / range : 0;
    const confidence = clamp01(0.4 + rejection * 0.5);

    // --- Exit first: an open long whose bias broke (decisive close below) ---
    if (context.position !== null && context.position.side === "LONG") {
      if (candle.close < lower) {
        return {
          side: "SELL",
          confidence: 0.8,
          qtyProposal: context.position.qty,
          reason: "decisive close below VWAP — long bias lost",
        };
      }
      return hold("long bias intact");
    }
    if (context.position !== null && context.position.side === "SHORT") {
      if (candle.close > upper) {
        return {
          side: "BUY",
          confidence: 0.8,
          qtyProposal: context.position.qty,
          reason: "decisive close above VWAP — short bias lost",
        };
      }
      return hold("short bias intact");
    }

    // --- Long entry: established above, pulled back to the band, closed back above ---
    if (previous.close > upper && candle.low <= upper && candle.close > vwap) {
      const stopLoss = Math.min(lower, candle.low);
      const risk = candle.close - stopLoss;
      if (risk > 0) {
        return {
          side: "BUY",
          confidence,
          qtyProposal: p.quantity,
          stopLoss,
          target: candle.close + p.targetR * risk,
          reason: "pullback to VWAP rejected — buyers defended fair value",
        };
      }
    }

    // --- Short mirror (plan/16 §4) ---
    if (
      p.allowShort &&
      previous.close < lower &&
      candle.high >= lower &&
      candle.close < vwap
    ) {
      const stopLoss = Math.max(upper, candle.high);
      const risk = stopLoss - candle.close;
      if (risk > 0) {
        return {
          side: "SELL",
          confidence,
          qtyProposal: p.quantity,
          stopLoss,
          target: candle.close - p.targetR * risk,
          reason: "rally to VWAP rejected — sellers defended fair value",
        };
      }
    }

    return hold("no established bias with a rejected pullback");
  },
};
