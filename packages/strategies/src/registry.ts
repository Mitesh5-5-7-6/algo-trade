import {
  isDailyInterval,
  type CandleInterval,
  type DerivativeTarget,
  type MarketContext,
  type SetupOddsPlan,
  type StrategyVerdict,
} from "@neelkanth/core";
import type { IndicatorSpec } from "@neelkanth/indicators";
import type { SignalResolution, StrategyDefinition } from "./contract.js";

/**
 * A strategy instance with its generic Params/State boxed away, so the runner
 * can hold heterogeneous strategies in one collection without `any`. `analyze`
 * closes over this instance's own state (plan/15 §7: one instance per
 * (strategy, symbol), state private).
 */
export interface RunnableStrategy {
  readonly type: string;
  readonly interval: CandleInterval;
  requiredIndicators(): readonly IndicatorSpec[];
  requiresOptionChain(): boolean;
  /** Whether the runner must ask the Time Machine before `analyze` (14.48). */
  requiresSetupOdds(): boolean;
  /** The candle's plans to ask the odds of; empty for a strategy that asks none. */
  oddsPlans(context: MarketContext): readonly SetupOddsPlan[];
  /** Bars of context needed beyond the runner's window, or null for its window. */
  contextBars(): number | null;
  warmupBars(): number;
  /** The derivative contract shape to trade, or null for "trade what I analyse". */
  derivative(): DerivativeTarget | null;
  analyze(context: MarketContext): StrategyVerdict;
  /**
   * Hand this instance the fate of a signal it emitted (§0.5.5).
   *
   * A no-op for strategies that do not implement it, so the runner can call it
   * unconditionally rather than asking first.
   */
  onSignalOutcome(resolution: SignalResolution): void;
  /**
   * This instance's persistable state (§0.5.6).
   *
   * `null` means the strategy does not implement snapshotting — a fact the
   * runner acts on rather than a value it stores. It is not spelled in the
   * type, because `unknown` already admits null and saying so twice reads as
   * though the two were distinguishable.
   */
  snapshot(): unknown;
  /** Rebuild from a snapshot. Returns false when this strategy cannot. */
  restore(snapshot: unknown): boolean;
  /** The state shape's version, or null when the strategy is not persisted. */
  readonly stateVersion: string | null;
}

function instantiate<P, S>(
  def: StrategyDefinition<P, S>,
  rawParams: unknown,
  symbol: string,
): RunnableStrategy {
  // Validate operator config at the boundary (plan/15 §4, plan/04 §4).
  const params = def.paramsSchema.parse(rawParams);
  // Daily bars are research data only (design LIVE_READINESS_AND_EXTENSIONS
  // §7.2 Q3). Refused here, at the one door every strategy goes through —
  // live, paper, replay and backtest alike — rather than in each schema.
  const interval = def.interval(params);
  if (isDailyInterval(interval)) {
    throw new Error(
      `strategy ${def.type} refuses the ${interval} interval: daily bars are for research and the scanner, never for trading`,
    );
  }
  const state = def.init(params, symbol);
  return {
    type: def.type,
    interval,
    requiredIndicators: () => def.requiredIndicators(params),
    requiresOptionChain: () => def.requiresOptionChain?.(params) ?? false,
    requiresSetupOdds: () => def.requiresSetupOdds?.(params) ?? false,
    oddsPlans: (context) => def.oddsPlans?.(context, state) ?? [],
    contextBars: () => def.contextBars?.(params) ?? null,
    warmupBars: () => def.warmupBars(params),
    derivative: () => def.derivative?.(params) ?? null,
    analyze: (context) => def.analyze(context, state),
    onSignalOutcome: (resolution) => {
      def.onSignalOutcome?.(state, resolution);
    },
    stateVersion: def.stateVersion ?? null,
    snapshot: () => (def.snapshot === undefined ? null : def.snapshot(state)),
    restore: (snapshot) => {
      if (def.restore === undefined) return false;
      def.restore(state, snapshot);
      return true;
    },
  };
}

/**
 * The strategy registry (plan/15 §4): maps a stored `type` string to code. The
 * operator's config is data; the registry is what turns data into a running
 * strategy, so adding a strategy to the library is one registration — and an
 * unknown type fails loudly at enable time, not mysteriously at runtime.
 */
export class StrategyRegistry {
  private readonly factories = new Map<
    string,
    (rawParams: unknown, symbol: string) => RunnableStrategy
  >();

  /** Register a strategy definition. `register<P,S>` captures the generics in
   *  the closure, so the stored factory is monomorphic and `any`-free. */
  register<P, S>(def: StrategyDefinition<P, S>): void {
    if (this.factories.has(def.type)) {
      throw new Error(`strategy type already registered: ${def.type}`);
    }
    this.factories.set(def.type, (rawParams, symbol) =>
      instantiate(def, rawParams, symbol),
    );
  }

  has(type: string): boolean {
    return this.factories.has(type);
  }

  /** The registered type names — the control plane's create-form catalog. */
  types(): string[] {
    return [...this.factories.keys()];
  }

  /** Instantiate a per-symbol strategy instance; throws on an unknown type. */
  instantiate(
    type: string,
    rawParams: unknown,
    symbol: string,
  ): RunnableStrategy {
    const factory = this.factories.get(type);
    if (factory === undefined) {
      throw new Error(`unknown strategy type: ${type}`);
    }
    return factory(rawParams, symbol);
  }
}
