import { describe, expect, it } from "vitest";
import { istDayStart, type Candle } from "@neelkanth/core";
import { DEFAULT_BOOK_SETTINGS, settingsFingerprint } from "./settings.js";
import { chartReading, checkSignal, priorSession } from "./signal.js";

const SYMBOL = "NSE:NIFTY50-INDEX";

function bar(
  date: string,
  i: number,
  open: number,
  high: number,
  low: number,
  close: number,
): Candle {
  return {
    symbol: SYMBOL,
    interval: "5m",
    ts: istDayStart(date) + (555 + 5 * i) * 60_000,
    open,
    high,
    low,
    close,
    volume: 0,
    source: "BROKER_HISTORICAL",
    ingestionVersion: 1,
  };
}

// pivot 25,916.67, BC 25,900, TC 25,933.33, S1 25,833.33, PDL 25,800.
const PREV = { high: 26_000, low: 25_800, close: 25_950 };
const TODAY = [
  bar("2026-12-07", 0, 25_870, 25_880, 25_860, 25_865),
  bar("2026-12-07", 1, 25_865, 25_868, 25_845, 25_850),
  bar("2026-12-07", 2, 25_850, 25_860, 25_848, 25_850),
];

describe("chartReading (the CPR and room-to-fall filters)", () => {
  it("PE below the CPR reads BEYOND; above it WRONG_SIDE", () => {
    const below = chartReading(PREV, TODAY, "PE", {
      entry: 25_850,
      stop: 25_870,
      target: 25_810,
    });
    expect(below.cpr).toBe("BEYOND");
    const above = chartReading(PREV, TODAY, "PE", {
      entry: 25_950,
      stop: 25_970,
      target: 25_910,
    });
    expect(above.cpr).toBe("WRONG_SIDE");
    const inside = chartReading(PREV, TODAY, "PE", {
      entry: 25_920,
      stop: 25_940,
      target: 25_880,
    });
    expect(inside.cpr).toBe("INSIDE");
  });

  it("CE above the CPR reads BEYOND; below it WRONG_SIDE", () => {
    expect(
      chartReading(PREV, TODAY, "CE", {
        entry: 25_950,
        stop: 25_930,
        target: 25_990,
      }).cpr,
    ).toBe("BEYOND");
    expect(
      chartReading(PREV, TODAY, "CE", {
        entry: 25_850,
        stop: 25_830,
        target: 25_890,
      }).cpr,
    ).toBe("WRONG_SIDE");
  });

  it("room counts today's low, and is kept without it", () => {
    const reading = chartReading(PREV, TODAY, "PE", {
      entry: 25_850,
      stop: 25_870,
      target: 25_810,
    });
    // Today's low, 25,845, is 5 points under the entry: a quarter of the R.
    expect(reading.roomR).toBeCloseTo(0.25, 4);
    // Without it the nearest is S1, 16.67 points under: 0.8333 R.
    expect(reading.roomRWithoutDayExtreme).toBeCloseTo(0.8333, 4);
  });

  it("room toward a CE target counts the day's high", () => {
    const reading = chartReading(PREV, TODAY, "CE", {
      entry: 25_850,
      stop: 25_830,
      target: 25_890,
    });
    // Today's high, 25,880, is 30 above the entry: 1.5 R; BC 25,900 is 2.5 R.
    expect(reading.roomR).toBeCloseTo(1.5, 4);
    expect(reading.roomRWithoutDayExtreme).toBeCloseTo(2.5, 4);
  });

  it("the first hour's high and low count once its twelve bars are in", () => {
    const hour = Array.from({ length: 12 }, (_, i) =>
      bar("2026-12-07", i, 25_850, i === 0 ? 25_861 : 25_855, 25_845, 25_850),
    );
    const reading = chartReading(PREV, hour, "CE", {
      entry: 25_850,
      stop: 25_830,
      target: 25_890,
    });
    // The day's high and the first hour's high are both 25,861: 0.55 R.
    expect(reading.roomR).toBeCloseTo(0.55, 4);
    expect(reading.roomRWithoutDayExtreme).toBeCloseTo(0.55, 4);
  });
});

describe("checkSignal (the rule's three conditions and the filters)", () => {
  const base = {
    candle: "14:25",
    atr: 20,
    plan: { entry: 25_850, stop: 25_880, target: 25_790 },
    odds: { targetFirst: 3000, replays: 10_000 },
    reading: { cpr: "BEYOND", roomR: 1, roomRWithoutDayExtreme: 1 } as const,
  };

  it("passes all three and both filters", () => {
    expect(checkSignal(base, DEFAULT_BOOK_SETTINGS)).toEqual({
      early: true,
      tightStop: true,
      oddsOk: true,
      cprOk: true,
      roomOk: true,
      three: true,
      all: true,
    });
  });

  it("a candle starting at 14:30 is too late", () => {
    const check = checkSignal({ ...base, candle: "14:30" }, DEFAULT_BOOK_SETTINGS);
    expect(check.early).toBe(false);
    expect(check.three).toBe(false);
    expect(check.all).toBe(false);
  });

  it("the stop: 1.5 ATR passes, more does not", () => {
    expect(
      checkSignal(
        { ...base, plan: { ...base.plan, stop: 25_881 } },
        DEFAULT_BOOK_SETTINGS,
      ).tightStop,
    ).toBe(false);
  });

  it("the odds: 30% passes, 29.99% does not", () => {
    expect(
      checkSignal(
        { ...base, odds: { targetFirst: 2999, replays: 10_000 } },
        DEFAULT_BOOK_SETTINGS,
      ).oddsOk,
    ).toBe(false);
  });

  it("the filters fail only `all`, and only while they are on", () => {
    const wrong = {
      ...base,
      reading: { cpr: "WRONG_SIDE", roomR: 0.99, roomRWithoutDayExtreme: 2 } as const,
    };
    const on = checkSignal(wrong, DEFAULT_BOOK_SETTINGS);
    expect(on).toMatchObject({ three: true, cprOk: false, roomOk: false, all: false });
    const off = checkSignal(wrong, {
      ...DEFAULT_BOOK_SETTINGS,
      cprFilter: false,
      roomFilter: false,
    });
    expect(off).toMatchObject({ cprOk: true, roomOk: true, all: true });
  });
});

describe("priorSession", () => {
  it("takes the last date before, never the day", () => {
    const earlier = [
      bar("2026-12-03", 0, 1, 2, 0.5, 1.5),
      bar("2026-12-04", 0, 100, 110, 95, 105),
      bar("2026-12-04", 1, 105, 120, 90, 101),
      bar("2026-12-07", 0, 500, 600, 400, 550),
    ];
    expect(priorSession(earlier, "2026-12-07")).toEqual({
      high: 120,
      low: 90,
      close: 101,
    });
    expect(priorSession(earlier, "2026-12-03")).toBeNull();
  });
});

describe("settingsFingerprint", () => {
  it("changes with any setting", () => {
    expect(settingsFingerprint(DEFAULT_BOOK_SETTINGS)).toMatch(/^[0-9a-f]{64}$/);
    expect(
      settingsFingerprint({ ...DEFAULT_BOOK_SETTINGS, roomFilter: false }),
    ).not.toBe(settingsFingerprint(DEFAULT_BOOK_SETTINGS));
  });
});
