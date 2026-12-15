import {
  CHECKPOINT_ASSUMED_DELTA,
  CHECKPOINT_MIN_CHANCE,
  CHECKPOINT_STOP_BUFFER,
  checkpointChance,
  checkpointLevels,
  checkpointUnderlying,
  intervalMs,
  isReboundEntry,
  parseHHMM,
  startOfDayIST,
  type Position,
  type Signal,
} from "@neelkanth/core";
import type { ExitReason } from "@neelkanth/core";
import type { EventPayload } from "@neelkanth/contracts";
import type { ExitPorts, ExitTrigger } from "./ports.js";

/**
 * The Exit Engine's triggers, as the Trade's vocabulary (ADR §9.2).
 *
 * Five of the seven exit reasons are produced here. STRATEGY_EXIT comes from
 * the Strategy Runner (Phase 3 D1), and BROKER_RECONCILIATION stays
 * unproduced: it describes a position that went away without being asked
 * to, which belongs with reconciliation. A reason is never approximated —
 * mapping a square-off onto TIME_EXIT because the names rhyme would put a
 * claim in the research dataset that no component ever made.
 */
const EXIT_REASON: Record<ExitTrigger, ExitReason> = {
  stop: "STOP_LOSS",
  target: "TAKE_PROFIT",
  time: "TIME_EXIT",
  square_off: "SESSION_CLOSE",
  manual: "MANUAL_EMERGENCY",
  // Profit taken at T1 or T2 because the next part was unlikely (14.17).
  checkpoint: "TAKE_PROFIT",
  // Out at SL1 or SL2 before the full stop (14.19): still a stop-loss exit.
  early_stop: "STOP_LOSS",
};

/**
 * What became of an exit handed to risk → order (audit A7).
 *
 * `placed: false` means no order exists — risk blocked it, or placement was
 * halted — so nothing is in flight and the exit must be tried again. A
 * handoff that reports nothing is read as placed: retrying on silence could
 * send a second closing order while the first is live.
 */
/**
 * The exit model's version (Phase 4 Q3) — which triggers exist and how a bar
 * is judged against them (Phase 3). Its arithmetic is pinned by the golden
 * record; bump this with any change to what the engine decides.
 */
export const EXIT_MODEL_VERSION = "1";

export interface ExitHandoffOutcome {
  readonly placed: boolean;
}

export interface ExitEngineDeps {
  ports: ExitPorts;
  /**
   * The same synchronous risk→order path a strategy signal takes (plan/14 §2),
   * optionally saying whether an order came of it.
   */
  handoff: (signal: Signal) => Promise<ExitHandoffOutcome | undefined>;
  nextSignalId: () => string;
  /** Confidence stamped on an exit — protective, so deliberately high. */
  exitConfidence?: number;
  /** Required error sink — no silent failures (plan/02 §10). */
  onError: (error: unknown, context: Record<string, unknown>) => void;
}

/** An exit is a market order; SELL closes a LONG, BUY closes a SHORT. */
const MINUTE_MS = 60_000;

/** A rebound trade is recognised only this close to its fill (14.19). */
const REBOUND_WINDOW_MS = 10 * MINUTE_MS;

function closingSide(position: Position): "BUY" | "SELL" {
  return position.side === "LONG" ? "SELL" : "BUY";
}

/**
 * The Exit Engine (plan/13, plan/14 §5): the thing that gets us *out*.
 *
 * A strategy proposes a stop and a target when it enters, and until now nothing
 * read them. The Paper Broker executes orders and does not monitor positions;
 * ORB latches `enteredUp` and never emits an exit; `marketHours.squareOff` was
 * configured, served and displayed while no engine acted on it. So a position,
 * once opened, closed only if some strategy happened to reverse. That is not a
 * risk model — it is the absence of one.
 *
 * Bar triggers are resolved against **closed bars**, judged against the levels
 * each bar opened with, so a decision is reproducible from stored candles:
 *
 * - **stop** — the bar's low (LONG) or high (SHORT) reached the stop, which a
 *   strategy's trailing rule may have tightened after earlier bars (D4).
 * - **target** — likewise for the take-profit.
 * - **time** — the position has been held past its strategy's limit (D2).
 *
 * And two that are not bars: **square_off**, the intraday flatten a strategy
 * may decline (D6), and **manual**, an operator's emergency exit (D5).
 *
 * When a single bar touches both stop and target, the **stop wins**. Nothing in
 * a 5-minute OHLC bar says which came first, and assuming the favourable one
 * would make every backtest optimistic in exactly the cases that hurt most
 * (plan/11 §2 — paper must not flatter live).
 *
 * It emits an ordinary `Signal` into the same `handoff` a strategy uses, so
 * risk sees it, the Order Manager places it, and the position projection closes
 * the position — one road to the broker (plan/12 §1). Because the exit is
 * risk-*reducing*, the Risk Engine's entry/exit asymmetry (plan/14 §5) exempts
 * it from the daily-loss and exposure gates: when limits are breached the
 * machine may still get out, never in.
 */
