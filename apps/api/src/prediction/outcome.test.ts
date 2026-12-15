import { describe, expect, it } from "vitest";
import type { Candle } from "@neelkanth/core";
import { moveAfter, sidewaysBand, tradedBars } from "./outcome.js";
import { marketCandles } from "./test-support.js";

const day = (): Candle[] =>
  marketCandles({ seed: 1, fromDate: "2026-01-05", toDate: "2026-01-05" });

/** The same day with one close moved, `points` from bar 10's. */
const closing = (at: number, points: number): Candle[] => {
  const bars = day();
  const from = bars[10]?.close ?? 0;
  return bars.map((b, i) => (i === at ? { ...b, close: from + points } : b));
};

describe("the outcome of a prediction (17.19 D1)", () => {
  it("is SIDEWAYS up to a quarter of the ATR, and a side beyond it", () => {
    // ATR 40: the band is 10 points one candle ahead.
    expect(sidewaysBand(40, 1)).toBe(10);
    for (const [points, outcome] of [
      [10, "SIDEWAYS"],
      [-10, "SIDEWAYS"],
      [10.5, "UP"],
      [-10.5, "DOWN"],
    ] as const) {
      const move = moveAfter(closing(11, points), 10, 1, 40, 75);
      expect(move?.outcome).toBe(outcome);
      expect(move?.points).toBeCloseTo(points, 6);
    }
  });

  it("widens the band with the root of the horizon", () => {
    expect(sidewaysBand(40, 3)).toBeCloseTo(17.32, 2);
    expect(moveAfter(closing(13, 17), 10, 3, 40, 75)?.outcome).toBe("SIDEWAYS");
    expect(moveAfter(closing(13, 18), 10, 3, 40, 75)?.outcome).toBe("UP");
  });

  it("never crosses the night", () => {
    const bars = day();
    expect(moveAfter(bars, 69, 5, 40, 75)).not.toBeNull();
    expect(moveAfter(bars, 70, 5, 40, 75)).toBeNull();
    expect(moveAfter(bars, 74, 1, 40, 75)).toBeNull();
  });

  it("does not rest on the frozen bars a session ends in (17.10)", () => {
    const whole = { date: "2026-01-05", bars: day() };
    expect(tradedBars(whole, 75)).toBe(75);
    // 15:15 and 15:20 flat, then 15:25 jumps in one print.
    const stuck = whole.bars[71]?.close ?? 0;
    const bars = whole.bars.map((b, i) =>
      i === 72 || i === 73
        ? { ...b, open: stuck, high: stuck, low: stuck, close: stuck }
        : b,
    );
    const traded = tradedBars({ ...whole, bars }, 75);
    expect(traded).toBe(72);
    expect(moveAfter(bars, 70, 1, 40, traded)).not.toBeNull();
    expect(moveAfter(bars, 71, 1, 40, traded)).toBeNull();
    expect(moveAfter(bars, 73, 1, 40, traded)).toBeNull();
    expect(moveAfter(bars, 69, 5, 40, traded)).toBeNull();
  });
});
