import type { CardGreeks, GreeksSnapshot, TradeCard } from "@neelkanth/core";

export type { CardGreeks, GreeksSnapshot, TradeCard };

/** A price for a card: Indian grouping, at most two decimals, or a dash. */
export function price(value: number | null): string {
  return value === null
    ? "—"
    : value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

/** The card's time of day in IST, HH:MM. */
export function cardTime(ts: number): string {
  return new Date(ts + 19_800_000).toISOString().slice(11, 16);
}

/** `NSE:BANKNIFTY26NOV62100CE` → `BANKNIFTY26NOV62100CE`. */
export function bareSymbol(symbol: string): string {
  return symbol.replace(/^[A-Z]+:/, "");
}

/**
 * The Phase 14 test subjects (ORB, EMA crossover), as
 * `apps/api/src/paper/subject.ts` names them. They hold the INDEX itself, a
 * few units, to test the pipeline against its replay (PHASE_14 design D1) —
 * never an option — so their prices are index points.
 */
export function isTestSubject(strategyId: string): boolean {
  return strategyId.startsWith("subject_");
}

/** `NSE:NIFTY50-INDEX` → `NIFTY 50 index`; null for anything that is not an index. */
export function indexName(symbol: string): string | null {
  const m = /^[A-Z]+:([A-Z0-9]+)-INDEX$/.exec(symbol);
  if (m === null) return null;
  const name = m[1] ?? "";
  return name === "NIFTY50"
    ? "NIFTY 50 index"
    : name === "NIFTYBANK"
      ? "BANK NIFTY index"
      : `${name} index`;
}

/** Where the card's numbers come from, in the operator's words. */
export function describeBasis(card: TradeCard): string {
  switch (card.basis) {
    case "OPTION_STRATEGY":
      return "The option strategy's own order";
    case "INDEX_SUGGESTED":
      return card.estimated
        ? `Suggested ATM option; SL and target estimated from the index at delta ${String(card.assumedDelta ?? 0.5)}`
        : "Suggested ATM option; its premium is unknown";
    case "DIRECT":
      return "The symbol itself";
  }
}

/** What became of a card's entry, as the API serves it (2026-11-20). */
export type CardLive =
  | {
      state: "OPEN";
      symbol: string;
      qty: number;
      avgEntryPrice: number;
      ltp: number | null;
      ltpAt: number | null;
      unrealizedPnl: number | null;
      stopLoss: number | null;
      target: number | null;
      stale: boolean;
    }
  | {
      state: "CLOSED";
      symbol: string;
      exitPrice: number | null;
      exitReason: string | null;
      exitTime: number | null;
      netPnl: number | null;
    }
  | { state: "NOT_FILLED" };

export type LiveTradeCard = TradeCard & {
  live?: CardLive;
  /** The option's Greeks, at the buy and live (PLAN.md 14.29). */
  greeks?: CardGreeks;
};

/** A signed number: "+12.40", "−3.10" (a real minus sign), "0.00". */
export function signed(value: number, digits = 2): string {
  const fixed = Math.abs(value).toFixed(digits);
  if (Number(fixed) === 0) return (0).toFixed(digits);
  return `${value < 0 ? "−" : "+"}${fixed}`;
}

/**
 * The index move a day that time decay costs: theta over delta, in index
 * points — what the index must move the trade's way just to stand still.
 * Null when delta is too small for the answer to mean anything.
 */
export function thetaCoverPoints(
  thetaPerDay: number,
  delta: number,
): number | null {
  if (Math.abs(delta) < 0.05) return null;
  return Math.abs(thetaPerDay) / Math.abs(delta);
}

/**
 * The three-part target the Exit Engine runs (PLAN.md 14.17): the way from
 * the buy price to the final target in equal thirds. From the live position
 * when there is one — those are the levels the engine judges, an index
 * strategy's in index points — else from the card's own numbers.
 *
 * `stopAtEntry`: the stop has been moved to the buy price, which the engine
 * does only once T1 is reached and the chance of T2 was good enough to hold.
 */
export interface CardCheckpoints {
  t1: number;
  t2: number;
  t3: number;
  /** SL1 / SL2 on the way to the stop, while the stop is still below the buy price. */
  sl1: number | null;
  sl2: number | null;
  stop: number | null;
  /** The symbol the levels are in: the option, or the index a strategy holds. */
  on: string;
  /** The stop has moved up: past the buy price (after T1) or past T1 (after T2). */
  stopAtEntry: boolean;
  stopPastT1: boolean;
  /** A rebound trade (14.19 rule 3): its target was lowered to T1. */
  rebound: boolean;
}

export function cardCheckpoints(card: LiveTradeCard): CardCheckpoints | null {
  const live = card.live?.state === "OPEN" ? card.live : null;
  const entry = live?.avgEntryPrice ?? card.entry;
  // A rebound trade's live target is its T1; the levels stay those of the
  // strategy's own target, which only an option strategy's card has in the
  // same units as its position.
  const rebound =
    live !== null &&
    card.basis === "OPTION_STRATEGY" &&
    live.target !== null &&
    card.target !== null &&
    Math.abs(live.target - card.target) > 0.01 * Math.abs(card.target);
  const target = rebound ? card.target : (live?.target ?? card.target);
  const on = live?.symbol ?? card.contract ?? card.underlying;
  if (entry === null || target === null || target === entry) return null;
  const third = (target - entry) / 3;
  const long = target > entry;
  const sign = long ? 1 : -1;
  const stop = live === null ? card.stopLoss : live.stopLoss;
  const t1 = entry + third;
  // SL1 / SL2 exist only while the stop is still on the loss side.
  const lossSide = stop !== null && sign * (entry - stop) > 0;
  const riskPart = lossSide ? Math.abs(entry - stop) / 3 : 0;
  return {
    t1,
    t2: entry + 2 * third,
    t3: target,
    sl1: lossSide ? entry - sign * riskPart : null,
    sl2: lossSide ? entry - sign * 2 * riskPart : null,
    stop,
    on,
    stopAtEntry: stop !== null && sign * (stop - entry) >= -0.005,
    stopPastT1: stop !== null && sign * (stop - t1) >= -0.005,
    rebound,
  };
}

/**
 * The card's levels in rupees (PLAN.md 14.34, operator request 2026-12-01):
 * what reaching each one makes or loses, before charges — for the position
 * held, or one lot before a fill. Only on the option itself: rupees of an
 * index level mean nothing to an option buyer.
 */
export interface RupeeLevels {
  /** Units the rupees are for. */
  units: number;
  /** POSITION: the quantity paper holds now; LOT: one lot, before a fill. */
  basis: "POSITION" | "LOT";
  /** Worked from premium levels estimated off the index (an index strategy's card). */
  estimated: boolean;
  t1: number;
  t2: number;
  t3: number;
  sl1: number | null;
  sl2: number | null;
  /** The stop now — a profit once it has moved past the buy price. */
  stop: number | null;
}

export function rupeeLevels(card: LiveTradeCard): RupeeLevels | null {
  const checkpoints = cardCheckpoints(card);
  const live = card.live?.state === "OPEN" ? card.live : null;
  const held = live !== null && live.symbol === card.contract ? live : null;
  if (
    checkpoints !== null &&
    card.contract !== null &&
    checkpoints.on === card.contract
  ) {
    const entry = held?.avgEntryPrice ?? card.entry;
    const units = held?.qty ?? card.lotSize;
    if (entry === null || units === null) return null;
    const rs = (level: number | null): number | null =>
      level === null ? null : (level - entry) * units;
    return {
      units,
      basis: held === null ? "LOT" : "POSITION",
      estimated: card.estimated,
      t1: (checkpoints.t1 - entry) * units,
      t2: (checkpoints.t2 - entry) * units,
      t3: (checkpoints.t3 - entry) * units,
      sl1: rs(checkpoints.sl1),
      sl2: rs(checkpoints.sl2),
      stop: rs(checkpoints.stop),
    };
  }
  // An index strategy holding the index: its card's premium estimates, a lot.
  if (
    card.basis !== "INDEX_SUGGESTED" ||
    card.entry === null ||
    card.target === null ||
    card.lotSize === null
  )
    return null;
  const lot = card.lotSize;
  const part = ((card.target - card.entry) * lot) / 3;
  const stop =
    card.stopLoss === null ? null : (card.stopLoss - card.entry) * lot;
  return {
    units: lot,
    basis: "LOT",
    estimated: true,
    t1: part,
    t2: 2 * part,
    t3: 3 * part,
    sl1: stop === null ? null : stop / 3,
    sl2: stop === null ? null : (2 * stop) / 3,
    stop,
  };
}

/** How long ago a price arrived, in the fewest words: "5s", "3m", "22h". */
export function age(ts: number | null | undefined, now: number): string {
  if (ts === null || ts === undefined) return "no price yet";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${String(s)}s ago`;
  if (s < 3600) return `${String(Math.round(s / 60))}m ago`;
  return `${String(Math.round(s / 3600))}h ago`;
}

/**
 * Where a price sits between the stop (0) and the target (1), for a progress
 * bar; clamped to the bar. Null without both levels. A short position's stop
 * is above its target, and the same arithmetic holds.
 */
export function progress(
  value: number | null | undefined,
  stop: number | null | undefined,
  target: number | null | undefined,
): number | null {
  if (
    value === null ||
    value === undefined ||
    stop === null ||
    stop === undefined ||
    target === null ||
    target === undefined ||
    target === stop
  )
    return null;
  return Math.min(1, Math.max(0, (value - stop) / (target - stop)));
}

/** How a closed trade ended, in the operator's words. */
export function describeExit(reason: string | null): string {
  switch (reason) {
    case "TAKE_PROFIT":
      return "Target hit";
    case "STOP_LOSS":
      return "Stopped out";
    case "SESSION_CLOSE":
      return "Squared off at 15:12";
    case "STRATEGY_EXIT":
      return "Strategy exit";
    case "MANUAL":
    case "MANUAL_EMERGENCY":
      return "Closed by hand";
    case "EXPIRY":
      return "Expired — settled at its value at expiry";
    default:
      return reason ?? "Closed";
  }
}
