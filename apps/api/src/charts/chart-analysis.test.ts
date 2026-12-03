import { describe, expect, it } from "vitest";
import type { LevelBar } from "@neelkanth/core";
import {
  chartAnalysis,
  chartSessions,
  type ChartSession,
} from "./chart-analysis.js";

const IST = 19_800_000;
/** A 5m bar `i` bars after 09:15 IST on a given UTC date. */
const at = (y: number, m: number, d: number, i: number): number =>
  Date.UTC(y, m, d, 3, 45) + i * 300_000;
const session = (d: number, base: number, n = 75): ChartSession => ({
  date: new Date(at(2026, 10, d, 0) + IST).toISOString().slice(0, 10),
  bars: Array.from({ length: n }, (_, i): LevelBar => {
    const o = base + Math.sin(i / 3) * 20;
    const c = base + Math.sin((i + 1) / 3) * 20;
    return {
      ts: at(2026, 10, d, i),
      open: o,
      high: Math.max(o, c) + 5,
      low: Math.min(o, c) - 5,
      close: c,
    };
  }),
});

describe("the live chart's analysis (PLAN.md 14.36)", () => {
  it("groups bars into IST regular sessions and drops bars outside 09:15–15:25", () => {
    const bars: LevelBar[] = [
      { ts: at(2026, 10, 30, -1), open: 1, high: 1, low: 1, close: 1 }, // 09:10
      { ts: at(2026, 10, 30, 0), open: 2, high: 2, low: 2, close: 2 },
      { ts: at(2026, 10, 30, 75), open: 3, high: 3, low: 3, close: 3 }, // 15:30
      { ts: at(2026, 11, 1, 0), open: 4, high: 4, low: 4, close: 4 },
    ];
    const s = chartSessions(bars);
    expect(s.map((x) => [x.date, x.bars.length])).toEqual([
      ["2026-11-30", 1],
      ["2026-12-01", 1],
    ]);
  });

  it("draws previous-day levels, pivots, the CPR and today's opening range on an index", () => {
    const sessions = [session(27, 25_900), session(30, 26_000)];
    const a = chartAnalysis("NSE:NIFTY50-INDEX", sessions, true);
    expect(a.date).toBe("2026-11-30");
    expect(a.bars).toHaveLength(75);
    const labels = a.levels.map((l) => l.label);
    for (const l of [
      "PDH",
      "PDL",
      "PDC",
      "P",
      "R1",
      "S1",
      "Open",
      "IB high",
      "Swing high",
    ])
      expect(labels).toContain(l);
    expect(a.zones.map((z) => z.family)).toEqual(["CPR", "OPENING_RANGE_15"]);
    const cpr = a.zones[0];
    expect(cpr?.top).toBeGreaterThanOrEqual(cpr?.bottom ?? Infinity);
    expect(a.series.map((s) => s.label)).toEqual(["EMA 9", "EMA 20", "EMA 21"]);
    // Two sessions are not fourteen: the noise area says why it is missing.
    expect(a.notes).toContain(
      "the noise area needs 14 earlier sessions of 5m bars",
    );
  });

  it("draws the noise area once fourteen earlier sessions exist", () => {
    const sessions = Array.from({ length: 15 }, (_, k) =>
      session(1 + k, 26_000 + k),
    );
    const a = chartAnalysis("NSE:NIFTY50-INDEX", sessions, true);
    const top = a.series.find((s) => s.label === "Noise area top");
    const bottom = a.series.find((s) => s.label === "Noise area bottom");
    expect(top?.points.length).toBe(75);
    expect(
      (top?.points[10]?.value ?? 0) > (bottom?.points[10]?.value ?? Infinity),
    ).toBe(true);
  });

  it("draws only the candles of an option: its levels were never tested on premiums", () => {
    const a = chartAnalysis(
      "NSE:NIFTY26D0826000PE",
      [session(30, 250, 20)],
      false,
    );
    expect(a.bars).toHaveLength(20);
    expect(a.levels).toEqual([]);
    expect(a.markers).toEqual([]);
  });

  it("says so when nothing is stored", () => {
    expect(chartAnalysis("NSE:NIFTY50-INDEX", [], true).notes).toEqual([
      "no 5m bars are stored for this symbol yet",
    ]);
  });
});

describe("trendlines on the live chart", () => {
  it("ends a rising support at the first close below it, and says it broke", () => {
    // Swing lows at bar 2 (100) and bar 6 (103): support rising 0.75 a bar.
    // Bar 11 closes at 98, under the line's 106.75 there.
    const lows = [
      110, 105, 100, 104, 108, 106, 103, 107, 111, 113, 112, 95, 94, 93,
    ];
    const bars: LevelBar[] = lows.map((l, i) => ({
      ts: at(2026, 10, 30, i),
      open: l + 3,
      high: l + 6,
      low: l,
      close: l + 3,
    }));
    const a = chartAnalysis(
      "NSE:NIFTY50-INDEX",
      [{ date: "2026-11-30", bars }],
      true,
    );
    const support = a.lines.find((l) => l.label.startsWith("Rising support"));
    expect(support?.label).toBe("Rising support (broken)");
    expect(support?.from).toEqual({ ts: at(2026, 10, 30, 2), price: 100 });
    expect(support?.to.ts).toBe(at(2026, 10, 30, 11));
    expect(support?.to.price).toBeCloseTo(106.75, 9);
  });
});

