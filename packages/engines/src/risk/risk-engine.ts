import {
  contradictsMarket,
  directionalSide,
  lossGuardLimits,
  type FnoSizingLog,
  type Position,
  type RiskCheckName,
  type RiskCheckResult,
  type RiskBook,
  type RiskDecision,
  type RiskLimits,
  type Signal,
} from "@neelkanth/core";
import { computeCharges } from "@neelkanth/broker";
import { resolveLimits } from "./resolve-limits.js";
import {
  describeFnoSizing,
  resolveFnoLimits,
  sizeEquity,
  sizeFno,
  toFnoSizingLog,
} from "./sizing.js";
import type { RiskPorts } from "./ports.js";

/** What `evaluateSize` hands back, whichever instrument class it sized. */
interface SizingOutcome {
  blocked: boolean;
  reason: string;
  cappedQty?: number;
  result: RiskCheckResult;
  /** Present for derivatives only — the lot arithmetic, for the audit trail. */
  fnoSizing?: FnoSizingLog;
}

export interface RiskEngineDeps {
  ports: RiskPorts;
  nextLogId?: () => string;
  /** Required error sink — no silent failures (plan/02 §10). */
  onError: (error: unknown, context: Record<string, unknown>) => void;
}

/**
 * The Risk Engine (plan/14): the pre-execution gate. Every signal passes its
 * checks before the Order Manager may submit — the last component that can say
 * "no" while "no" still costs nothing (plan/14 §1). Output is binary
 * (approved | blocked-with-reason); every decision, both ways, is logged
 * (plan/14 §7).
 *
 * `validate()` is called SYNCHRONOUSLY on the critical path (plan/02 §6, Regime
 * A, plan/14 §2): the duplicate and exposure checks must be atomic with order
 * placement, so this must never be separated from placement by a queue.
 *
 * Checks run cheapest-and-most-absolute first (plan/14 §4). The entry/exit
 * asymmetry (plan/14 §5) exempts risk-reducing signals from the market-bias,
 * daily-loss and size/exposure checks — when limits are breached, or the
 * market has turned, the machine may still get *out* of positions, never
 * *into* new ones. Fail-closed throughout: if risk state can't be read, block
 * (plan/14 §9).
 *
 * This engine also **sizes** the order (§4.4). It is the only component that
 * can: the strategy knows its setup and its stop, but not the capital, the
 * open exposure, or the contract's lot size. A strategy's `qtyProposal` is
 * therefore read as a ceiling on intent, not as the quantity to trade.
 */
export class RiskEngine {
  private readonly ports: RiskPorts;
  private readonly onError: RiskEngineDeps["onError"];

  constructor(deps: RiskEngineDeps) {
    this.ports = deps.ports;
    this.onError = deps.onError;
  }

