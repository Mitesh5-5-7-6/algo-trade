import type { EventPayload } from "@neelkanth/contracts";
import type {
  Position,
  PositionSide,
  SessionPhase,
  Signal,
} from "@neelkanth/core";
import type { PublishFn } from "../market-data/ports.js";
import type { RiskHandoff } from "./ports.js";

/** One (strategy, symbol)'s armed exit levels + its live position picture. */
interface Watch {
  strategyId: string;
  symbol: string;
  stopLoss?: number;
  target?: number;
  /** null until a position is confirmed OPEN — levels stay dormant till then. */
  side: PositionSide | null;
  qty: number;
}

export interface ExitWatcherDeps {
  /** Sole writer of the exit signal to `signals` (same store as the runner). */
  persistSignal(signal: Signal): Promise<void>;
  publish: PublishFn;
  /** The same synchronous risk→order path the runner uses (plan/14 §2). */
  handoff: RiskHandoff;
  nextSignalId(): string;
  session(): SessionPhase;
  /** Required error sink — no silent failures (plan/02 §10). */
  onError(error: unknown, context: Record<string, unknown>): void;
}

/**
 * The position watcher (plan/15 §5): monitors each open position against its
 * stop-loss/target on incoming prices and, on a hit, emits the exit signal
 * INTO THE SAME PIPELINE — through the Risk Engine (exits pass under the
 * asymmetry rule, plan/14 §5) and the Order Manager like any other signal.
 * One road to an order: an exit that bypassed the choke point would evade the
 * kill gate, the audit trail, and the duplicate check (invariant 3).
 *
 * Centralized here because SL/target monitoring is identical machinery for
 * every strategy — `analyze()` stays pure, and the price comparison runs once
 * per position, not once per strategy implementation.
 *
 * Levels arrive from entry signals (armed at handoff; dormant until the
 * position is confirmed OPEN by POSITION_UPDATED) and from dynamic updates
 * (e.g. SuperTrend's trailing stop via its next analyze(), plan/16 §7). A new
 * entry signal for the same (strategy, symbol) overwrites the old levels.
 */
export class ExitWatcher {
  private readonly watches = new Map<string, Watch>();

  constructor(private readonly deps: ExitWatcherDeps) {}

  private static key(strategyId: string, symbol: string): string {
    return `${strategyId}|${symbol}`;
  }

  private getOrCreate(strategyId: string, symbol: string): Watch {
    const key = ExitWatcher.key(strategyId, symbol);
    let watch = this.watches.get(key);
    if (watch === undefined) {
      watch = { strategyId, symbol, side: null, qty: 0 };
      this.watches.set(key, watch);
    }
    return watch;
  }

  /** Arm levels from an entry signal (called after the risk→order handoff). */
  armFromSignal(signal: Signal): void {
    if (signal.side === "HOLD") return;
    if (signal.stopLoss === undefined && signal.target === undefined) return;
    const watch = this.getOrCreate(signal.strategyId, signal.symbol);
    if (signal.stopLoss !== undefined) watch.stopLoss = signal.stopLoss;
    else delete watch.stopLoss;
    if (signal.target !== undefined) watch.target = signal.target;
    else delete watch.target;
  }

  /** Dynamic stop update — the trailing-stop path (plan/15 §5, plan/16 §7). */
  updateStop(strategyId: string, symbol: string, stopLoss: number): void {
    this.getOrCreate(strategyId, symbol).stopLoss = stopLoss;
  }

  /** Rebuild the position picture at boot (plan/13 §8 hydration companion). */
  hydrate(positions: readonly Position[]): void {
    for (const position of positions) {
      if (position.status !== "OPEN" || position.qty <= 0) continue;
      const watch = this.getOrCreate(position.strategyId, position.symbol);
      watch.side = position.side;
      watch.qty = position.qty;
    }
  }

  /** Track the live position: activation on OPEN, disarm on CLOSED. */
  onPositionUpdated(payload: EventPayload<"POSITION_UPDATED">): void {
    const key = ExitWatcher.key(payload.strategyId, payload.symbol);
    if (payload.status === "CLOSED" || payload.qty <= 0) {
      this.watches.delete(key);
      return;
    }
    const watch = this.getOrCreate(payload.strategyId, payload.symbol);
    watch.side = payload.side;
    watch.qty = payload.qty;
  }

  /**
   * The price check (plan/15 §5). Fires at most one exit per (strategy,
   * symbol): the watch is removed BEFORE the async emit, so a burst of ticks
   * can't double-fire; on emit failure the watch is restored and the next
   * price retries. Exits are only attempted while the session is open — the
   * Risk Engine's session check would block them anyway (plan/14 §4.1), and a
   * blocked exit would silently disarm a live stop.
   */
  async onPrice(symbol: string, price: number, ts: number): Promise<void> {
    if (this.deps.session() !== "open") return;
    for (const [key, watch] of [...this.watches]) {
      if (watch.symbol !== symbol || watch.side === null || watch.qty <= 0) {
        continue;
      }
      const long = watch.side === "LONG";
      const stopHit =
        watch.stopLoss !== undefined &&
        (long ? price <= watch.stopLoss : price >= watch.stopLoss);
      const targetHit =
        !stopHit &&
        watch.target !== undefined &&
        (long ? price >= watch.target : price <= watch.target);
      if (!stopHit && !targetHit) continue;

      const level = stopHit ? watch.stopLoss : watch.target;
      const reason = `${stopHit ? "stop-loss" : "target"} hit at ${String(price)} (level ${String(level ?? 0)}) — exiting ${watch.side}`;
      this.watches.delete(key); // disarm first: one exit per breach
      try {
        await this.emitExit(watch, price, ts, reason);
      } catch (error) {
        this.watches.set(key, watch); // restore — the next price retries
        this.deps.onError(error, {
          where: "exit-watcher",
          strategyId: watch.strategyId,
          symbol,
        });
      }
    }
  }

  private async emitExit(
    watch: Watch,
    price: number,
    ts: number,
    reason: string,
  ): Promise<void> {
    const signal: Signal = {
      signalId: this.deps.nextSignalId(),
      strategyId: watch.strategyId,
      symbol: watch.symbol,
      side: watch.side === "LONG" ? "SELL" : "BUY",
      confidence: 1, // mechanical exit — not a judgment call (plan/15 §5)
      qtyProposal: watch.qty,
      reason,
      contextSnapshot: {
        price,
        indicators: {},
        session: this.deps.session(),
        sentiment: 0,
      },
      ts,
    };
    await this.deps.persistSignal(signal);
    await this.deps.publish(
      "SIGNAL_CREATED",
      {
        signalId: signal.signalId,
        strategyId: signal.strategyId,
        symbol: signal.symbol,
        side: signal.side,
        confidence: signal.confidence,
        contextSnapshot: signal.contextSnapshot,
        ts: signal.ts,
      },
      signal.signalId,
    );
    await this.deps.handoff(signal); // risk → order, the one road (plan/12 §2)
  }
}
