import { describe, expect, it } from "vitest";
import {
  averageTrueRange,
  chartPatternOutcome,
  detectChartPatterns,
  failedBreakout,
  zigzagPivots,
  type ChartPatternKind,
} from "./chart-patterns.js";
import type { LevelBar } from "./chart-levels.js";

const T0 = Date.UTC(2026, 11, 1, 3, 45); // 09:15 IST

/** Bars from a list of closes: open at the previous close, 0.2 wicks. */
function fromCloses(closes: readonly number[]): LevelBar[] {
  return closes.map((c, i) => {
    const o = i === 0 ? c : (closes[i - 1] ?? c);
    return {
      ts: T0 + i * 300_000,
      open: o,
      high: Math.max(o, c) + 0.2,
      low: Math.min(o, c) - 0.2,
      close: c,
    };
  });
}

/**
 * A piecewise-straight close path: start at `from`, then each leg moves to
 * its price over its number of bars. The skill's shapes drawn by hand.
 */
function path(from: number, legs: ReadonlyArray<[bars: number, to: number]>) {
  const closes = [from];
  for (const [n, to] of legs) {
    const start = closes.at(-1) ?? from;
    for (let i = 1; i <= n; i += 1) closes.push(start + ((to - start) * i) / n);
  }
  return closes;
}

/** The same shape upside down: a top becomes a bottom. */
const mirror = (closes: readonly number[]) => closes.map((c) => 400 - c);

const kinds = (bars: readonly LevelBar[]) =>
  detectChartPatterns(bars).map((s) => s.kind);

/** Each pattern as the guide draws it; every one starts with a 30-bar run-up. */
const SHAPES: Record<string, number[]> = {
  doubleTop: path(100, [
    [30, 130],
    [12, 118],
    [12, 130],
    [20, 108],
  ]),
  headShoulders: path(100, [
    [30, 125],
    [10, 115],
    [20, 135],
    [20, 115],
    [10, 125],
    [25, 100],
  ]),
  ascendingTriangle: path(100, [
    [30, 120],
    [12, 108],
    [12, 120],
    [7, 113],
    [17, 130],
  ]),
  symmetricalTriangle: path(100, [
    [30, 125],
    [20, 105],
    [15, 120],
    [10, 110],
    [20, 130],
  ]),
  risingWedge: path(100, [
    [30, 110],
    [10, 90],
    [15, 105],
    [7, 98],
    [12, 110],
    [25, 85],
  ]),
  bullFlag: path(100, [
    [30, 106],
    [10, 126],
    [8, 123.6],
    [6, 132],
  ]),
};

describe("ATR and pivots (PLAN.md 14.41)", () => {
  it("computes ATR(14) as Wilder's average, unknown for the first 13 bars", () => {
    const atr = averageTrueRange(fromCloses(path(100, [[40, 140]])));
    expect(atr.slice(0, 13).every((a) => a === null)).toBe(true);
    // The first bar's range is 0.4 (it does not move); every later bar moves
    // 1 with 0.2 wicks, 1.4. Seeded at 0.4, the average closes the gap by
    // 1/14 a bar: 1.4 − (13/14)^i.
    expect(atr[13]).toBeCloseTo(1.4 - (13 / 14) ** 13, 9);
    expect(atr[39]).toBeCloseTo(1.4 - (13 / 14) ** 39, 9);
  });

  it("knows a pivot only after price has turned k ATR from it", () => {
    const bars = fromCloses(SHAPES["doubleTop"] ?? []);
    const pivots = zigzagPivots(bars, averageTrueRange(bars), 2);
    const top = pivots.find((p) => p.kind === "HIGH");
    expect(top?.index).toBe(30);
    // 2 ATR (2.8) below 130.2 is first reached three bars after the top.
    expect(top?.confirmedAt).toBe(33);
    for (const p of pivots) expect(p.confirmedAt).toBeGreaterThan(p.index);
  });
});

