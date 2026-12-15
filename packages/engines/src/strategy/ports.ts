import type {
  Candle,
  CandleInterval,
  DerivativeTarget,
  Instrument,
  Position,
  SessionContext,
  Signal,
  OptionChainSnapshot,
  SetupOdds,
  SetupOddsQuestion,
} from "@neelkanth/core";
import type { IndicatorSpec } from "@neelkanth/indicators";
import type { PublishFn } from "../market-data/ports.js";

/**
 * Infrastructure the Strategy Engine reads/writes through, injected so the
 * runner stays infra-free and unit-testable (plan/05 §3). The composition root
 * implements these with redis (hot session), db (candle window, position read,
 * signals write), and the bus; tests pass in-memory fakes.
 */
export interface StrategyPorts {
  /** Current session phase + minutes-since-open (plan/15 §3, from hot:session). */
  readSession(): Promise<SessionContext>;
  /** The recent candle window (oldest→newest, incl. the just-closed bar). */
  readCandleWindow(
    symbol: string,
    interval: CandleInterval,
    count: number,
  ): Promise<Candle[]>;
  /** This strategy's open position for the symbol, read-only (plan/13 §7). */
  readPosition(strategyId: string, symbol: string): Promise<Position | null>;
  /** Cached AI sentiment; 0 when absent (Phase 1, plan/20). */
  readSentiment(symbol: string): Promise<number>;
  /** Latest normalized option chain; absent when the feed has no chain data. */
  readOptionChain?(underlying: string): Promise<OptionChainSnapshot | null>;
  /**
   * The Time Machine's odds for one plan (PLAN.md 14.48), asked of the
   * research service for a strategy that declares `requiresSetupOdds`.
   *
   * Rejects, in words the operator can act on, when there is no answer — a
   * refusal, a service asleep, an answer with no odds in it. The runner
   * bounds it too, and either way the candle is recorded as undecided.
   * Absent: such a strategy is never analysed, and every candle says why.
   */
  readSetupOdds?(question: SetupOddsQuestion): Promise<SetupOdds>;
  /** Persist the decision to `signals` — sole owner (plan/02 §8, plan/07). */
  persistSignal(signal: Signal): Promise<void>;
  /**
   * Resolve a declared derivative target into the contract to trade
   * (plan/15 §4, plan/17 §7).
   *
   * Lives here rather than in `analyze()` because the answer depends on live
   * spot and on the clock — the right strike moves with the index and the
   * right expiry changes weekly — and `analyze()` is pure by contract.
   * Returns null when the symbol master cannot name a contract, which the
   * runner must treat as "do not trade", never as "trade the underlying".
   */
  resolveContract(
    target: DerivativeTarget,
    side: "BUY" | "SELL",
    spot: number,
    now: number,
  ): Instrument | null;
  /** Last traded price for a symbol, for pricing a resolved contract. */
  readPrice(symbol: string): number | null;
  /**
   * Load this instance's persisted state (§0.5.6), or null when it has none.
   *
   * Optional: a deployment that does not persist strategy state simply omits
   * it, and every strategy starts cold — which is the behaviour that existed
   * before, made explicit rather than implicit.
   */
  loadStrategyState?(
    strategyId: string,
    symbol: string,
  ): Promise<StoredStrategyState | null>;
  /** Persist this instance's state. Paired with `loadStrategyState`. */
  saveStrategyState?(state: StoredStrategyState): Promise<void>;
  publish: PublishFn;
}

/**
 * A strategy instance's state as it is stored (§0.5.6).
 *
 * `type` and `stateVersion` travel with the snapshot because they are what
 * makes reading it back safe: a snapshot is an opaque blob whose meaning lives
 * entirely in the code that wrote it.
 */
export interface StoredStrategyState {
  strategyId: string;
  symbol: string;
  type: string;
  stateVersion: string;
  snapshot: unknown;
  updatedAt: number;
}

/**
 * Called when a strategy is enabled so the engine arranges for its indicators
 * to exist and be warmed (plan/15 §2, plan/18 §4). The composition root wires
 * this to IndicatorEngine.registerSpec + warmUp.
 */
export type IndicatorProvisioner = (
  symbol: string,
  interval: CandleInterval,
  specs: readonly IndicatorSpec[],
) => Promise<void>;

/**
 * The synchronous risk→order handoff (plan/02 §6 Regime A, plan/14 §2). The
 * runner calls this with an approved-for-forwarding signal; the composition
 * root wires it to `RiskEngine.validate()` → `OrderManager.place()` as a
 * direct in-process call — never a queue, or the duplicate-order race reopens.
 */
export type RiskHandoff = (signal: Signal) => Promise<void>;
