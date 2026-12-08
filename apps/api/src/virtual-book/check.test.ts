import { describe, expect, it } from "vitest";
import { istDayStart } from "@neelkanth/core";
import type { BookTrade } from "./day.js";
import {
  bookTradesFor,
  CHECK_GRID,
  toPhase13Trades,
  walkForwardBook,
} from "./check.js";
import { DEFAULT_BOOK_SETTINGS } from "./settings.js";

/** A closed money trade on the premium: bought at `entry`, sold at `exit`, one lot of 65. */
function trade(
  date: string,
  entry: number,
  exit: number,
  over: Partial<BookTrade> = {},
): BookTrade {
  return {
    book: "MONEY",
    basis: "PREMIUM",
    date,
    candle: "10:00",
    side: "PE",
    filtersPass: true,
    contract: "SYN:NIFTY:2026-12-08:25750PE",
    lots: 1,
    qty: 65,
    entry,
    stop: entry - 10,
    t1: entry + 10,
    t2: entry + 20,
    t3: entry + 30,
    grade: {
      kind: exit > entry ? "T2" : "STOP",
      exitTs: istDayStart(date) + 11 * 3_600_000,
      exitPrice: exit,
      gap: false,
      both: false,
      t1: exit > entry,
      t3: false,
    },
    grossR: (exit - entry) / 10,
    charges: 50,
    pnl: (exit - entry) * 65 - 50,
    balanceAfter: null,
    ...over,
  };
}

/** Weekdays from 2025-12-31 to 2026-06-01: January to May complete, so two folds (test April, May). */
const SESSIONS: string[] = [];
for (
  let d = new Date("2025-12-31T00:00:00Z");
  d <= new Date("2026-06-01T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1)
)
  if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6)
    SESSIONS.push(d.toISOString().slice(0, 10));
const inTest = (date: string) => date >= "2026-04-01";

describe("CHECK_GRID", () => {
  it("six variants, the approved settings first, both sides traded", () => {
    expect(CHECK_GRID).toHaveLength(6);
    expect(CHECK_GRID[0]).toEqual({
      ...DEFAULT_BOOK_SETTINGS,
      tradeSides: ["CE", "PE"],
    });
    expect(CHECK_GRID.map((s) => [s.minTargetOdds, s.maxStopAtr])).toEqual([
      [0.3, 1.5],
      [0.3, 1.25],
      [0.25, 1.5],
      [0.25, 1.25],
      [0.35, 1.5],
      [0.35, 1.25],
    ]);
  });
});

describe("toPhase13Trades", () => {
  it("nets gross, charges and slippage as Phase 13 counts them; stressed scales both", () => {
    const [normal] = toPhase13Trades([trade("2026-12-07", 60, 90)], {
      slippagePoints: 0.5,
      chargesFactor: 1,
    });
    expect(normal).toMatchObject({
      status: "CLOSED",
      grossPnl: 1950,
      charges: 50,
      slippage: 65,
      netPnl: 1835,
      quantity: 65,
    });
    const [stressed] = toPhase13Trades([trade("2026-12-07", 60, 90)], {
      slippagePoints: 1,
      chargesFactor: 1.5,
    });
    expect(stressed).toMatchObject({
      charges: 75,
      slippage: 130,
      netPnl: 1745,
    });
  });
  it("keeps only money trades that have exited", () => {
    const open = trade("2026-12-07", 60, 90, {
      grade: {
        kind: "OPEN",
        exitTs: null,
        exitPrice: null,
        gap: false,
        both: false,
        t1: false,
        t3: false,
      },
    });
    expect(
      toPhase13Trades([trade("2026-12-07", 60, 90, { book: "SHADOW" }), open], {
        slippagePoints: 0.5,
        chargesFactor: 1,
      }),
    ).toEqual([]);
  });
});

describe("walkForwardBook", () => {
  // Variant 1 wins in training and loses a little in test; variant 2 loses in
  // training and wins big in test; variant 0 (the baseline) loses throughout.
  const tradesFor = (variant: number, date: string): BookTrade[] => {
    if (variant === 0) return [trade(date, 60, 55)];
    if (variant === 1)
      return [inTest(date) ? trade(date, 60, 59) : trade(date, 60, 75)];
    if (variant === 2)
      return [inTest(date) ? trade(date, 60, 120) : trade(date, 60, 50)];
    return [];
  };
  const run = () =>
    walkForwardBook({
      sessions: SESSIONS,
      tradesFor,
      capital: 40_000,
      slippagePoints: 0.5,
    });

  it("chooses on the training months alone, never on the test month", () => {
    const result = run();
    // Fold 1 trains on Jan–Mar, where variant 2 loses: variant 1, though variant 2
    // wins its test month (April). Fold 2 trains on Feb–Apr, April in it now:
    // variant 2 earns more there (799 against 502 a trade) and is chosen fairly.
    expect(result.folds.map((f) => [f.test.fromDate, f.chosen])).toEqual([
      ["2026-04-01", 1],
      ["2026-05-01", 2],
    ]);
  });

  it("the baseline is the approved settings on the same test months", () => {
    const result = run();
    const testDays = SESSIONS.filter(inTest).filter(
      (d) => d <= "2026-05-31",
    ).length;
    expect(result.outOfSample.baseline.trades).toBe(testDays);
    expect(result.outOfSample.normal.trades).toBe(testDays);
    expect(result.outOfSample.baseline.expectancy).toBeLessThan(0);
  });

  it("a fold with no variant at 30 training trades contributes no test trades", () => {
    const result = walkForwardBook({
      sessions: SESSIONS,
      tradesFor: (_v, d) => (inTest(d) ? [trade(d, 60, 90)] : []),
      capital: 40_000,
      slippagePoints: 0.5,
    });
    expect(result.folds.every((f) => f.chosen === null)).toBe(true);
    expect(result.outOfSample.normal.trades).toBe(0);
    expect(result.verdict.failed).toContain("trades");
  });

  it("is deterministic: the same input, the same fingerprint; another input, another", () => {
    expect(run().fingerprint).toBe(run().fingerprint);
    const other = walkForwardBook({
      sessions: SESSIONS,
      tradesFor,
      capital: 40_000,
      slippagePoints: 1,
    });
    expect(other.fingerprint).not.toBe(run().fingerprint);
  });

  it("reports each side apart", () => {
    const both = (variant: number, date: string) =>
      tradesFor(variant, date).concat(
        tradesFor(variant, date).map((t) => ({ ...t, side: "CE" as const })),
      );
    const result = walkForwardBook({
      sessions: SESSIONS,
      tradesFor: both,
      capital: 40_000,
      slippagePoints: 0.5,
    });
    expect(result.bySide.CE.trades).toBe(result.bySide.PE.trades);
    expect(result.bySide.CE.trades + result.bySide.PE.trades).toBe(
      result.outOfSample.normal.trades,
    );
  });
});

describe("bookTradesFor", () => {
  it("a session with no day before it in the data is skipped and named, not a crash", () => {
    const first = {
      date: "2025-09-30",
      walk: { rows: [] },
      day: [],
      earlier: [],
    };
    const result = bookTradesFor([first], CHECK_GRID[0]!, 0.13);
    expect(result.skipped).toEqual(["2025-09-30"]);
    expect(result.trades.size).toBe(0);
  });
});