export class ExitEngine {
  private readonly deps: ExitEngineDeps;
  private readonly exitConfidence: number;
  /** positionIds already handed off, so a re-delivered bar can't double-exit. */
  private readonly exiting = new Set<string>();

  constructor(deps: ExitEngineDeps) {
    this.deps = deps;
    this.exitConfidence = deps.exitConfidence ?? 1;
  }

  /**
   * Forget positions that are no longer open, so the guard set does not grow
   * across a session and a symbol re-entered later can exit again.
   */
  private prune(open: readonly Position[]): void {
    const live = new Set(open.map((p) => p.positionId));
    for (const id of this.exiting) if (!live.has(id)) this.exiting.delete(id);
    for (const map of [this.passed, this.stopsJudged])
      for (const id of map.keys()) if (!live.has(id)) map.delete(id);
    for (const set of [this.reboundChecked, this.rebound])
      for (const id of set) if (!live.has(id)) set.delete(id);
  }

  /**
   * Evaluate stops and targets against a just-closed bar (plan/18 §6 ordering:
   * this runs on the same event the strategies decide on).
   * Never rejects — failures route to onError.
   */
  async onCandleClosed(candle: EventPayload<"CANDLE_CLOSED">): Promise<void> {
    try {
      const open = this.deps.ports.readOpenPositions();
      this.prune(open);
      for (const position of open) {
        if (position.symbol !== candle.symbol) continue;
        if (this.exiting.has(position.positionId)) continue;
        // Q3 rule 4: stop, then target, then time.
        const trigger =
          ExitEngine.breach(position, candle) ??
          this.heldTooLong(position, candle);
        if (trigger === null) {
          if (await this.alreadyExiting(position.positionId)) continue;
          // The three-part target (14.17): a checkpoint reached may end the
          // trade here, or move the stop to the entry for the next part.
          const early = await this.checkpoint(position, candle);
          if (early !== null) {
            if (!(await this.claim(position.positionId))) continue;
            await this.exit(
              position,
              early.trigger,
              candle.close,
              candle.ts,
              early.note,
            );
            continue;
          }
          // Judged against the levels the bar OPENED with; only now may the
          // bar's extreme move the stop, and only for the next bar (Q3).
          await this.trail(position, candle);
          continue;
        }
        if (!(await this.claim(position.positionId))) continue;
        await this.exit(position, trigger, candle.close, candle.ts);
      }
    } catch (error) {
      this.deps.onError(error, {
        where: "onCandleClosed",
        symbol: candle.symbol,
      });
    }
  }

  /**
   * Flatten everything still open at the intraday square-off (plan/13 §6).
   * Called from the session loop with the current time; a no-op before the
   * configured minute — the account's, or a strategy's own `squareOffAt`
   * (PLAN.md 14.48).
   */
  async onSessionTick(now: number, squareOffTs: number): Promise<void> {
    try {
      const open = this.deps.ports.readOpenPositions();
      const due = open.filter(
        (p) => now >= this.squareOffTsFor(p.strategyId, now, squareOffTs),
      );
      if (due.length === 0) return;
      this.prune(open);
      for (const position of due) {
        if (!this.squaresOff(position.strategyId)) continue;
        if (!(await this.claim(position.positionId))) continue;
        await this.exit(position, "square_off", position.avgEntryPrice, now);
      }
    } catch (error) {
      this.deps.onError(error, { where: "onSessionTick" });
    }
  }