  async validate(signal: Signal): Promise<RiskDecision> {
    const checks: RiskCheckResult[] = [];
    let stage: RiskCheckName = "session";
    try {
      const limits = resolveLimits(
        await this.ports.readGlobalLimits(),
        await this.ports.readStrategyOverride(signal.strategyId),
      );
      const position = await this.ports.readPosition(
        signal.strategyId,
        signal.symbol,
      );
      const riskIncreasing = isRiskIncreasing(signal, position);

      // --- Check 1: session (absolute; applies to exits too, plan/14 §4.1) ---
      stage = "session";
      const session = await this.ports.readSession();
      const sessionOk = session === "open";
      checks.push({ check: "session", passed: sessionOk, detail: session });
      if (!sessionOk) {
        return await this.finish(signal, checks, {
          decision: "blocked",
          failedCheck: "session",
          reason: `market not open (session: ${session})`,
        });
      }

      // No new risk after the intraday square-off: whatever opens now is
      // carried past the close the square-off exists to flatten before.
      if (riskIncreasing && this.ports.entriesClosed?.() === true) {
        checks.push({
          check: "session",
          passed: false,
          detail: "past the square-off time",
        });
        return await this.finish(signal, checks, {
          decision: "blocked",
          failedCheck: "session",
          reason:
            "past the intraday square-off time — no new entries until the next session",
        });
      }

      // --- Check 2: duplicate (applies to exits too, plan/14 §4.2, §5) ---
      stage = "duplicate";
      const duplicate = await this.ports.hasInflightIntent(
        signal.strategyId,
        signal.symbol,
        signal.side === "BUY" ? "BUY" : "SELL",
      );
      checks.push({ check: "duplicate", passed: !duplicate });
      if (duplicate) {
        return await this.finish(signal, checks, {
          decision: "blocked",
          failedCheck: "duplicate",
          reason: "equivalent intent already in flight or open",
        });
      }

      // --- Check 3: market bias (risk-increasing only, plan/14 §4, §5) ---
      // Reviewed BEFORE size is computed, so capital is never committed to a
      // direction the market as a whole contradicts. Exits are exempt by the
      // same asymmetry as every other non-absolute check: getting out is
      // always allowed, whatever the market is doing.
      stage = "marketBias";
      // HOLD never reaches the engine (the runner stops it), and it names no
      // direction, so it cannot contradict one.
      if (riskIncreasing && signal.side !== "HOLD") {
        const view = this.ports.readMarketView();
        // The direction, not the order side: a bought put is bearish.
        const against = contradictsMarket(
          directionalSide({ ...signal, side: signal.side }),
          view,
        );
        checks.push({
          check: "marketBias",
          passed: !against,
          detail: `${view.bias} — ${view.detail}`,
        });
        if (against) {
          return await this.finish(signal, checks, {
            decision: "blocked",
            failedCheck: "marketBias",
            reason: `${signal.side} against a ${view.bias} market — ${view.detail}`,
          });
        }
      } else {
        checks.push({
          check: "marketBias",
          passed: true,
          detail: "risk-reducing — exempt (plan/14 §5)",
        });
      }

      // --- Check 3b: applied lessons (risk-increasing only, PLAN.md 14.28) ---
      // Only lessons the operator applied, behind step-up; logged only when
      // one is in scope, so a decision without lessons reads as it always did.
      if (riskIncreasing && signal.side !== "HOLD") {
        stage = "lesson";
        const lesson = this.ports.readLessonVerdict?.(signal) ?? null;
        if (lesson !== null) {
          checks.push({
            check: "lesson",
            passed: !lesson.blocked,
            detail: lesson.detail,
          });
          if (lesson.blocked)
            return await this.finish(signal, checks, {
              decision: "blocked",
              failedCheck: "lesson",
              reason: lesson.detail,
            });
        }
      }

      // --- A risk book's own envelope (PLAN.md 14.48 D2) ---
      // In place of the global loss guards and sizing: the book's day stop,
      // then its own money. Every check above applied to it as to any other.
      // Entries only: an exit is exempt below whichever envelope holds it, so
      // even a book that cannot be read never keeps a position open.
      stage = "riskBook";
      const book = riskIncreasing
        ? (this.ports.readRiskBook?.(signal.strategyId) ?? null)
        : null;
      if (book !== null)
        return await this.validateInBook(signal, book, position, checks);

      // --- Check 4: daily loss (risk-increasing only, plan/14 §4.3, §5) ---
      stage = "dailyLoss";
      // The most this entry may lose at its stop (PLAN.md 14.42): what the
      // day's and the week's limits have left. Without it one trade could
      // take a day at ₹5,999 of ₹6,000 to ₹40,000.
      let lossRoom: number | undefined;
      if (riskIncreasing) {
        const loss = await this.ports.readDailyRealizedLoss();
        lossRoom = limits.maxDailyLoss - loss;
        const breach = loss >= limits.maxDailyLoss;
        checks.push({
          check: "dailyLoss",
          passed: !breach,
          detail: `realized loss ${String(loss)} vs limit ${String(limits.maxDailyLoss)}`,
        });
        if (breach) {
          return await this.finish(signal, checks, {
            decision: "blocked",
            failedCheck: "dailyLoss",
            reason: `daily realized loss ${String(loss)} ≥ limit ${String(limits.maxDailyLoss)}`,
          });
        }
      } else {
        checks.push({
          check: "dailyLoss",
          passed: true,
          detail: "risk-reducing — exempt (plan/14 §5)",
        });
      }

      // --- Checks 4b, 4c: skill 4's loss guards (risk-increasing only, PLAN.md 14.42) ---
      // The week's loss against its cap, then the session's losing streak.
      // Logged only where the runtime reads the record, so a decision made
      // without it reads as it always did.
      if (riskIncreasing && this.ports.readRecentLosses !== undefined) {
        stage = "weeklyLoss";
        const recent = await this.ports.readRecentLosses();
        const guard = lossGuardLimits(limits);
        const weekBreach = recent.weekLoss >= guard.maxWeeklyLoss;
        checks.push({
          check: "weeklyLoss",
          passed: !weekBreach,
          detail: `week's realized loss ${String(recent.weekLoss)} vs cap ${String(guard.maxWeeklyLoss)}`,
        });
        if (weekBreach)
          return await this.finish(signal, checks, {
            decision: "blocked",
            failedCheck: "weeklyLoss",
            reason: `this week's realized loss ${String(recent.weekLoss)} ≥ cap ${String(guard.maxWeeklyLoss)} — no new entries until Monday`,
          });
        lossRoom = Math.min(
          lossRoom ?? Infinity,
          guard.maxWeeklyLoss - recent.weekLoss,
        );

        stage = "lossStreak";
        const streakBreach = recent.streak >= guard.maxLossStreak;
        checks.push({
          check: "lossStreak",
          passed: !streakBreach,
          detail: `${String(recent.streak)} losses in a row today vs pause at ${String(guard.maxLossStreak)}`,
        });
        if (streakBreach)
          return await this.finish(signal, checks, {
            decision: "blocked",
            failedCheck: "lossStreak",
            reason: `${String(recent.streak)} losses in a row today — new entries paused for the rest of the session`,
          });
      }

      // --- Check 5: size / exposure (risk-increasing only, plan/14 §4.4, §5) ---
      stage = "positionSize";
      if (!riskIncreasing) {
        checks.push({
          check: "positionSize",
          passed: true,
          detail: "risk-reducing — exempt (plan/14 §5)",
        });
        return await this.finish(signal, checks, {
          decision: "approved",
          reducing: true,
        });
      }

      const sizing = await this.evaluateSize(
        signal,
        position,
        limits,
        lossRoom,
      );
      checks.push(sizing.result);
      if (sizing.blocked) {
        return await this.finish(
          signal,
          checks,
          {
            decision: "blocked",
            failedCheck: "positionSize",
            reason: sizing.reason,
          },
          sizing.fnoSizing,
        );
      }
      return await this.finish(
        signal,
        checks,
        sizing.cappedQty === undefined
          ? { decision: "approved" }
          : { decision: "approved", cappedQty: sizing.cappedQty },
        sizing.fnoSizing,
      );
    } catch (error) {
      // Fail closed (plan/14 §9): an unverifiable signal is unapproved.
      this.onError(error, {
        where: "validate",
        signalId: signal.signalId,
        stage,
      });
      const decision: RiskDecision = {
        decision: "blocked",
        failedCheck: stage,
        reason: "risk state unavailable — fail closed (plan/14 §9)",
      };
      await this.finish(signal, checks, decision).catch((logError: unknown) => {
        this.onError(logError, {
          where: "failClosedLog",
          signalId: signal.signalId,
        });
      });
      return decision;
    }
  }

