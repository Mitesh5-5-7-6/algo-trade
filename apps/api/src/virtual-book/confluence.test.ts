import { describe, expect, it } from "vitest";
import { istDayStart, type LevelBar } from "@neelkanth/core";
import {
  candleLayers,
  confluenceOf,
  type CandleLayers,
} from "@neelkanth/strategies";
import type { BookSignal } from "./day.js";
import {
  bucketStats,
  confluenceDay,
  indexR,
  preferredSignals,
  type ConfluenceSignal,
} from "./confluence.js";
import type { Side } from "./settings.js";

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

const NONE: CandleLayers = { pattern: null, trend: "MIXED", chartPattern: null };

function signal(side: Side, over: Partial<BookSignal> = {}): BookSignal {
  const dir = side === "CE" ? 1 : -1;
  return {
    date: DATE,
    candle: "10:00",
    time: "10:05",
    side,
    entry: 100,
    stop: 100 - dir * 10,
    t1: 100 + dir * 10,
    t2: 100 + dir * 20,
    t3: 100 + dir * 30,
    atr: 10,
    odds: { targetFirst: 4_000, replays: 10_000, verdict: "NEAR_BREAK_EVEN" },
    reading: { cpr: "INSIDE", roomR: 5, roomRWithoutDayExtreme: 5 },
    check: {
      early: true,
      tightStop: true,
      oddsOk: true,
      cprOk: true,
      roomOk: true,
      three: true,
      all: true,
    },
    onTime: true,
    contract: null,
    premium: null,
    skip: null,
    indexGrade: {
      kind: "OPEN",
      exitTs: null,
      exitPrice: null,
      gap: false,
      both: false,
      t1: false,
      t3: false,
    },
    money: "RULE",
    ...over,
  };
}

describe("confluenceDay", () => {
  const before = fromCloses(RISING.slice(0, 40), PREV);
  const day = fromCloses(FALLING);
  // Candle 30 opens at 09:15 + 150 min = 11:45; the day falls to it, then
  // `rallied` turns it into a rally of higher highs and higher lows.
  const CANDLE = 30;
  const sig = signal("PE", { candle: "11:45", time: "11:50" });
  const from = FALLING[CANDLE] ?? 0;
  const rallied = fromCloses([
    ...FALLING.slice(0, CANDLE + 1),
    ...path(
      from,
      Array.from({ length: 8 }, (_, i) => [5, from + 35 * Math.ceil((i + 1) / 2) + (i % 2 === 0 ? 25 : 0)] as [number, number]),
    ).slice(1),
  ]);

  it("reads each candle from the session before and the day up to it", () => {
    const [read] = confluenceDay({ date: DATE, signals: [sig], day, earlier: before, minRoomR: 1 });
    const expected = confluenceOf({
      side: "PE",
      layers: candleLayers([...before, ...day.slice(0, CANDLE + 1)]),
      signal: sig,
      minRoomR: 1,
    });
    expect(read?.confluence).toEqual(expected);
  });

  it("is blind to the bars after the candle", () => {
    // The fixture matters: read with its later bars, the rally changes the layers.
    expect(candleLayers([...before, ...rallied])).not.toEqual(
      candleLayers([...before, ...rallied.slice(0, CANDLE + 1)]),
    );
    const a = confluenceDay({ date: DATE, signals: [sig], day, earlier: before, minRoomR: 1 });
    const b = confluenceDay({ date: DATE, signals: [sig], day: rallied, earlier: before, minRoomR: 1 });
    expect(b).toEqual(a);
  });
});

describe("preferredSignals", () => {
  const read = (s: BookSignal, layers: CandleLayers): ConfluenceSignal => ({
    signal: s,
    confluence: confluenceOf({ side: s.side, layers, signal: s, minRoomR: 1 }),
  });

  it("keeps BUY decisions, most layers first, then the higher odds", () => {
    const two = read(
      signal("PE", { candle: "11:00", reading: { cpr: "BEYOND", roomR: 2, roomRWithoutDayExtreme: 2 } }),
      { ...NONE, trend: "DOWN" },
    );
    const oneHigh = read(signal("PE", { candle: "10:00", odds: { targetFirst: 5_000, replays: 10_000, verdict: "x" } }), { ...NONE, trend: "DOWN" });
    const oneLow = read(signal("PE", { candle: "09:30" }), { ...NONE, trend: "DOWN" });
    const wait = read(signal("CE"), NONE);
    expect(preferredSignals([wait, oneLow, oneHigh, two]).map((s) => s.signal.candle)).toEqual([
      "11:00",
      "10:00",
      "09:30",
    ]);
  });
});

describe("bucketStats", () => {
  it("judges each bucket on the index in R, open signals left out", () => {
    const graded = (kind: "T2" | "STOP", exitPrice: number) => ({
      kind,
      exitTs: 1,
      exitPrice,
      gap: false,
      both: false,
      t1: kind === "T2",
      t3: false,
    });
    const won = signal("PE", { indexGrade: graded("T2", 80) });
    const lost = signal("PE", { indexGrade: graded("STOP", 110) });
    const open = signal("PE");
    expect(indexR(won)).toBe(2);
    expect(indexR(lost)).toBe(-1);
    expect(indexR(open)).toBeNull();
    const rows = bucketStats(
      [won, lost, open].map((s) => ({
        signal: s,
        confluence: confluenceOf({ side: "PE", layers: { ...NONE, trend: "DOWN" }, signal: s, minRoomR: 1 }),
      })),
    );
    expect(rows.find((r) => r.side === "PE" && r.bucket === "BUY")).toEqual({
      bucket: "BUY",
      side: "PE",
      signals: 3,
      decided: 2,
      t2: 1,
      stop: 1,
      avgR: 0.5,
    });
    expect(rows.find((r) => r.side === "CE" && r.bucket === "BUY")?.signals).toBe(0);
  });
});
