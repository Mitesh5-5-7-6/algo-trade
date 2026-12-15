import type { Signal } from "@neelkanth/core";
import type { BookSignal } from "./day.js";
import type { Side } from "./settings.js";

/**
 * The paper strategy's decisions against the PC run's, candle by candle
 * (PLAN.md 14.48.7, design D6). Fills cannot be compared — there is no
 * expired option history — so the comparison is of decisions: the same plan,
 * the same odds, the same answer from the book's rule.
 *
 * Where they part, it says at which step: the plan (the bars differed — the
 * live feed's bar against FYERS's history), the odds, or the rule itself. Only
 * the last is a defect in the strategy; the first two are what the two
 * sources of bars and a second asking can differ by, and are counted so.
 */

export type CandleVerdict =
  /** The same plan, odds and decision — or, after the last candle, neither asked. */
  | "SAME"
  /** The same plan and odds, and the rule answered otherwise: a defect. */
  | "DECISION_DIFFERS"
  /** The same plan, other odds. */
  | "ODDS_DIFFER"
  /** Another entry, stop or target: the bars the two read differed. */
  | "PLAN_DIFFERS"
  /** The paper strategy recorded the candle as undecided, with why. */
  | "UNDECIDED"
  /** A candle the PC run decided and the paper strategy has no record of. */
  | "PC_ONLY"
  /** A candle the paper strategy planned and the PC run has no record of. */
  | "PAPER_ONLY";

/** What the paper strategy's signal says of one candle and side. */
export interface PaperDecision {
  candle: string;
  side: Side;
  /** "undecided: …" — no odds, so no decision. */
  undecided: string | null;
  /** The plan and what the book's rule made of it; null when none was set. */
  plan: {
    entry: number;
    stop: number;
    t2: number;
    share: number;
    bookBuys: boolean;
  } | null;
  /** Why there was no plan, when there was none. */
  reason: string;
}

export interface CandleComparison {
  candle: string;
  side: Side;
  verdict: CandleVerdict;
  pc: { buys: boolean; entry: number; stop: number; t2: number; share: number } | null;
  paper: PaperDecision | null;
}

const clock = (ts: number): string =>
  new Date(ts + 19_800_000).toISOString().slice(11, 16);

/** Prices that agree to the paisa. */
const same = (a: number, b: number): boolean => Math.abs(a - b) < 0.005;

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/** One stored `VIRTUAL_BOOK` signal, read as a decision. */
export function paperDecisionOf(signal: Signal, side: Side): PaperDecision {
  const detail = signal.detail ?? {};
  const candle =
    typeof detail["candle"] === "string" ? detail["candle"] : clock(signal.ts);
  const undecided = signal.reason.startsWith("undecided: ")
    ? signal.reason.slice("undecided: ".length)
    : null;
  const levels = detail["levels"] as Record<string, unknown> | undefined;
  const odds = detail["odds"] as Record<string, unknown> | undefined;
  const entry = num(levels?.["entry"]);
  const stop = num(levels?.["stop"]);
  const t2 = num(levels?.["t2"]);
  const targetFirst = num(odds?.["targetFirst"]);
  const replays = num(odds?.["replays"]);
  const bookBuys = detail["bookBuys"];
  const plan =
    entry !== null &&
    stop !== null &&
    t2 !== null &&
    targetFirst !== null &&
    replays !== null &&
    replays > 0 &&
    typeof bookBuys === "boolean"
      ? { entry, stop, t2, share: targetFirst / replays, bookBuys }
      : null;
  return { candle, side, undecided, plan, reason: signal.reason };
}

/** Every candle and side either decided, in time order, each with its verdict. */
export function compareDecisions(
  pc: readonly BookSignal[],
  paper: readonly PaperDecision[],
): { rows: CandleComparison[]; counts: Record<CandleVerdict, number> } {
  const key = (candle: string, side: Side) => `${candle}|${side}`;
  const pcBy = new Map(pc.map((s) => [key(s.candle, s.side), s]));
  // A candle decided twice (a restart) is read at its last record.
  const paperBy = new Map(paper.map((d) => [key(d.candle, d.side), d]));
  const at = new Map<string, { candle: string; side: Side }>();
  for (const { candle, side } of [...pc, ...paper])
    at.set(key(candle, side), { candle, side });
  const keys = [...at.keys()].sort();

  const rows: CandleComparison[] = [];
  for (const k of keys) {
    const { candle, side } = at.get(k) ?? { candle: "", side: "PE" };
    const p = pcBy.get(k) ?? null;
    const d = paperBy.get(k) ?? null;
    const pcView =
      p === null
        ? null
        : {
            buys: p.check.all,
            entry: p.entry,
            stop: p.stop,
            t2: p.t2,
            share: p.odds.targetFirst / p.odds.replays,
          };
    rows.push({
      candle,
      side,
      verdict: verdictOf(p, d),
      pc: pcView,
      paper: d,
    });
  }
  const counts: Record<CandleVerdict, number> = {
    SAME: 0,
    DECISION_DIFFERS: 0,
    ODDS_DIFFER: 0,
    PLAN_DIFFERS: 0,
    UNDECIDED: 0,
    PC_ONLY: 0,
    PAPER_ONLY: 0,
  };
  for (const r of rows) counts[r.verdict] += 1;
  return { rows, counts };
}

function verdictOf(
  pc: BookSignal | null,
  paper: PaperDecision | null,
): CandleVerdict {
  if (paper === null) return "PC_ONLY";
  if (paper.undecided !== null) return "UNDECIDED";
  if (pc === null) return paper.plan === null ? "SAME" : "PAPER_ONLY";
  if (paper.plan === null)
    // From the last candle on the paper strategy asks nothing, by design;
    // the PC run still plans and its rule says no. Earlier, a missing plan
    // means the paper strategy could not read the day the PC run read.
    return pc.check.early ? "PLAN_DIFFERS" : "SAME";
  const plan = paper.plan;
  if (!same(plan.entry, pc.entry) || !same(plan.stop, pc.stop) || !same(plan.t2, pc.t2))
    return "PLAN_DIFFERS";
  if (plan.share !== pc.odds.targetFirst / pc.odds.replays) return "ODDS_DIFFER";
  return plan.bookBuys === pc.check.all ? "SAME" : "DECISION_DIFFERS";
}