  /**
   * Move the stop up behind a favourable bar (D4), for the bars after it.
   *
   * Called only once this bar has been judged. Trailing first would test the
   * bar's low against a stop raised from its own high — assuming the high
   * came first, which an OHLC bar does not say — and turned bars that took
   * profit into stop-outs (design §5.1, audit A1).
   *
   * Only ever tightens: a stop that could loosen would let a protected
   * position give its protection back. Persisted, because a restart that
   * forgot the trail would hand the position its entry stop.
   */
  private async trail(
    position: Position,
    candle: EventPayload<"CANDLE_CLOSED">,
  ): Promise<void> {
    const pct = this.deps.ports.readExitRules(
      position.strategyId,
    )?.trailingStopPct;
    if (pct === undefined) return;

    const candidate =
      position.side === "LONG"
        ? candle.high * (1 - pct)
        : candle.low * (1 + pct);
    const current = position.stopLoss;
    const tighter =
      current === undefined ||
      (position.side === "LONG" ? candidate > current : candidate < current);
    if (tighter)
      await this.deps.ports.updateStopLoss(position.positionId, candidate);
  }

  /**
   * Flatten one position on an operator's instruction (D5).
   *
   * Reported as MANUAL_EMERGENCY, which is the honest label: a human overrode
   * the system. Recording it as STRATEGY_EXIT would teach a strategy it did
   * something it did not do, and the research dataset would carry that
   * forever. Closes the whole position (Q1).
   *
   * False when there was nothing to close, an exit was already on its way, or
   * risk blocked this one — the operator is told rather than a second exit
   * sent, and never told "done" for a position still open (audit A7).
   */
  async exitNow(positionId: string, now: number): Promise<boolean> {
    try {
      const open = this.deps.ports.readOpenPositions();
      this.prune(open);
      const position = open.find((p) => p.positionId === positionId);
      if (position === undefined) return false;
      if (!(await this.claim(positionId))) return false;
      return await this.exit(position, "manual", position.avgEntryPrice, now);
    } catch (error) {
      this.deps.onError(error, { where: "exitNow", positionId });
      return false;
    }
  }

  /**
   * Whether this strategy flattens at the intraday square-off (D6).
   *
   * Defaults to TRUE, and the default is the decision: a strategy that has
   * said nothing is an intraday strategy. A strategy that is not running
   * reports no rules, so it is flattened too.
   */
  private squaresOff(strategyId: string): boolean {
    return (
      this.deps.ports.readExitRules(strategyId)?.squareOffAtSessionEnd ?? true
    );
  }

  /** When this strategy squares off today: its own minute, else the account's. */
  private squareOffTsFor(
    strategyId: string,
    now: number,
    accountTs: number,
  ): number {
    const own = this.deps.ports.readExitRules(strategyId)?.squareOffAt;
    return own === undefined
      ? accountTs
      : startOfDayIST(now) + parseHHMM(own) * MINUTE_MS;
  }

  /**
   * Whether the position has been held past its configured limit (D2).
   *
   * From `openedAt` — the entry FILL's time — to the CLOSE of the bar being
   * judged, which is when the decision is made. A bar's `ts` is its start;
   * measuring to it undercounted every hold by one bar (audit A6). Judged on
   * bar time, not the wall clock, so it is reproducible from stored candles.
   */
  private heldTooLong(
    position: Position,
    candle: EventPayload<"CANDLE_CLOSED">,
  ): ExitTrigger | null {
    const limit = this.deps.ports.readExitRules(
      position.strategyId,
    )?.maxHoldMinutes;
    if (limit === undefined) return null;
    const barClose = candle.ts + intervalMs(candle.interval);
    return barClose - position.openedAt >= limit * MINUTE_MS ? "time" : null;
  }

  /**
   * Whether an exit for this position is already on its way.
   *
   * Memory first — a warm session answers without a read. On a miss the
   * durable check runs, because the in-memory Set is empty after a restart
   * and the window it guards (handed off, not yet filled) is exactly the one
   * a restart lands in. A second exit would be a REVERSAL under Phase 2's
   * model, opening a phantom position rather than closing anything.
   */
  private async alreadyExiting(positionId: string): Promise<boolean> {
    if (this.exiting.has(positionId)) return true;
    if (await this.deps.ports.hasExitInFlight(positionId)) {
      this.exiting.add(positionId);
      return true;
    }
    return false;
  }

  /** Target checkpoints passed: 1 after T1, 2 after T2. */
  private readonly passed = new Map<string, number>();
  /** Stop-side checkpoints judged: 1 after SL1, 2 after SL2 (14.19). */
  private readonly stopsJudged = new Map<string, number>();
  /** Positions whose rebound test has run, and those it marked (14.19). */
  private readonly reboundChecked = new Set<string>();
  private readonly rebound = new Set<string>();

