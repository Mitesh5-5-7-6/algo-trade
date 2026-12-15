import { describe, expect, it } from "vitest";
import type { Signal } from "@neelkanth/core";
import type { BookSignal } from "./day.js";
import {
  compareDecisions,
  paperDecisionOf,
  type PaperDecision,
} from "./paper-compare.js";

/**
 * The paper strategy against the PC run, candle by candle (PLAN.md 14.48.7):
 * where the two part, the comparison names the step — the plan, the odds, or
 * the rule — so a difference in the bars is never read as a defect, nor a
 * defect as a difference in the bars.
 */

/** 2026-12-15 10:00 IST. */
const TS = Date.UTC(2026, 11, 15, 4, 30);

/** The fields the comparison reads; the rest of a PC record does not matter here. */
function pc(over: {
  candle?: string;
  side?: "CE" | "PE";
  entry?: number;
  stop?: number;
  t2?: number;
  targetFirst?: number;
  all?: boolean;
  early?: boolean;
}): BookSignal {
  return {
    candle: over.candle ?? "10:00",
    side: over.side ?? "PE",
    entry: over.entry ?? 25_800,
    stop: over.stop ?? 25_830,
    t2: over.t2 ?? 25_740,
    odds: { targetFirst: over.targetFirst ?? 3_400, replays: 10_000, verdict: "FAVOURABLE" },
    check: { early: over.early ?? true, all: over.all ?? true },
  } as unknown as BookSignal;
}

function paper(over: {
  side?: "HOLD" | "SELL";
  reason?: string;
  detail?: Record<string, unknown>;
  ts?: number;
}): Signal {
  return {
    signalId: "sig_1",
    strategyId: "str_book_pe",
    symbol: "NSE:NIFTY50-INDEX",
    side: over.side ?? "SELL",
    confidence: 0.34,
    reason: over.reason ?? "the book's rule buys",
    ...(over.detail === undefined ? {} : { detail: over.detail }),
    contextSnapshot: { price: 1, indicators: {}, session: "open", sentiment: 0 },
    ts: over.ts ?? TS,
  };
}

const planned = (over: {
  entry?: number;
  stop?: number;
  t2?: number;
  targetFirst?: number;
  bookBuys?: boolean;
  candle?: string;
} = {}) => ({
  candle: over.candle ?? "10:00",
  levels: {
    entry: over.entry ?? 25_800,
    stop: over.stop ?? 25_830,
    t1: 25_770,
    t2: over.t2 ?? 25_740,
    t3: 25_710,
  },
  odds: { targetFirst: over.targetFirst ?? 3_400, replays: 10_000, verdict: "FAVOURABLE" },
  bookBuys: over.bookBuys ?? true,
});

const one = (p: BookSignal[], d: PaperDecision[]) => compareDecisions(p, d).rows[0];

describe("paperDecisionOf", () => {
  it("reads the plan, the odds and the book's answer off the signal's detail", () => {
    expect(paperDecisionOf(paper({ detail: planned() }), "PE")).toEqual({
      candle: "10:00",
      side: "PE",
      undecided: null,
      plan: { entry: 25_800, stop: 25_830, t2: 25_740, share: 0.34, bookBuys: true },
      reason: "the book's rule buys",
    });
  });

  it("reads an undecided candle, timed by the signal's bar", () => {
    const d = paperDecisionOf(
      paper({
        side: "HOLD",
        reason: "undecided: the research service answered 429",
      }),
      "PE",
    );
    expect(d).toMatchObject({
      candle: "10:00",
      undecided: "the research service answered 429",
      plan: null,
    });
  });
});

describe("compareDecisions", () => {
  it("finds the same plan, odds and answer the same", () => {
    expect(one([pc({})], [paperDecisionOf(paper({ detail: planned() }), "PE")])?.verdict).toBe("SAME");
  });

  it("calls the same plan and odds answered otherwise a defect", () => {
    const row = one(
      [pc({ all: false })],
      [paperDecisionOf(paper({ detail: planned({ bookBuys: true }) }), "PE")],
    );
    expect(row?.verdict).toBe("DECISION_DIFFERS");
  });

  it("puts another plan down to the bars, whatever was decided", () => {
    const row = one(
      [pc({ all: false })],
      [paperDecisionOf(paper({ detail: planned({ stop: 25_831.5 }) }), "PE")],
    );
    expect(row?.verdict).toBe("PLAN_DIFFERS");
  });

  it("separates other odds on the same plan", () => {
    const row = one(
      [pc({})],
      [paperDecisionOf(paper({ detail: planned({ targetFirst: 3_100 }) }), "PE")],
    );
    expect(row?.verdict).toBe("ODDS_DIFFER");
  });

  it("counts an undecided candle as undecided, never as a decision", () => {
    const row = one(
      [pc({})],
      [paperDecisionOf(paper({ side: "HOLD", reason: "undecided: no odds source" }), "PE")],
    );
    expect(row?.verdict).toBe("UNDECIDED");
  });

  it("finds the last candles the same: the paper strategy asks nothing, the PC rule says no", () => {
    const late = paper({
      side: "HOLD",
      reason: "the 14:30 candle is not before 14:30",
      detail: { side: "PE", candle: "14:30" },
    });
    const row = one(
      [pc({ candle: "14:30", early: false, all: false })],
      [paperDecisionOf(late, "PE")],
    );
    expect(row?.verdict).toBe("SAME");
  });

  it("calls a day the paper strategy could not read, before the last candle, another plan", () => {
    const blind = paper({
      side: "HOLD",
      reason: "today's bars are not the 5-minute grid from 09:15: the 09:40 bar is missing",
      detail: { side: "PE" },
    });
    expect(one([pc({})], [paperDecisionOf(blind, "PE")])?.verdict).toBe("PLAN_DIFFERS");
  });

  it("names a candle only one of them has", () => {
    const { rows, counts } = compareDecisions(
      [pc({ candle: "10:00" })],
      [paperDecisionOf(paper({ detail: planned({ candle: "10:05" }), ts: TS + 300_000 }), "PE")],
    );
    expect(rows.map((r) => [r.candle, r.verdict])).toEqual([
      ["10:00", "PC_ONLY"],
      ["10:05", "PAPER_ONLY"],
    ]);
    expect(counts).toMatchObject({ PC_ONLY: 1, PAPER_ONLY: 1, SAME: 0 });
  });

  it("keeps the sides apart", () => {
    const { rows } = compareDecisions(
      [pc({ side: "CE", all: false }), pc({ side: "PE" })],
      [
        paperDecisionOf(paper({ detail: planned() }), "PE"),
        paperDecisionOf(paper({ detail: planned({ bookBuys: true }) }), "CE"),
      ],
    );
    // The CE disagreement stays the CE's; the PE agreement the PE's.
    expect(rows.map((r) => [r.side, r.verdict])).toEqual([
      ["CE", "DECISION_DIFFERS"],
      ["PE", "SAME"],
    ]);
  });
});
