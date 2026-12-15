import { describe, expect, it } from "vitest";
import type { ClosedTradeResult, Position } from "@neelkanth/core";
import {
  bookMembers,
  bookStateOf,
  booksRealized,
  outsideBooks,
} from "./risk-books.js";

/**
 * The line a risk book draws (PLAN.md 14.48 D2): the book's state comes from
 * its own strategies alone, and everything the global guards read leaves them
 * out — so the 16 are guarded exactly as before the book existed.
 */

const DAY = Date.UTC(2026, 11, 15, 3, 45); // 09:15 IST

function position(strategyId: string, qty: number, avg: number): Position {
  return {
    positionId: `pos_${strategyId}_${qty}`,
    symbol: "NSE:NIFTY26DEC26000PE",
    strategyId,
    side: "LONG",
    qty,
    avgEntryPrice: avg,
    status: "OPEN",
    realizedPnl: 0,
    unrealizedPnl: 0,
    openedAt: DAY + 60_000,
    mode: "paper",
  };
}

function closed(
  strategyId: string,
  netPnl: number,
  exitTime = DAY + 3_600_000,
): ClosedTradeResult {
  return { strategyId, exitTime, netPnl };
}

const members = bookMembers([
  { strategyId: "str_pe", riskBook: "VIRTUAL_BOOK" },
  { strategyId: "str_ce", riskBook: "VIRTUAL_BOOK" },
  { strategyId: "str_ema" },
  { strategyId: "str_other_book", riskBook: "OTHER" },
]);

describe("bookMembers", () => {
  it("maps each strategy in a book to its book, and leaves the rest out", () => {
    expect([...members.entries()]).toEqual([
      ["str_pe", "VIRTUAL_BOOK"],
      ["str_ce", "VIRTUAL_BOOK"],
      ["str_other_book", "OTHER"],
    ]);
  });
});

describe("outsideBooks", () => {
  it("keeps only what is no book's", () => {
    const items = [
      position("str_pe", 75, 120),
      position("str_ema", 10, 2_400),
      position("str_other_book", 75, 90),
    ];
    expect(outsideBooks(items, members).map((p) => p.strategyId)).toEqual([
      "str_ema",
    ]);
  });

  it("is every item, unchanged, when no strategy is in a book", () => {
    const items = [closed("str_ema", -500), closed("str_orb", 300)];
    const out = outsideBooks(items, new Map());
    expect(out).toEqual(items);
    expect(out).not.toBe(items);
  });
});

describe("booksRealized", () => {
  it("sums the books' net P&L since the given time, and nothing else's", () => {
    const trades = [
      closed("str_pe", -1_040),
      closed("str_ce", 1_900),
      closed("str_other_book", -200),
      closed("str_ema", -5_000),
      // Yesterday's: before `since`.
      closed("str_pe", -900, DAY - 86_400_000),
    ];
    expect(booksRealized(trades, members, DAY)).toBe(-1_040 + 1_900 - 200);
  });

  it("is zero with no book trades", () => {
    expect(booksRealized([closed("str_ema", -5_000)], members, DAY)).toBe(0);
  });
});

describe("bookStateOf", () => {
  const state = bookStateOf({
    book: "VIRTUAL_BOOK",
    strategyId: "str_pe",
    members,
    openPositions: [
      position("str_pe", 75, 120),
      position("str_ce", 75, 100),
      position("str_ema", 10, 2_400),
      position("str_other_book", 75, 90),
    ],
    closedToday: [
      closed("str_pe", -1_040),
      closed("str_ce", 1_900),
      closed("str_ce", -60),
      closed("str_ema", -5_000),
      closed("str_other_book", -200),
    ],
  });

  it("counts the signal's own strategy's open positions only", () => {
    expect(state.strategyOpenPositions).toBe(1);
  });

  it("values the book's open positions at their entry cost, no other book's", () => {
    expect(state.investedValue).toBe(75 * 120 + 75 * 100);
  });

  it("sums the book's realized P&L today and counts its losing trades", () => {
    expect(state.realizedToday).toBe(-1_040 + 1_900 - 60);
    expect(state.losingTradesToday).toBe(2);
  });

  it("is empty for a book with nothing open and nothing closed", () => {
    expect(
      bookStateOf({
        book: "VIRTUAL_BOOK",
        strategyId: "str_pe",
        members,
        openPositions: [position("str_ema", 10, 2_400)],
        closedToday: [closed("str_ema", -5_000)],
      }),
    ).toEqual({
      strategyOpenPositions: 0,
      investedValue: 0,
      realizedToday: 0,
      losingTradesToday: 0,
    });
  });
});
