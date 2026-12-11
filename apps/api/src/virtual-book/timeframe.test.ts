import { describe, expect, it } from "vitest";
import { istDayStart, type Candle } from "@neelkanth/core";
import { buildCandles, sourceInterval, TIMEFRAMES } from "./timeframe.js";

const SYMBOL = "NSE:NIFTY50-INDEX";
const DATE = "2026-12-09";

/** A `minutes`-minute bar `i` after the 09:15 bell, its prices from `base`. */
function bar(minutes: 1 | 5, i: number, base: number, date = DATE): Candle {
  return {
    symbol: SYMBOL,
    interval: minutes === 1 ? "1m" : "5m",
    ts: istDayStart(date) + (555 + minutes * i) * 60_000,
    open: base,
    high: base + 3,
    low: base - 2,
    close: base + 1,
    volume: 10,
    source: "BROKER_HISTORICAL",
    ingestionVersion: 1,
  };
}
const clock = (ts: number) =>
  new Date(ts + 19_800_000).toISOString().slice(11, 16);

describe("the four timeframes (17.15)", () => {
  it("builds 3-minute candles from 1-minute bars and hourly ones from 5-minute bars", () => {
    expect(TIMEFRAMES).toEqual(["1m", "3m", "5m", "60m"]);
    expect(TIMEFRAMES.map(sourceInterval)).toEqual(["1m", "1m", "5m", "5m"]);
  });

  it("makes a 3-minute candle of three 1-minute bars: first open, highest high, lowest low, last close, volumes added", () => {
    const ones = [bar(1, 0, 100), bar(1, 1, 110), bar(1, 2, 90), bar(1, 3, 95)];
    const [first, ...rest] = buildCandles(ones, "3m");
    expect(first).toMatchObject({
      symbol: SYMBOL,
      interval: "3m",
      ts: ones[0]!.ts,
      open: 100,
      high: 113,
      low: 88,
      close: 91,
      volume: 30,
    });
    // The 09:18 candle has one of its three minutes: not closed, not built.
    expect(rest).toEqual([]);
  });

  it("makes a session's seven hourly candles from 09:15, the last the 15:15 quarter-hour of three bars", () => {
    const fives = Array.from({ length: 75 }, (_, i) => bar(5, i, 20_000 + i));
    const hours = buildCandles(fives, "60m");
    expect(hours.map((h) => clock(h.ts))).toEqual([
      "09:15",
      "10:15",
      "11:15",
      "12:15",
      "13:15",
      "14:15",
      "15:15",
    ]);
    expect(hours[6]).toMatchObject({
      open: 20_072,
      close: 20_075,
      volume: 30,
    });
    expect(hours[0]).toMatchObject({ open: 20_000, close: 20_012, volume: 120 });
  });

  it("stops at the first candle missing a bar, so what it gives is the regular grid from the bell", () => {
    const ones = Array.from({ length: 12 }, (_, i) => bar(1, i, 100)).filter(
      (_, i) => i !== 4,
    );
    expect(buildCandles(ones, "3m").map((c) => clock(c.ts))).toEqual(["09:15"]);
  });

  it("builds each session on its own, in time order whatever order the bars came in", () => {
    const two = [
      ...Array.from({ length: 6 }, (_, i) => bar(1, i, 100, "2026-12-08")),
      ...Array.from({ length: 3 }, (_, i) => bar(1, i, 200)),
    ].reverse();
    expect(
      buildCandles(two, "3m").map((c) => [new Date(c.ts).toISOString().slice(0, 10), clock(c.ts)]),
    ).toEqual([
      ["2026-12-08", "09:15"],
      ["2026-12-08", "09:18"],
      ["2026-12-09", "09:15"],
    ]);
  });

  it("hands 1-minute and 5-minute bars back as they are", () => {
    const ones = [bar(1, 0, 100), bar(1, 1, 101)];
    expect(buildCandles(ones, "1m")).toEqual(ones);
  });

  it("refuses bars of the wrong size for the timeframe", () => {
    expect(() => buildCandles([bar(5, 0, 100)], "3m")).toThrow(
      "3m candles are built from 1m bars; got a 5m bar",
    );
  });
});
