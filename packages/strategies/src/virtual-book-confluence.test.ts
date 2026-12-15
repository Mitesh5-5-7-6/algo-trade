import { describe, expect, it } from "vitest";
import { detectChartPatterns, istDayStart, type LevelBar } from "@neelkanth/core";
import {
  candleLayers,
  confluenceOf,
  PATTERN_RECENT_BARS,
  previousSessionBars,
  structureOf,
  type CandleLayers,
} from "./virtual-book-confluence.js";
import type { BookSide, ChartReading, SignalCheck } from "./virtual-book-rule.js";

const DATE = "2026-12-07";
const PREV = "2026-12-04";
const at = (date: string, i: number): number =>
  istDayStart(date) + (555 + 5 * i) * 60_000;

/** Bars from a list of closes: open at the previous close, 0.2 wicks. */
function fromCloses(closes: readonly number[], date = DATE): LevelBar[] {
  return closes.map((c, i) => {
    const o = i === 0 ? c : (closes[i - 1] ?? c);
    return {
      ts: at(date, i),
      open: o,
      high: Math.max(o, c) + 0.2,
      low: Math.min(o, c) - 0.2,
      close: c,
    };
  });
}

/** Straight legs: from `from`, each leg to its price over its bars. */
function path(from: number, legs: ReadonlyArray<[bars: number, to: number]>) {
  const closes = [from];
  for (const [n, to] of legs) {
    const start = closes.at(-1) ?? from;
    for (let i = 1; i <= n; i += 1) closes.push(start + ((to - start) * i) / n);
  }
  return closes;
}

/** Swings up 50, back 25, six times: higher highs and higher lows. */
const RISING = path(1_000, Array.from({ length: 12 }, (_, i) => [5, 1_000 + 25 * Math.ceil((i + 1) / 2) + (i % 2 === 0 ? 25 : 0)] as [number, number]));
const FALLING = RISING.map((c) => 2_000 - c);

/** The guide's double top: a run-up, two equal peaks, a break of the neckline. */
const DOUBLE_TOP = path(100, [
  [30, 130],
  [12, 118],
  [12, 130],
  [20, 108],
]);

const NONE: CandleLayers = { pattern: null, trend: "MIXED", chartPattern: null };

const PASS: SignalCheck = {
  early: true,
  tightStop: true,
  oddsOk: true,
  cprOk: true,
  roomOk: true,
  three: true,
  all: true,
};
const INSIDE: ChartReading = { cpr: "INSIDE", roomR: 5, roomRWithoutDayExtreme: 5 };

const decide = (
  side: BookSide,
  layers: CandleLayers,
  over: { check?: SignalCheck; reading?: ChartReading } = {},
) =>
  confluenceOf({
    side,
    layers,
    signal: { check: over.check ?? PASS, reading: over.reading ?? INSIDE },
    minRoomR: 1,
  });

describe("structureOf", () => {
  it("reads higher highs and higher lows as UP, the mirror as DOWN", () => {
    expect(structureOf(fromCloses(RISING))).toBe("UP");
    expect(structureOf(fromCloses(FALLING))).toBe("DOWN");
  });

  it("is UNKNOWN before two swings each way are confirmed", () => {
    expect(structureOf(fromCloses(RISING.slice(0, 12)))).toBe("UNKNOWN");
  });
});

describe("candleLayers", () => {
  it("reads the last bar's candle pattern", () => {
    const bars = fromCloses(RISING);
    const last = bars.length - 1;
    const prev = bars[last - 1];
    if (prev === undefined) throw new Error("fixture");
    // A red bar, then a green one wrapping it: a bullish engulfing.
    bars[last - 1] = { ...prev, open: 1_105, close: 1_100, high: 1_106, low: 1_099 };
    bars[last] = { ...prev, ts: prev.ts + 300_000, open: 1_098, close: 1_110, high: 1_111, low: 1_097 };
    expect(candleLayers(bars).pattern).toEqual({ kind: "BULLISH_ENGULFING", direction: 1 });
  });

  it("counts a chart pattern's break only while it is recent", () => {
    const bars = fromCloses(DOUBLE_TOP);
    const breakAt = detectChartPatterns(bars).find((s) => s.kind === "DOUBLE_TOP")?.index;
    if (breakAt === undefined) throw new Error("fixture: no double top");
    expect(candleLayers(bars.slice(0, breakAt + 1)).chartPattern).toEqual({
      kind: "DOUBLE_TOP",
      direction: -1,
      barsAgo: 0,
    });
    expect(
      candleLayers(bars.slice(0, breakAt + PATTERN_RECENT_BARS)).chartPattern?.barsAgo,
    ).toBe(PATTERN_RECENT_BARS - 1);
    expect(
      candleLayers(bars.slice(0, breakAt + PATTERN_RECENT_BARS + 1)).chartPattern,
    ).toBeNull();
  });
});

describe("confluenceOf", () => {
  it("is NO_TRADE without the book's three conditions, whatever agrees", () => {
    const c = decide("PE", { ...NONE, trend: "DOWN" }, {
      check: { ...PASS, oddsOk: false, three: false, all: false },
    });
    expect(c.decision).toBe("NO_TRADE");
    expect(c.reasons).toContain("Time Machine odds under the minimum");
  });

  it("buys the side when a layer agrees and none disagrees", () => {
    expect(decide("PE", { ...NONE, trend: "DOWN" }).decision).toBe("BUY_PE");
    expect(decide("CE", { ...NONE, trend: "UP" }).decision).toBe("BUY_CE");
    expect(
      decide("PE", NONE, { reading: { cpr: "BEYOND", roomR: 5, roomRWithoutDayExtreme: 5 } }).decision,
    ).toBe("BUY_PE");
  });

  it("is a CONFLICT when layers disagree", () => {
    const c = decide("PE", {
      pattern: { kind: "HAMMER", direction: 1 },
      trend: "DOWN",
      chartPattern: null,
    });
    expect(c).toMatchObject({ decision: "CONFLICT", for: 1, against: 1 });
  });

  it("is NO_TRADE when a layer is against and none for", () => {
    expect(decide("CE", { ...NONE, trend: "DOWN" }).decision).toBe("NO_TRADE");
    expect(
      decide("CE", NONE, { reading: { cpr: "INSIDE", roomR: 0.5, roomRWithoutDayExtreme: 5 } }).decision,
    ).toBe("NO_TRADE");
  });

  it("WAITs when nothing agrees or disagrees", () => {
    expect(decide("CE", NONE).decision).toBe("WAIT");
    expect(decide("CE", { ...NONE, pattern: { kind: "INSIDE_BAR", direction: 0 } }).decision).toBe("WAIT");
  });

  it("never reads order flow or liquidity from candles", () => {
    const c = decide("CE", { ...NONE, trend: "UP" });
    expect(c.orderFlow).toBe("NO_DATA");
    expect(c.liquidity).toBe("NO_DATA");
  });
});

describe("previousSessionBars", () => {
  it("takes only the last session before the day", () => {
    const before = fromCloses(RISING.slice(0, 40), PREV);
    const older = fromCloses(FALLING.slice(0, 10), "2026-12-03");
    const own = fromCloses([1], DATE);
    expect(previousSessionBars([...older, ...before, ...own], DATE)).toEqual(before);
    expect(previousSessionBars(own, DATE)).toEqual([]);
  });
});