  /**
   * Size the order (plan/14 §4.4): risk budget ÷ stop distance, rounded down
   * to whole lots, then capped by every exposure limit.
   *
   * `riskPerTrade × allocatedCapital` is what the trade is allowed to lose;
   * `|price − stopLoss|` is what one unit loses if the stop is hit; the
   * quotient is the quantity that makes those equal. This is why a stop is
   * mandatory here — without one there is no denominator, and "risk" would be
   * a number nobody could name.
   *
   * A `qtyProposal` still caps the result: a strategy that says "at most one
   * lot" is respected. It just no longer *sets* the size.
   */
  private async evaluateSize(
    signal: Signal,
    position: Position | null,
    limits: RiskLimits,
    lossRoom: number | undefined,
  ): Promise<SizingOutcome> {
    const room = lossRoom === undefined ? {} : { lossRoom };
    const block = (reason: string, detail: string): SizingOutcome => ({
      blocked: true,
      reason,
      result: { check: "positionSize", passed: false, detail },
    });

    const price = signal.contextSnapshot.price;
    const stopLoss = signal.stopLoss;
    if (stopLoss === undefined) {
      return block(
        "entry has no stop — cannot size by risk",
        "no stopLoss on signal",
      );
    }

    // The instrument decides which arithmetic applies. A derivative's
    // multiplier is not guessable and a wrong one mis-sizes every order, so an
    // unknown non-equity symbol is refused rather than assumed to be lot 1
    // (plan/17 §7).
    const instrument = this.ports.readInstrument(signal.symbol);
    if (instrument === null && !signal.symbol.endsWith("-EQ")) {
      return block(
        `${signal.symbol} is not in the symbol master — lot size unknown`,
        "instrument unknown, non-equity",
      );
    }

    const portfolio = await this.ports.readPortfolio(signal.strategyId);
    const opensNewPosition = position === null;
    const openCount = opensNewPosition
      ? await this.ports.readOpenPositionCount()
      : 0;

    if (instrument !== null && instrument.kind !== "EQUITY") {
      return this.sizeDerivative({
        signal,
        instrument,
        price,
        stopLoss,
        portfolio,
        limits,
        openCount,
        opensNewPosition,
        room,
      });
    }

    // --- Cash equity: shares, the original arithmetic ---
    if (opensNewPosition && openCount >= limits.maxOpenPositions) {
      return block(
        `open positions ${String(openCount)} ≥ max ${String(limits.maxOpenPositions)}`,
        "max open positions reached",
      );
    }

    const sized = sizeEquity({
      entryPrice: price,
      stopPrice: stopLoss,
      portfolio,
      limits,
      lotSize: instrument?.lotSize ?? 1,
      ...room,
      ...(signal.qtyProposal === undefined
        ? {}
        : { qtyProposal: signal.qtyProposal }),
    });

    if (sized.blockedReason !== null) {
      return block(
        sized.blockedReason,
        `risk≤${String(sized.byRisk)} cap≤${String(sized.byCapital)} ` +
          `avail≤${String(sized.byAvailable)} expo≤${String(sized.byExposure)}`,
      );
    }

    // ALWAYS returned, even when it equals the proposal. The Order Manager
    // falls back to `signal.qtyProposal` when this is absent, so omitting it
    // would silently trade the strategy's placeholder instead of the size the
    // risk budget just computed.
    return {
      blocked: false,
      reason: "",
      cappedQty: sized.quantity,
      result: {
        check: "positionSize",
        passed: true,
        detail:
          `qty ${String(sized.quantity)} shares — risk ₹${sized.riskBudget.toFixed(0)} ÷ ` +
          `₹${sized.riskPerUnit.toFixed(2)}/share = ${String(sized.byRisk)}` +
          (sized.quantity < sized.byRisk
            ? `, capped to ${String(sized.quantity)}`
            : "") +
          (sized.lossRoomBinds
            ? " — budget held to the loss limit's room"
            : ""),
      },
    };
  }

