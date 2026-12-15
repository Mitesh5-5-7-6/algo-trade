import { StrategyRegistry } from "./registry.js";
import { emaCrossover } from "./ema-crossover.js";
import { rsiReversion } from "./rsi-reversion.js";
import { orb } from "./orb.js";
import { indexOptionMomentum } from "./index-option-momentum.js";
import { indexOptionFlowBreakout } from "./index-option-flow.js";
import { indexOptionSentimentFade } from "./index-option-sentiment-fade.js";
import { indexOptionPcrOi } from "./index-option-pcr-oi.js";
import { indexOptionMomentumScalper } from "./index-option-momentum-scalper.js";
import { openDrive } from "./open-drive.js";
import { ohl } from "./ohl.js";
import { vwapPullback } from "./vwap-pullback.js";
import { gapUp } from "./gap-up.js";
import { superTrendStrategy } from "./supertrend-strategy.js";
import { volumeBreakout } from "./volume-breakout.js";
import { virtualBook } from "./virtual-book.js";

export * from "./contract.js";
export * from "./registry.js";
export * from "./shared.js";
export * from "./ema-crossover.js";
export * from "./rsi-reversion.js";
export * from "./orb.js";
export * from "./index-option-momentum.js";
export * from "./index-option-flow.js";
export * from "./index-option-sentiment-fade.js";
export * from "./index-option-pcr-oi.js";
export * from "./index-option-momentum-scalper.js";
export * from "./index-option-profiles.js";
export * from "./open-drive.js";
export * from "./ohl.js";
export * from "./vwap-pullback.js";
export * from "./gap-up.js";
export * from "./supertrend-strategy.js";
export * from "./volume-breakout.js";
export * from "./virtual-book-rule.js";
export * from "./virtual-book-confluence.js";
export * from "./virtual-book.js";

/** The built-in strategy library — trend, breakout, mean reversion,
 *  index-option flow models, and the plain-equity library (plan/16),
 *  regime-complementary by design (plan/16 §9): trend (EMA, SuperTrend, VWAP
 *  pullback), mean-reversion (RSI), decisive-open plays (OHL, ORB, Gap Up),
 *  and consolidation→expansion (Volume Breakout) — and the virtual book
 *  (PLAN.md 14.48), the 17th, papered on its own money. */
export const BUILTIN_STRATEGIES = [
  emaCrossover,
  rsiReversion,
  orb,
  indexOptionMomentum,
  indexOptionFlowBreakout,
  indexOptionSentimentFade,
  indexOptionPcrOi,
  indexOptionMomentumScalper,
  openDrive,
  ohl,
  vwapPullback,
  gapUp,
  superTrendStrategy,
  volumeBreakout,
  virtualBook,
] as const;

/** Register the built-in strategy library into a registry (plan/15 §4). */
export function registerBuiltinStrategies(registry: StrategyRegistry): void {
  registry.register(emaCrossover);
  registry.register(rsiReversion);
  registry.register(orb);
  registry.register(indexOptionMomentum);
  registry.register(indexOptionFlowBreakout);
  registry.register(indexOptionSentimentFade);
  registry.register(indexOptionPcrOi);
  registry.register(indexOptionMomentumScalper);
  registry.register(openDrive);
  registry.register(ohl);
  registry.register(vwapPullback);
  registry.register(gapUp);
  registry.register(superTrendStrategy);
  registry.register(volumeBreakout);
  registry.register(virtualBook);
}

/** A registry pre-loaded with the built-in strategies. */
export function createStrategyRegistry(): StrategyRegistry {
  const registry = new StrategyRegistry();
  registerBuiltinStrategies(registry);
  return registry;
}