  /**
   * The three-part target and its stop-side mirror (PLAN.md 14.17, 14.19).
   * One entry, never added to, never partly sold: what this returns is a
   * reason to exit everything now; null is "hold".
   *
   * - Rule 3, once, at entry: a call bought at the pivot S1 (a put at R1) is
   *   a rebound trade, and its target becomes T1.
   * - Rule 1, before T1: the way to the stop in thirds. Crossing SL1 or SL2
   *   asks for the chance of a bounce — one part back toward the entry before
   *   the final stop. Unlikely → out now, a smaller loss. Otherwise wait.
   * - Rules 14.17 and 2: reaching T1 or T2 asks for the chance of the next
   *   one. Unlikely → out now. Otherwise hold, and the stop moves a little
   *   past the level left behind (the entry at T1, T1 at T2), so a fall back
   *   exits in profit.
   *
   * Off without an odds table (replay, the golden record). No chance known
   * for a case → hold; the gates only ever exit early. Progress is held in
   * memory; after a restart the stop's position says which targets passed.
   */
  private async checkpoint(
    position: Position,
    candle: EventPayload<"CANDLE_CLOSED">,
  ): Promise<{ trigger: "checkpoint" | "early_stop"; note: string } | null> {
    // A strategy may decline them (14.48: the virtual book's T2-or-stop rule).
    if (this.deps.ports.readExitRules(position.strategyId)?.checkpoints === false)
      return null;
    const table = this.deps.ports.readCheckpointOdds?.() ?? null;
    if (table === null) return null;
    const where = checkpointUnderlying(position);
    if (where === null) return null;

    const id = position.positionId;
    const long = position.side === "LONG";
    const sign = long ? 1 : -1;
    const entry = position.avgEntryPrice;
    const stop = position.stopLoss;
    const barClose = candle.ts + intervalMs(candle.interval);
    const index = this.deps.ports.readPrice?.(where.underlying) ?? null;
    const spot = where.option ? index : candle.close;
    const minutesSinceOpen =
      ((barClose + 19_800_000) % 86_400_000) / 60_000 - (9 * 60 + 15);
    const chanceOf = (part: number, back: number): number | null =>
      spot === null || spot <= 0
        ? null
        : checkpointChance(table, {
            underlying: where.underlying,
            direction: where.direction,
            minutesSinceOpen,
            movePct: (where.option ? part / CHECKPOINT_ASSUMED_DELTA : part) / spot,
            back,
          });
    const pct = (c: number) => `${String(Math.round(c * 100))}%`;
    const levels = checkpointLevels(position);

    // Rule 3: judged once, on the first bar after the fill.
    if (!this.reboundChecked.has(id)) {
      this.reboundChecked.add(id);
      const pivots = this.deps.ports.readPivots?.(where.underlying) ?? null;
      const underlyingNow = index ?? (where.option ? null : candle.close);
      if (
        levels !== null &&
        pivots !== null &&
        underlyingNow !== null &&
        this.deps.ports.updateTarget !== undefined &&
        barClose - position.openedAt <= REBOUND_WINDOW_MS &&
        isReboundEntry(where.direction, underlyingNow, pivots)
      ) {
        this.rebound.add(id);
        // The ordinary target check exits at T1 from the next bar on.
        await this.deps.ports.updateTarget(id, levels.t1);
        return null;
      }
    }

    // Where the stop sits says which targets have passed (after a restart).
    const derived =
      levels === null || stop === undefined
        ? 0
        : sign * (stop - levels.t1) >= 0
          ? 2
          : sign * (stop - entry) >= 0
            ? 1
            : 0;
    let passed = this.passed.get(id) ?? derived;

    // Rule 1: the stop side, while the stop is still on the loss side.
    if (passed === 0 && stop !== undefined && sign * (entry - stop) > 0) {
      const riskPart = Math.abs(entry - stop) / 3;
      const fell = (level: number) =>
        long ? candle.low <= level : candle.high >= level;
      let judged = this.stopsJudged.get(id) ?? 0;
      while (judged < 2 && fell(entry - sign * (judged + 1) * riskPart)) {
        judged += 1;
        this.stopsJudged.set(id, judged);
        // A bounce is one part back toward the entry before the final stop:
        // two parts away from SL1, one from SL2.
        const chance = chanceOf(riskPart, judged === 1 ? 2 : 1);
        if (chance !== null && chance < CHECKPOINT_MIN_CHANCE)
          return {
            trigger: "early_stop",
            note: `SL${String(judged)} crossed, chance of a bounce ${pct(chance)}`,
          };
      }
    }

    // The target side (14.17, rule 2). A rebound trade has T1 as its target.
    if (this.rebound.has(id) || levels === null) return null;
    const part = Math.abs(levels.t3 - entry) / 3;
    const reached = (level: number) =>
      long ? candle.high >= level : candle.low <= level;
    while (passed < 2 && reached(passed === 0 ? levels.t1 : levels.t2)) {
      const n = passed + 1; // the checkpoint just reached: T1 or T2
      // Holding moves the stop just past the level left behind: one part back.
      const chance = chanceOf(part, 1);
      if (chance !== null && chance < CHECKPOINT_MIN_CHANCE) {
        this.passed.set(id, n);
        return {
          trigger: "checkpoint",
          note: `checkpoint T${String(n)}, chance of T${String(n + 1)} ${pct(chance)}`,
        };
      }
      passed = n;
      this.passed.set(id, n);
      const newStop =
        (n === 1 ? entry : levels.t1) + sign * part * CHECKPOINT_STOP_BUFFER;
      if (stop === undefined || sign * (newStop - stop) > 0)
        await this.deps.ports.updateStopLoss(id, newStop);
    }
    return null;
  }

