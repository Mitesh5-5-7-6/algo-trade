import { describe, expect, it } from "vitest";
import {
  candlePatternAt,
  dailyLevels,
  doublePatternAt,
  lineValueAt,
  noiseBounds,
  noiseSigma,
  roundLevelsNear,
  roundStepFor,
  sessionLevels,
  swingPoints,
  trendlinesAsOf,
  type LevelBar,
} from "./chart-levels.js";

const T0 = Date.UTC(2026, 11, 1, 3, 45); // 09:15 IST
const bar = (
  i: number,
  o: number,
  h: number,
  l: number,
  c: number,
): LevelBar => ({
  ts: T0 + i * 300_000,
  open: o,
  high: h,
  low: l,
  close: c,
});
/** Bars from a list of closes, each bar ±1 around its own open and close. */
const fromCloses = (closes: number[]): LevelBar[] =>
  closes.map((c, i) => {
    const o = i === 0 ? c : (closes[i - 1] ?? c);
    return bar(i, o, Math.max(o, c) + 1, Math.min(o, c) - 1, c);
  });

describe("chart levels (PLAN.md 14.35)", () => {
  it("computes floor pivots, the CPR and Camarilla from the previous session", () => {
    const d = dailyLevels({ high: 26_100, low: 25_900, close: 26_050 });
    expect(d.pivot).toBeCloseTo(26_016.667, 2);
    expect(d.r1).toBeCloseTo(26_133.333, 2);
    expect(d.s1).toBeCloseTo(25_933.333, 2);
    expect(d.r2).toBeCloseTo(26_216.667, 2);
    expect(d.s2).toBeCloseTo(25_816.667, 2);
    // BC = (H+L)/2 = 26,000; TC = 2P − BC = 26,033.33
    expect(d.bc).toBeCloseTo(26_000, 6);
    expect(d.tc).toBeCloseTo(26_033.333, 2);
    expect(d.cprWidthPct).toBeCloseTo((33.333 / 26_016.667) * 100, 3);
    // Camarilla: C ± 1.1 × 200 / 4 = ±55, ± 1.1 × 200 / 2 = ±110
    expect(d.camH3).toBeCloseTo(26_105, 6);
    expect(d.camL3).toBeCloseTo(25_995, 6);
    expect(d.camH4).toBeCloseTo(26_160, 6);
    expect(d.camL4).toBeCloseTo(25_940, 6);
  });

  it("keeps TC above BC when the close is below the middle", () => {
    const d = dailyLevels({ high: 26_100, low: 25_900, close: 25_920 });
    expect(d.tc).toBeGreaterThanOrEqual(d.bc);
  });

  it("knows the opening range only after its last bar, the initial balance after an hour", () => {
    const bars = Array.from({ length: 13 }, (_, i) =>
      bar(i, 100, 100 + i, 90 - i, 100),
    );
    expect(sessionLevels(bars.slice(0, 2))?.orHigh).toBeNull();
    expect(sessionLevels(bars.slice(0, 3))).toMatchObject({
      open: 100,
      orHigh: 102,
      orLow: 88,
    });
    expect(sessionLevels(bars.slice(0, 11))?.ibHigh).toBeNull();
    expect(sessionLevels(bars.slice(0, 12))).toMatchObject({
      ibHigh: 111,
      ibLow: 79,
    });
  });

  it("lists round numbers around the price at the index's step", () => {
    expect(roundLevelsNear(25_937, 100, 2)).toEqual([
      25_800, 25_900, 26_000, 26_100,
    ]);
    expect(roundStepFor(25_937)).toBe(100);
    expect(roundStepFor(64_000)).toBe(500);
  });

  it("finds swing points and says when each became known", () => {
    const bars = fromCloses([
      100, 102, 105, 103, 101, 99, 101, 104, 106, 103, 100,
    ]);
    const swings = swingPoints(bars, 2);
    const high = swings.find((s) => s.kind === "HIGH");
    expect(high).toMatchObject({ index: 2, confirmedAt: 4 });
    const low = swings.find((s) => s.kind === "LOW");
    expect(low).toMatchObject({ index: 5, confirmedAt: 7 });
  });

  it("draws a rising support and a falling resistance only from known swings", () => {
    const bars = fromCloses([
      100, 96, 98, 101, 99, 97, 98, 100, 102, 100, 99, 100, 101,
    ]);
    const swings = swingPoints(bars, 2);
    const lows = swings.filter((s) => s.kind === "LOW");
    expect(lows.length).toBeGreaterThanOrEqual(2);
    const last = lows.at(-1);
    if (last === undefined) throw new Error("no low");
    // Before the second low is confirmed, no support line exists yet.
    expect(
      trendlinesAsOf(swings, last.confirmedAt - 1).some(
        (l) => l.kind === "SUPPORT",
      ),
    ).toBe(false);
    const support = trendlinesAsOf(swings, last.confirmedAt).find(
      (l) => l.kind === "SUPPORT",
    );
    expect(support?.slope).toBeGreaterThan(0);
    if (support === undefined) throw new Error("no line");
    expect(lineValueAt(support, support.to.index)).toBeCloseTo(
      support.to.price,
      9,
    );
    expect(lineValueAt(support, support.to.index + 2)).toBeCloseTo(
      support.to.price + 2 * support.slope,
      9,
    );
  });

  it("measures the noise area from the same time of day in earlier sessions", () => {
    const day = (moveAtBar2: number): LevelBar[] => [
      bar(0, 100, 100, 100, 100),
      bar(1, 100, 100, 100, 100),
      bar(2, 100, 100, 100, 100 * (1 + moveAtBar2)),
    ];
    const history = Array.from({ length: 14 }, (_, i) =>
      day(i % 2 === 0 ? 0.01 : -0.02),
    );
    const at0925 = 9 * 60 + 25; // bar 2
    expect(noiseSigma(history, at0925)).toBeCloseTo(0.015, 9);
    expect(noiseSigma(history.slice(1), at0925)).toBeNull();
    // A session missing its 09:20 bar still lines up by the clock, not by position.
    const gappy = history.map((d) =>
      [d[0], d[2]].filter((b): b is LevelBar => b !== undefined),
    );
    expect(noiseSigma(gappy, at0925)).toBeCloseTo(0.015, 9);
    // A gap up: the upper bound starts from the open, the lower from yesterday's close.
    expect(noiseBounds(102, 100, 0.01)).toEqual({ upper: 103.02, lower: 99 });
  });

  it("names engulfing bars, pin bars and inside bars", () => {
    const engulf = [
      bar(0, 101, 101.5, 99.5, 100),
      bar(1, 99.8, 102.2, 99.6, 102),
    ];
    expect(candlePatternAt(engulf, 1)).toEqual({
      kind: "BULLISH_ENGULFING",
      direction: 1,
    });
    const bearish = [
      bar(0, 100, 101.5, 99.5, 101),
      bar(1, 101.2, 101.4, 98.8, 99),
    ];
    expect(candlePatternAt(bearish, 1)).toEqual({
      kind: "BEARISH_ENGULFING",
      direction: -1,
    });
    const hammer = [bar(0, 100, 101, 99, 100), bar(1, 100, 100.4, 97, 100.2)];
    expect(candlePatternAt(hammer, 1)).toEqual({
      kind: "HAMMER",
      direction: 1,
    });
    const star = [bar(0, 100, 101, 99, 100), bar(1, 100, 103, 99.6, 99.8)];
    expect(candlePatternAt(star, 1)).toEqual({
      kind: "SHOOTING_STAR",
      direction: -1,
    });
    const inside = [bar(0, 100, 104, 96, 101), bar(1, 100.5, 102.5, 98, 100.8)];
    expect(candlePatternAt(inside, 1)).toEqual({
      kind: "INSIDE_BAR",
      direction: 0,
    });
  });

  it("confirms a double top on the first close below its neckline", () => {
    const highs = [100, 103, 106, 104, 101, 103, 106.05, 104, 102, 100.5, 99];
    const bars = highs.map((h, i) => bar(i, h - 1, h, h - 2, h - 1));
    const swings = swingPoints(bars, 2);
    const at = bars.findIndex(
      (_, i) => doublePatternAt(bars, swings, i) !== null,
    );
    const pattern = doublePatternAt(bars, swings, at);
    expect(pattern?.kind).toBe("DOUBLE_TOP");
    expect(pattern?.direction).toBe(-1);
    expect(pattern?.neckline).toBe(99); // the swing low between the peaks
    // Never before the second peak was itself confirmed.
    expect(at).toBeGreaterThanOrEqual(pattern?.second.confirmedAt ?? 0);
  });
});