describe("the chart says the trend, and names candles by it (PLAN.md 14.40)", () => {
  /** A day falling a little every bar, with a few bigger bars. */
  const falling = (): ChartSession => ({
    date: "2026-12-02",
    bars: Array.from({ length: 40 }, (_, i): LevelBar => {
      const o = 26_000 - i * 6;
      const c = o - 5;
      return {
        ts: at(2026, 11, 2, i),
        open: o,
        high: o + 2,
        low: c - 2,
        close: c,
      };
    }),
  });

  it("reads a falling day as a downtrend below a falling EMA 20", () => {
    const a = chartAnalysis("NSE:NIFTY50-INDEX", [falling()], true);
    expect(a.trend?.direction).toBe("DOWN");
    expect(a.trend?.label).toMatch(/^down — below a falling EMA 20/);
  });

  it("names a hammer in a downtrend for what it is, and ignores a tiny one", () => {
    const day = falling();
    const bars = [...day.bars];
    const prev = bars[30];
    const hammerTs = bars[31]?.ts;
    const tinyTs = bars[35]?.ts;
    if (prev === undefined || hammerTs === undefined || tinyTs === undefined)
      throw new Error("the falling day is too short");
    // A full-size hammer: a long lower wick, the body at the top.
    bars[31] = {
      ts: hammerTs,
      open: prev.close - 1,
      high: prev.close,
      low: prev.close - 30,
      close: prev.close - 0.5,
    };
    // A tiny one, a tenth of the usual range.
    bars[35] = {
      ts: tinyTs,
      open: 25_789.6,
      high: 25_789.7,
      low: 25_788.6,
      close: 25_789.65,
    };
    const a = chartAnalysis("NSE:NIFTY50-INDEX", [{ ...day, bars }], true);
    const hammers = a.markers.filter((m) => m.family === "HAMMER candle");
    expect(hammers.map((m) => m.ts)).toEqual([hammerTs]);
    expect(hammers[0]?.label).toBe("Hammer in a downtrend");
  });

  it("reads no trend on an option's chart", () => {
    expect(
      chartAnalysis("NSE:NIFTY26D0826000PE", [falling()], false).trend,
    ).toBeNull();
  });
});

describe("skill 1's chart patterns on the live chart (PLAN.md 14.41)", () => {
  /**
   * Yesterday a quiet wave; today a run-up, two equal peaks with a pullback
   * between, then a fall through the pullback's low — a double top.
   */
  const days = (): ChartSession[] => {
    const legs: Array<[number, number]> = [
      [30, 300],
      [12, 180],
      [12, 300],
      [20, -200],
    ];
    const closes = [26_000];
    for (const [n, to] of legs) {
      const from = closes.at(-1) ?? 26_000;
      for (let i = 1; i <= n; i += 1)
        closes.push(from + ((26_000 + to - from) * i) / n);
    }
    return [
      session(30, 26_000),
      {
        date: "2026-12-01",
        bars: closes.map((c, i): LevelBar => {
          const o = i === 0 ? c : (closes[i - 1] ?? c);
          return {
            ts: at(2026, 11, 1, i),
            open: o,
            high: Math.max(o, c) + 2,
            low: Math.min(o, c) - 2,
            close: c,
          };
        }),
      },
    ];
  };

  it("marks the double top once, at the close through its neckline, with where it stands", () => {
    const a = chartAnalysis("NSE:NIFTY50-INDEX", days(), true);
    const marks = a.markers.filter((m) => m.family === "DOUBLE_TOP");
    expect(marks).toHaveLength(1);
    expect(marks[0]?.label).toBe(
      // The day falls on to 25,800, past the measured move (~26,054).
      "Double top: closed below the neckline — target reached",
    );
    expect(marks[0]?.direction).toBe(-1);
  });

  it("draws its neckline, stop and target as lines from today's bars", () => {
    const sessions = days();
    const a = chartAnalysis("NSE:NIFTY50-INDEX", sessions, true);
    const lines = a.lines.filter((l) => l.family === "DOUBLE_TOP");
    expect(lines.map((l) => l.label)).toEqual([
      "Double top neckline",
      "Double top stop",
      "Double top target",
    ]);
    const first = sessions[1]?.bars[0]?.ts ?? 0;
    for (const l of lines) expect(l.from.ts).toBeGreaterThanOrEqual(first);
    const neckline = lines[0];
    expect(neckline?.from.price).toBeCloseTo(26_178, 6);
    // Stop just above the peaks (26,302), target the height below the neckline.
    expect(lines[1]?.from.price).toBeGreaterThan(26_302);
    expect(lines[2]?.from.price).toBeLessThan(26_178 - 100);
  });

  it("draws no patterns on an option's chart", () => {
    const a = chartAnalysis("NSE:NIFTY26D0126000PE", days(), false);
    expect(a.markers.filter((m) => m.family === "DOUBLE_TOP")).toEqual([]);
  });
});