  /**
   * Take the right to exit this position, or say someone already has.
   *
   * The mark goes in BEFORE the first await. Checking memory, then waiting on
   * the durable check, then marking left a gap: two bar events closing at the
   * same minute (a 1m and a 5m bar) both passed the memory check, both waited,
   * both found no order in flight, and both sold. The second sell opened a
   * short call (paper, 2026-11-25 12:55, BANKNIFTY 64100 CE). Claimed
   * synchronously, the second caller sees the mark and stands down.
   *
   * An order already in flight from before a restart keeps the mark, as
   * `alreadyExiting` does.
   */
  private async claim(positionId: string): Promise<boolean> {
    if (this.exiting.has(positionId)) return false;
    this.exiting.add(positionId);
    return !(await this.deps.ports.hasExitInFlight(positionId));
  }

  /**
   * Which protective level the bar reached, if any. Stop is tested first — see
   * the class note on the both-touched case.
   */
  private static breach(
    position: Position,
    candle: EventPayload<"CANDLE_CLOSED">,
  ): ExitTrigger | null {
    const { stopLoss, target } = position;
    if (position.side === "LONG") {
      if (stopLoss !== undefined && candle.low <= stopLoss) return "stop";
      if (target !== undefined && candle.high >= target) return "target";
      return null;
    }
    if (stopLoss !== undefined && candle.high >= stopLoss) return "stop";
    if (target !== undefined && candle.low <= target) return "target";
    return null;
  }

  /**
   * Record the exit decision and hand it to risk → order (plan/14 §2).
   * True unless the handoff said no order came of it.
   */
  private async exit(
    position: Position,
    trigger: ExitTrigger,
    price: number,
    ts: number,
    note?: string,
  ): Promise<boolean> {
    this.exiting.add(position.positionId);
    const signal: Signal = {
      signalId: this.deps.nextSignalId(),
      strategyId: position.strategyId,
      symbol: position.symbol,
      side: closingSide(position),
      confidence: this.exitConfidence,
      qtyProposal: position.qty,
      reason: note === undefined ? `exit: ${trigger}` : `exit: ${note}`,
      exitReason: EXIT_REASON[trigger],
      // Carried so the order can be found again by position — the durable
      // guard has nothing to match on otherwise (D3).
      positionId: position.positionId,
      contextSnapshot: {
        price,
        indicators: {},
        session: "open",
        sentiment: 0,
      },
      ts,
    };
    // Persisted before it is acted on, like every other decision (plan/07):
    // an exit that fails downstream must still be visible as having been made.
    await this.deps.ports.persistSignal(signal);
    const outcome = await this.deps.handoff(signal);
    // No order came of it (risk blocked it), so nothing is in flight: clear
    // the mark, or every later bar skips the position and it stays open with
    // no exit coming until a restart — the orphan §7 forbids (audit A7).
    if (outcome?.placed === false) {
      this.exiting.delete(position.positionId);
      return false;
    }
    return true;
  }
}