  /**
   * Size a derivative in whole lots (plan/14 §4.4).
   *
   * The lot is the smallest tradable unit, so every capacity is computed in
   * lots and the smallest wins — never a share capacity that a lot is then
   * floored out of. The full derivation is attached to the decision so a block
   * can name the binding constraint instead of a bare arithmetic remainder.
   */
  private sizeDerivative(input: {
    signal: Signal;
    instrument: NonNullable<ReturnType<RiskPorts["readInstrument"]>>;
    price: number;
    stopLoss: number;
    portfolio: Awaited<ReturnType<RiskPorts["readPortfolio"]>>;
    limits: RiskLimits;
    openCount: number;
    opensNewPosition: boolean;
    room: { lossRoom?: number };
  }): SizingOutcome {
    const result = sizeFno({
      symbol: input.signal.symbol,
      instrument: input.instrument,
      entryPrice: input.price,
      stopPrice: input.stopLoss,
      portfolio: input.portfolio,
      limits: resolveFnoLimits(input.limits),
      openPositionCount: input.openCount,
      opensNewPosition: input.opensNewPosition,
      ...input.room,
      ...(input.signal.qtyProposal === undefined
        ? {}
        : { qtyProposal: input.signal.qtyProposal }),
    });
    const fnoSizing = toFnoSizingLog(result);
    const detail = describeFnoSizing(result);

    if (result.blockedReason !== null) {
      return {
        blocked: true,
        reason: `F&O sizing: ${result.blockedReason}`,
        result: { check: "positionSize", passed: false, detail },
        fnoSizing,
      };
    }
    return {
      blocked: false,
      reason: "",
      cappedQty: result.quantity,
      result: { check: "positionSize", passed: true, detail },
      fnoSizing,
    };
  }

