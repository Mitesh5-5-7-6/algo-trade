import { describe, expect, it } from "vitest";
import type { BookTrade } from "./day.js";
import { renderComparison } from "./compare.js";

function trade(over: Partial<BookTrade> = {}): BookTrade {
  return {
    book: "SHADOW",
    basis: "PREMIUM",
    date: "2026-12-10",
    candle: "10:00",
    side: "PE",
    filtersPass: false,
    contract: "NSE:NIFTY26D1525900PE",
    lots: 1,
    qty: 65,
    entry: 100,
    stop: 90,
    t1: 110,
    t2: 120,
    t3: 130,
    grade: { kind: "T2", exitTs: 1, exitPrice: 120, gap: false, both: false, t1: true, t3: false },
    grossR: 2,
    charges: 60,
    pnl: 1_240,
    balanceAfter: null,
    ...over,
  };
}
const stopped = (over: Partial<BookTrade> = {}) =>
  trade({
    grade: { kind: "STOP", exitTs: 1, exitPrice: 90, gap: false, both: false, t1: false, t3: false },
    grossR: -1,
    pnl: -710,
    ...over,
  });

describe("the timeframes side by side (17.15)", () => {
  const text = renderComparison({
    from: "2026-12-10",
    to: "2026-12-10",
    books: [
      {
        timeframe: "1m",
        openingBalance: 40_000,
        closingBalance: 39_290,
        trades: [stopped({ book: "MONEY" }), stopped(), stopped({ side: "CE" })],
      },
      {
        timeframe: "60m",
        openingBalance: 40_000,
        closingBalance: 41_240,
        trades: [
          trade({ book: "MONEY" }),
          trade(),
          trade({ grade: { kind: "T2", exitTs: 1, exitPrice: 120, gap: false, both: false, t1: true, t3: true } }),
          stopped(),
        ],
      },
    ],
  });

  it("gives each timeframe's money book and its shadow by side", () => {
    expect(text).toContain("| 1m | 1 | 0 | 1 | −₹710 | ₹39,290 |");
    expect(text).toContain("| 60m | 1 | 1 | 0 | ₹1,240 | ₹41,240 |");
    // Shadow PE on the hour: three signals, two to T2 (one on to T3), one stopped.
    expect(text).toContain("| 60m | PE | 3 | 67% | 67% | 33% | 33% | +1.00 | ₹1,770 |");
    expect(text).toContain("| 1m | CE | 1 | 0% | 0% | 0% | 100% | −1.00 | −₹710 |");
  });

  it("names the timeframe ahead on the money book and on the shadow, and says how many days stand behind it", () => {
    expect(text).toContain("Money book ahead: **60m** (₹1,240)");
    expect(text).toContain("Shadow ahead (every signal, one lot): **60m** (₹1,770)");
    expect(text).toContain("1 day");
  });

  it("leaves out a timeframe with no trades, and says so", () => {
    const quiet = renderComparison({
      from: "2026-12-10",
      to: "2026-12-10",
      books: [{ timeframe: "3m", openingBalance: 40_000, closingBalance: 40_000, trades: [] }],
    });
    expect(quiet).toContain("| 3m | 0 | 0 | 0 | ₹0 | ₹40,000 |");
    expect(quiet).toContain("Money book ahead: none yet");
  });
});
