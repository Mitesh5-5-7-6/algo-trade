import { describe, expect, it } from "vitest";
import type { BookTrade } from "./day.js";
import type { Graded } from "./grade.js";
import { bookTable } from "./report.js";

const graded = (kind: Graded["kind"], t1: boolean, t3: boolean): Graded => ({
  kind,
  exitTs: kind === "OPEN" ? null : 1,
  exitPrice: kind === "OPEN" ? null : 1,
  gap: false,
  both: false,
  t1,
  t3,
});

function trade(over: Partial<BookTrade>): BookTrade {
  return {
    book: "SHADOW",
    basis: "PREMIUM",
    date: "2026-12-09",
    candle: "10:00",
    side: "PE",
    filtersPass: true,
    contract: "NSE:X",
    lots: 1,
    qty: 65,
    entry: 60,
    stop: 50,
    t1: 70,
    t2: 80,
    t3: 90,
    grade: graded("T2", true, false),
    grossR: 2,
    charges: 58,
    pnl: 1242,
    balanceAfter: null,
    ...over,
  };
}

describe("bookTable", () => {
  const trades = [
    trade({ book: "MONEY", grade: graded("T2", true, true), grossR: 2, pnl: 1242 }),
    trade({ grade: graded("T2", true, true), grossR: 2, pnl: 1242 }),
    trade({ filtersPass: false, grade: graded("STOP", false, false), grossR: -1, pnl: -708 }),
    trade({ side: "CE", grade: graded("STOP", true, false), grossR: -1, pnl: -708 }),
    trade({ side: "CE", grade: graded("OPEN", true, false), grossR: null, pnl: null }),
  ];
  const rows = bookTable(trades);
  const find = (book: string, side: string, filters: string) =>
    rows.find((r) => r.book === book && r.side === side && r.filters === filters);

  it("the money book by side", () => {
    expect(find("MONEY", "PE", "ALL")).toEqual({
      book: "MONEY",
      side: "PE",
      filters: "ALL",
      trades: 1,
      t1: 1,
      t2: 1,
      t3: 1,
      stop: 0,
      close: 0,
      open: 0,
      avgR: 2,
      pnl: 1242,
    });
    expect(find("MONEY", "CE", "ALL")?.trades).toBe(0);
  });

  it("the shadow by side, all and split by the chart filters", () => {
    expect(find("SHADOW", "PE", "ALL")).toMatchObject({ trades: 2, t2: 1, stop: 1, avgR: 0.5, pnl: 534 });
    expect(find("SHADOW", "PE", "PASS")).toMatchObject({ trades: 1, t2: 1, t3: 1 });
    expect(find("SHADOW", "PE", "FAIL")).toMatchObject({ trades: 1, stop: 1 });
  });

  it("an open trade counts, but not in the averages", () => {
    expect(find("SHADOW", "CE", "ALL")).toMatchObject({
      trades: 2,
      t1: 2,
      stop: 1,
      open: 1,
      avgR: -1,
      pnl: -708,
    });
  });

  it("no trades: an empty row, no averages", () => {
    expect(find("SHADOW", "CE", "FAIL")).toMatchObject({ trades: 0, avgR: null });
    expect(bookTable([])).toHaveLength(8);
  });
});