  /**
   * The rest of a book strategy's checks (PLAN.md 14.48 D2): the book's day
   * stop, its one-open limit, and a size from its own money — the most lots,
   * up to its cap, whose loss at the stop with charges stays within its risk
   * a trade and whose cost its cash covers. Entries only — `validate` never
   * sends an exit here. Throws when the book's state cannot be read;
   * `validate` blocks on that.
   */
  private async validateInBook(
    signal: Signal,
    book: RiskBook,
    position: Position | null,
    checks: RiskCheckResult[],
  ): Promise<RiskDecision> {
    if (this.ports.readRiskBookState === undefined)
      throw new Error(`${book.name}: the book's state has no reader`);
    const state = await this.ports.readRiskBookState(book, signal.strategyId);

    const stopped =
      book.maxLosingTradesPerDay > 0 &&
      state.losingTradesToday >= book.maxLosingTradesPerDay;
    checks.push({
      check: "riskBook",
      passed: !stopped,
      detail: `${book.name}: ${String(state.losingTradesToday)} losing trade(s) today vs stop at ${String(book.maxLosingTradesPerDay)}`,
    });
    if (stopped)
      return await this.finish(signal, checks, {
        decision: "blocked",
        failedCheck: "riskBook",
        reason: `${book.name} is done for the day: ${String(state.losingTradesToday)} losing trades`,
      });

    const block = (reason: string, detail: string) =>
      this.finish(
        signal,
        [...checks, { check: "positionSize", passed: false, detail }],
        {
          decision: "blocked",
          failedCheck: "positionSize",
          reason: `${book.name}: ${reason}`,
        },
      );
    if (
      position === null &&
      state.strategyOpenPositions >= book.maxOpenPerStrategy
    )
      return await block(
        `already ${String(state.strategyOpenPositions)} open of ${String(book.maxOpenPerStrategy)} for this strategy`,
        "one open per side",
      );
    const stop = signal.stopLoss;
    if (stop === undefined)
      return await block("entry has no stop — cannot size by risk", "no stopLoss on signal");
    const instrument = this.ports.readInstrument(signal.symbol);
    if (instrument === null)
      return await block(
        `${signal.symbol} is not in the symbol master — lot size unknown`,
        "instrument unknown",
      );

    const price = signal.contextSnapshot.price;
    const lotSize = instrument.lotSize;
    const charges = (at: number, qty: number, side: "BUY" | "SELL") =>
      computeCharges(at, qty, side, book.charges);
    const lossAtStop = (lots: number): number => {
      const qty = lots * lotSize;
      return (
        Math.abs(price - stop) * qty +
        charges(price, qty, "BUY") +
        charges(stop, qty, "SELL")
      );
    };
    const cost = (lots: number): number =>
      price * lots * lotSize + charges(price, lots * lotSize, "BUY");
    const cash = book.capital + state.realizedToday - state.investedValue;
    const proposedLots =
      signal.qtyProposal === undefined
        ? book.maxLotsPerTrade
        : Math.min(book.maxLotsPerTrade, Math.floor(signal.qtyProposal / lotSize));
    const money = (n: number) => `₹${n.toFixed(0)}`;

    if (lossAtStop(1) > book.riskPerTrade)
      return await block(
        `one lot loses ${money(lossAtStop(1))} at the stop with charges, over the ${money(book.riskPerTrade)} a trade`,
        `risk ${money(lossAtStop(1))} > ${money(book.riskPerTrade)}`,
      );
    if (cost(1) > cash)
      return await block(
        `one lot costs ${money(cost(1))}, more than the ${money(cash)} the book has free`,
        `cost ${money(cost(1))} > cash ${money(cash)}`,
      );
    if (proposedLots < 1)
      return await block("the strategy proposed less than a lot", "qtyProposal under a lot");
    let lots = 1;
    while (
      lots < proposedLots &&
      lossAtStop(lots + 1) <= book.riskPerTrade &&
      cost(lots + 1) <= cash
    )
      lots += 1;
    const qty = lots * lotSize;
    checks.push({
      check: "positionSize",
      passed: true,
      detail: `${book.name}: ${String(lots)} lot(s), qty ${String(qty)} — loses ${money(lossAtStop(lots))} at the stop with charges (≤ ${money(book.riskPerTrade)}), costs ${money(cost(lots))} of ${money(cash)} free`,
    });
    return await this.finish(signal, checks, {
      decision: "approved",
      cappedQty: qty,
    });
  }

