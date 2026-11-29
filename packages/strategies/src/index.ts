import { StrategyRegistry } from "./registry.js";
import { emaCrossover } from "./ema-crossover.js";
import { rsiReversion } from "./rsi-reversion.js";
import { orb } from "./orb.js";
import { ohl } from "./ohl.js";
import { vwapPullback } from "./vwap-pullback.js";
import { gapUp } from "./gap-up.js";
import { superTrendStrategy } from "./supertrend-strategy.js";
import { volumeBreakout } from "./volume-breakout.js";

export * from "./contract.js";
export * from "./registry.js";
export * from "./shared.js";
export * from "./ema-crossover.js";
export * from "./rsi-reversion.js";
export * from "./orb.js";
export * from "./ohl.js";
export * from "./vwap-pullback.js";
export * from "./gap-up.js";
export * from "./supertrend-strategy.js";
export * from "./volume-breakout.js";

/** The full eight-strategy library (plan/16), regime-complementary by design
 *  (plan/16 §9): trend (EMA, SuperTrend, VWAP pullback), mean-reversion (RSI),
 *  decisive-open plays (OHL, ORB, Gap Up), and consolidation→expansion
 *  (Volume Breakout). */
export const BUILTIN_STRATEGIES = [
  emaCrossover,
  rsiReversion,
  orb,
  ohl,
  vwapPullback,
  gapUp,
  superTrendStrategy,
  volumeBreakout,
] as const;

/** Register the built-in strategy library into a registry (plan/15 §4). */
export function registerBuiltinStrategies(registry: StrategyRegistry): void {
  registry.register(emaCrossover);
  registry.register(rsiReversion);
  registry.register(orb);
  registry.register(ohl);
  registry.register(vwapPullback);
  registry.register(gapUp);
  registry.register(superTrendStrategy);
  registry.register(volumeBreakout);
}

/** A registry pre-loaded with the built-in strategies. */
export function createStrategyRegistry(): StrategyRegistry {
  const registry = new StrategyRegistry();
  registerBuiltinStrategies(registry);
  return registry;
}