describe("each pattern of skill 1 is found on its drawn shape (PLAN.md 14.41)", () => {
  const cases: Array<[string, number[], ChartPatternKind, 1 | -1]> = [
    ["double top", SHAPES["doubleTop"] ?? [], "DOUBLE_TOP", -1],
    ["double bottom", mirror(SHAPES["doubleTop"] ?? []), "DOUBLE_BOTTOM", 1],
    ["head and shoulders", SHAPES["headShoulders"] ?? [], "HEAD_SHOULDERS", -1],
    [
      "inverse head and shoulders",
      mirror(SHAPES["headShoulders"] ?? []),
      "INV_HEAD_SHOULDERS",
      1,
    ],
    [
      "ascending triangle",
      SHAPES["ascendingTriangle"] ?? [],
      "ASC_TRIANGLE",
      1,
    ],
    [
      "descending triangle",
      mirror(SHAPES["ascendingTriangle"] ?? []),
      "DESC_TRIANGLE",
      -1,
    ],
    [
      "symmetrical triangle",
      SHAPES["symmetricalTriangle"] ?? [],
      "SYM_TRIANGLE",
      1,
    ],
    ["rising wedge", SHAPES["risingWedge"] ?? [], "RISING_WEDGE", -1],
    ["falling wedge", mirror(SHAPES["risingWedge"] ?? []), "FALLING_WEDGE", 1],
    ["bull flag", SHAPES["bullFlag"] ?? [], "BULL_FLAG", 1],
    ["bear flag", mirror(SHAPES["bullFlag"] ?? []), "BEAR_FLAG", -1],
  ];

  for (const [name, closes, kind, direction] of cases)
    it(`${name}: one signal, on a close beyond the line, stop and target from the shape`, () => {
      const bars = fromCloses(closes);
      const found = detectChartPatterns(bars).filter((s) => s.kind === kind);
      expect(found).toHaveLength(1);
      const s = found[0];
      if (s === undefined) throw new Error("none");
      expect(s.direction).toBe(direction);
      const bar = bars[s.index];
      expect(bar?.close).toBe(s.close);
      // The close is beyond the line, the bar before it was not.
      expect(direction * (s.close - s.line)).toBeGreaterThan(0);
      expect(
        direction * ((bars[s.index - 1]?.close ?? 0) - s.line),
      ).toBeLessThanOrEqual(0);
      // Stop on the other side of the close from the target.
      expect(direction * (s.close - s.stop)).toBeGreaterThan(0);
      expect(direction * (s.target - s.close)).toBeGreaterThan(0);
      expect(s.rr).toBeCloseTo(
        Math.abs(s.target - s.close) / Math.abs(s.close - s.stop),
        9,
      );
      // Built only from pivots known by the signal bar.
      for (const p of s.pivots)
        expect(p.confirmedAt).toBeLessThanOrEqual(s.index);
      expect(s.reason.length).toBeGreaterThan(0);
    });

  it("the double top's target is the peak-to-neckline height below the neckline", () => {
    const s = detectChartPatterns(fromCloses(SHAPES["doubleTop"] ?? [])).find(
      (x) => x.kind === "DOUBLE_TOP",
    );
    // Peaks 130.2 (high), neckline 117.8 (the pullback's low): height 12.4.
    expect(s?.height).toBeCloseTo(12.4, 9);
    expect(s?.target).toBeCloseTo(117.8 - 12.4, 9);
    expect(s?.family).toBe("REVERSAL");
  });

  it("a flag's target is the pole, or the share of it asked for", () => {
    const bars = fromCloses(SHAPES["bullFlag"] ?? []);
    const full = detectChartPatterns(bars).find((s) => s.kind === "BULL_FLAG");
    const short = detectChartPatterns(bars, { flagTargetRatio: 0.8 }).find(
      (s) => s.kind === "BULL_FLAG",
    );
    if (full === undefined || short === undefined) throw new Error("no flag");
    expect(full.family).toBe("CONTINUATION");
    const pole = full.height;
    expect(full.target - short.target).toBeCloseTo(0.2 * pole, 9);
  });

  it("finds nothing on a straight line", () => {
    expect(kinds(fromCloses(path(100, [[200, 160]])))).toEqual([]);
  });
});

describe("a shape is only a setup until a close beyond the line (PLAN.md 14.41)", () => {
  /** The double top up to the bar before its break. */
  const beforeBreak = (): LevelBar[] => {
    const bars = fromCloses(SHAPES["doubleTop"] ?? []);
    const s = detectChartPatterns(bars).find((x) => x.kind === "DOUBLE_TOP");
    if (s === undefined) throw new Error("no double top");
    return bars.slice(0, s.index);
  };

  it("a wick through the neckline is not a break", () => {
    const bars = beforeBreak();
    const last = bars.at(-1);
    if (last === undefined) throw new Error("empty");
    const ts = (k: number) => last.ts + k * 300_000;
    // The low pokes 3 points under the neckline; the close stays above.
    bars.push({
      ts: ts(1),
      open: last.close,
      high: last.close + 0.2,
      low: 114.5,
      close: last.close,
    });
    for (let k = 2; k < 12; k += 1) {
      const c = last.close + k;
      bars.push({
        ts: ts(k),
        open: c - 1,
        high: c + 0.2,
        low: c - 1.2,
        close: c,
      });
    }
    expect(kinds(bars)).not.toContain("DOUBLE_TOP");
  });

  it("is the same at bar t whether or not the bars after t exist", () => {
    // A seeded random walk: whatever it finds, it must find from the past alone.
    let seed = 7;
    const rand = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const closes = [1000];
    for (let i = 1; i < 700; i += 1)
      closes.push((closes[i - 1] ?? 1000) + (rand() - 0.5) * 6);
    const bars = fromCloses(closes);
    const all = detectChartPatterns(bars);
    expect(all.length).toBeGreaterThan(0);
    for (const t of [100, 250, 400, 550, 699]) {
      const cut = detectChartPatterns(bars.slice(0, t + 1));
      expect(cut).toEqual(all.filter((s) => s.index <= t));
    }
  });
});

