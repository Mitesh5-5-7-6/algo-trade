import { describe, expect, it } from "vitest";
import { computeCharges } from "@neelkanth/broker";
import {
  BOOK_OPTION_CHARGES,
  lotsFor,
  netPnl,
  roundTripCharges,
} from "./money.js";

describe("roundTripCharges", () => {
  it("a buy at the entry and a sell at the exit, at option rates", () => {
    const charges = roundTripCharges(100, 120, 65);
    expect(charges).toBeCloseTo(
      computeCharges(100, 65, "BUY", BOOK_OPTION_CHARGES) +
        computeCharges(120, 65, "SELL", BOOK_OPTION_CHARGES),
      9,
    );
    // ₹20 a side, STT on the sell, exchange, GST, stamp: about ₹59 a lot.
    expect(charges).toBeGreaterThan(55);
    expect(charges).toBeLessThan(62);
  });
});

describe("lotsFor (at most ₹800 lost at the stop, charges included)", () => {
  const base = { lotSize: 65, riskBudget: 800, cash: 40_000 };

  it("one lot when a second would pass the budget", () => {
    expect(lotsFor({ ...base, entry: 100, stop: 90 })).toEqual({ lots: 1, reason: null });
  });

  it("none when even one lot would lose more than the budget", () => {
    // 12 × 65 = 780, and the charges carry it past 800.
    expect(lotsFor({ ...base, entry: 100, stop: 88 })).toEqual({
      lots: 0,
      reason: "RISK_OVER_BUDGET",
    });
  });

  it("as many lots as the budget holds when the risk is small", () => {
    // 3 × 195 = 585 plus charges fits; 4 × 195 = 780 plus charges does not.
    expect(lotsFor({ ...base, entry: 20, stop: 17 })).toEqual({ lots: 3, reason: null });
  });

  it("none when the cash does not cover one lot", () => {
    expect(lotsFor({ ...base, entry: 100, stop: 90, cash: 5_000 })).toEqual({
      lots: 0,
      reason: "NO_CASH",
    });
  });

  it("the cash caps the lots the risk would allow", () => {
    // Risk allows 3 lots of ₹20; cash of ₹3,000 pays for two (2,600 + charges).
    expect(lotsFor({ ...base, entry: 20, stop: 17, cash: 3_000 })).toEqual({
      lots: 2,
      reason: null,
    });
  });
});

describe("netPnl", () => {
  it("the premium's move times the quantity, less the charges", () => {
    expect(netPnl(100, 120, 65)).toBeCloseTo(20 * 65 - roundTripCharges(100, 120, 65), 9);
    expect(netPnl(100, 90, 65)).toBeLessThan(-650);
  });
});