  /** Persist the log (both ways), emit RISK_BLOCKED on a block, and return. */
  private async finish(
    signal: Signal,
    checks: RiskCheckResult[],
    decision: RiskDecision,
    fnoSizing?: FnoSizingLog,
  ): Promise<RiskDecision> {
    const blocked = decision.decision === "blocked";
    await this.ports.persistRiskLog({
      signalId: signal.signalId,
      strategyId: signal.strategyId,
      symbol: signal.symbol,
      decision: decision.decision,
      ...(blocked ? { failedCheck: decision.failedCheck } : {}),
      ...(blocked ? { reason: decision.reason } : {}),
      ...(decision.decision === "approved" && decision.cappedQty !== undefined
        ? { cappedQty: decision.cappedQty }
        : {}),
      checks,
      ...(fnoSizing === undefined ? {} : { fnoSizing }),
      ts: signal.ts,
    });
    if (blocked) {
      await this.ports.publish(
        "RISK_BLOCKED",
        {
          signalId: signal.signalId,
          strategyId: signal.strategyId,
          symbol: signal.symbol,
          failedCheck: decision.failedCheck,
          reason: decision.reason,
          ts: signal.ts,
        },
        signal.signalId,
      );
    }
    return decision;
  }
}

/**
 * A signal is risk-reducing when it closes or trims the current position (an
 * opposite-side fill); otherwise it opens or adds and is risk-increasing
 * (plan/14 §5).
 */
export function isRiskIncreasing(
  signal: Signal,
  position: Position | null,
): boolean {
  if (position === null) return true;
  const reducing =
    (position.side === "LONG" && signal.side === "SELL") ||
    (position.side === "SHORT" && signal.side === "BUY");
  return !reducing;
}