describe("after the break: target hit, stopped, failed or expired (PLAN.md 14.41)", () => {
  const top = () => {
    const bars = fromCloses(SHAPES["doubleTop"] ?? []);
    const s = detectChartPatterns(bars).find((x) => x.kind === "DOUBLE_TOP");
    if (s === undefined) throw new Error("no double top");
    return { bars: bars.slice(0, s.index + 1), s };
  };
  const extend = (bars: LevelBar[], closes: number[]) => {
    let prev = bars.at(-1);
    for (const c of closes) {
      if (prev === undefined) break;
      const b = {
        ts: prev.ts + 300_000,
        open: prev.close,
        high: Math.max(prev.close, c) + 0.2,
        low: Math.min(prev.close, c) - 0.2,
        close: c,
      };
      bars.push(b);
      prev = b;
    }
    return bars;
  };

  it("is CONFIRMED while nothing has happened yet", () => {
    const { bars, s } = top();
    expect(chartPatternOutcome(bars, s).status).toBe("CONFIRMED");
  });

  it("is TARGET_HIT when price reaches the measured move", () => {
    const { bars, s } = top();
    const steps = Array.from({ length: 20 }, (_, i) => s.close - (i + 1));
    const out = chartPatternOutcome(extend(bars, steps), s);
    expect(out.status).toBe("TARGET_HIT");
    expect(bars[out.index ?? -1]?.low).toBeLessThanOrEqual(s.target);
  });

  it("is FAILED when a close comes back inside within six bars", () => {
    const { bars, s } = top();
    const out = chartPatternOutcome(extend(bars, [s.line + 1]), s);
    expect(out).toEqual({ status: "FAILED", index: s.index + 1 });
  });

  it("is STOPPED when price reaches the stop, the stop first when one bar holds both", () => {
    const { bars, s } = top();
    const up = Array.from({ length: 20 }, (_, i) => s.line + 2 + i * 2);
    // With no failure window, the stop decides.
    const out = chartPatternOutcome(extend(bars, up), s, { failWithin: 0 });
    expect(out.status).toBe("STOPPED");
    const wide = top().bars;
    const last = wide.at(-1);
    if (last === undefined) throw new Error("empty");
    wide.push({
      ts: last.ts + 300_000,
      open: last.close,
      high: s.stop + 1,
      low: s.target - 1,
      close: last.close,
    });
    expect(chartPatternOutcome(wide, s).status).toBe("STOPPED");
  });

  it("is EXPIRED after the hold limit with neither reached", () => {
    const { bars, s } = top();
    const flat = Array.from({ length: 10 }, () => s.close);
    expect(
      chartPatternOutcome(extend(bars, flat), s, { maxHold: 8 }).status,
    ).toBe("EXPIRED");
  });

  it("turns a failed break into a trade the other way: stop past its extreme, 2R", () => {
    const { bars, s } = top();
    extend(bars, [s.close - 1, s.line + 1]);
    const trap = failedBreakout(bars, averageTrueRange(bars), s);
    if (trap === null) throw new Error("no trap");
    expect(trap.index).toBe(s.index + 2);
    expect(trap.direction).toBe(1);
    expect(trap.kind).toBe("DOUBLE_TOP");
    const close = bars[trap.index]?.close ?? 0;
    const lowest = Math.min(
      ...bars.slice(s.index, trap.index + 1).map((b) => b.low),
    );
    expect(trap.stop).toBeLessThan(lowest);
    expect(trap.target - close).toBeCloseTo(2 * (close - trap.stop), 9);
  });

  it("no trap when the break holds", () => {
    const { bars, s } = top();
    extend(bars, [s.close - 1, s.close - 2, s.close - 3]);
    expect(failedBreakout(bars, averageTrueRange(bars), s)).toBeNull();
  });
});
