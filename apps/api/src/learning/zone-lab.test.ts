import { beforeEach, describe, expect, it } from "vitest";
import type { LevelBar } from "@neelkanth/core";
import { marketCandles, normal, seeded } from "../prediction/test-support.js";
import { sessionsOf, type Session } from "./history-signals.js";
import {
  dayKind,
  isIn,
  joined,
  reactionsOf,
  runZoneLab,
  savgolWeights,
  tradeResult,
  tradesOf,
  turnsOf,
  zonesBySession,
  zoneVerdict,
  type PeriodResult,
  type Zone,
} from "./zone-lab.js";

const SLOW = 240_000;
beforeEach(
  () =>
    new Promise<void>((resolve) => {
      setImmediate(resolve);
    }),
);

const OPEN = Date.UTC(2026, 0, 5, 3, 45); // 09:15 IST
const bar = (i: number, o: number, h: number, l: number, c: number) => ({
  ts: OPEN + i * 300_000,
  open: o,
  high: h,
  low: l,
  close: c,
});
/** Bars that close at each price in turn, with no wicks. */
const path = (...closes: number[]): LevelBar[] =>
  closes.map((c, i) => {
    const o = closes[i - 1] ?? c;
    return bar(i, o, Math.max(o, c), Math.min(o, c), c);
  });
const zone = (over: Partial<Zone> = {}): Zone => ({
  id: 1,
  low: 10_000,
  high: 10_000,
  tests: 3,
  rejection: 9,
  ...over,
});
const every = (bars: readonly LevelBar[], ...zones: Zone[]) =>
  bars.map(() => zones);

const year = (seed: number, toDate = "2026-12-31"): Session[] =>
  sessionsOf(marketCandles({ seed, fromDate: "2026-01-01", toDate, smile: 1 }));

describe("the turns and their zones (17.21)", () => {
  it("know nothing of the bars after the one they are used at", () => {
    const whole = year(3, "2026-02-27");
    const d = 25;
    for (const detector of ["SWINGS", "SAVGOL"] as const) {
      const zones = zonesBySession(whole, detector)[d] ?? [];
      for (const j of [1, 20, 40, 74]) {
        const cut = whole
          .slice(0, d + 1)
          .map((s, i) => (i < d ? s : { ...s, bars: s.bars.slice(0, j + 1) }));
        expect(zonesBySession(cut, detector)[d]?.[j], detector).toEqual(
          zones[j],
        );
      }
    }
  });

  it("are used before they can be known only by the video's own drawing", () => {
    const bars = year(3, "2026-01-30")[5]?.bars ?? [];
    const honest = turnsOf(bars, [], "SAVGOL");
    const peeked = turnsOf(bars, [], "SAVGOL_PEEK");
    expect(honest.length).toBeGreaterThan(3);
    expect(peeked.map((t) => t.bar)).toEqual(honest.map((t) => t.bar));
    for (const t of honest) expect(t.knownAt).toBe(t.bar + 6);
    for (const t of peeked) expect(t.knownAt).toBe(t.bar - 1);
  });

  it("smooth as Savitzky and Golay's own table does", () => {
    // Their published weights for five points: -3, 12, 17, 12, -3 over 35.
    savgolWeights(5).forEach((w, i) => {
      expect(w * 35).toBeCloseTo([-3, 12, 17, 12, -3][i] ?? 0, 9);
    });
  });

  it("join turns within a tenth of a percent, and count tests that are apart", () => {
    const at = (
      session: number,
      bar: number,
      price: number,
      rejection = 3,
    ) => ({
      session,
      turn: { kind: "LOW" as const, bar, price, rejection, knownAt: bar + 6 },
    });
    const first = at(0, 10, 10_000, 2);
    // Four bars on is the same test; six bars on, or another day, is another.
    expect(joined([first, at(0, 14, 10_004)])).toMatchObject([
      { low: 10_000, high: 10_004, tests: 1, rejection: 2.5 },
    ]);
    expect(joined([first, at(0, 16, 10_004)])).toMatchObject([{ tests: 2 }]);
    expect(joined([first, at(1, 11, 9_996)])).toMatchObject([
      { low: 9_996, high: 10_000, tests: 2 },
    ]);
    // 10,004 and 9,996 fit with 10,000, but 10,011 would be wider than 0.10%.
    expect(joined([first, at(1, 3, 9_996), at(2, 3, 10_011)])).toMatchObject([
      { low: 9_996, high: 10_000, tests: 2 },
      { low: 10_011, high: 10_011, tests: 1 },
    ]);
  });

  it("forget a turn after five sessions, and use today's six bars later", () => {
    const flat = (date: string, dip: number | null): Session => ({
      date,
      prevClose: null,
      bars: Array.from({ length: 75 }, (_, i) => {
        // Falls to noon's end and rises after, so each day has one low.
        const c = 10_200 + Math.abs(i - 37) * 2;
        const low = i === 37 && dip !== null ? dip : c - 1;
        return bar(i, c, c + 1, low, c);
      }),
    });
    const days = [
      flat("d0", 10_000),
      ...["d1", "d2", "d3", "d4", "d5", "d6"].map((d) => flat(d, null)),
    ];
    const zones = zonesBySession(days, "SWINGS");
    const has = (d: number, j: number) =>
      (zones[d]?.[j] ?? []).some((z) => z.low === 10_000);
    expect([has(0, 43), has(0, 44)]).toEqual([false, true]);
    expect([has(1, 0), has(5, 74), has(6, 0)]).toEqual([true, true, false]);
  });

  it("are single, tested, or tested and strong", () => {
    const groups = (over: Partial<Zone>) =>
      (["SINGLE", "TESTED", "STRONG"] as const).filter((g) =>
        isIn(zone(over), g),
      );
    expect(groups({ tests: 1, rejection: 9 })).toEqual(["SINGLE"]);
    expect(groups({ tests: 2, rejection: 9 })).toEqual([]);
    expect(groups({ tests: 3, rejection: 0.1 })).toEqual(["TESTED"]);
    expect(groups({ tests: 3, rejection: 9 })).toEqual(["TESTED", "STRONG"]);
  });
});

describe("what price did at a zone (17.21)", () => {
  it("bounced or broke, whichever 0.15% came first, from either side", () => {
    const count = (...closes: number[]) => {
      const bars = path(...closes);
      return reactionsOf(bars, every(bars, zone()), "STRONG");
    };
    expect(count(10_020, 10_001, 10_016)).toEqual({ bounce: 1, broke: 0 });
    expect(count(10_020, 10_001, 9_984)).toEqual({ bounce: 0, broke: 1 });
    expect(count(9_980, 9_999, 9_984)).toEqual({ bounce: 1, broke: 0 });
    expect(count(9_980, 9_999, 10_016)).toEqual({ bounce: 0, broke: 1 });
    // Straight through on the bar that reached it.
    expect(count(10_020, 9_980)).toEqual({ bounce: 0, broke: 1 });
    // Neither within the hour.
    expect(count(10_020, ...Array<number>(14).fill(10_001))).toEqual({
      bounce: 0,
      broke: 0,
    });
  });

  it("is not counted for a zone of another group, and moves with a made-up one", () => {
    const bars = path(10_020, 10_001, 10_016);
    expect(reactionsOf(bars, every(bars, zone()), "SINGLE").bounce).toBe(0);
    expect(
      reactionsOf(bars, every(bars, zone()), "STRONG", () => 0.01).bounce,
    ).toBe(0);
  });

  it("is traded at the next open, the stop first, once a day each way", () => {
    // Down to the zone, closed above it: a call at 10,005, stop 9,985, so 10,045.
    const bounce = [
      bar(0, 10_020, 10_020, 10_010, 10_015),
      bar(1, 10_015, 10_015, 10_001, 10_005),
      bar(2, 10_005, 10_030, 10_000, 10_030),
      bar(3, 10_030, 10_050, 10_025, 10_048),
    ];
    const won = tradesOf(bounce, every(bounce, zone()), "STRONG", 7).trades;
    expect(won).toHaveLength(1);
    expect(won[0]).toMatchObject({
      session: 7,
      rule: "bounce",
      direction: 1,
      exit: "TARGET",
    });
    // 40 points of 10,005, less 0.02% and ten minutes of 0.005% an hour.
    expect(won[0]?.net).toBeCloseTo((40 / 10_005) * 100 - 0.02 - 0.005 / 6, 9);
    const both = bounce.map((b, i) => (i === 2 ? { ...b, low: 9_980 } : b));
    expect(
      tradesOf(both, every(both, zone()), "STRONG", 0).trades[0]?.exit,
    ).toBe("STOP");
    // The same zone twice over is still one trade a day.
    const twins = every(bounce, zone(), zone({ id: 2 }));
    expect(tradesOf(bounce, twins, "STRONG", 0).trades).toHaveLength(1);
  });

  it("counts a break, and one that closed back inside as failed", () => {
    const held = path(9_995, 10_010, 10_015, 10_020, 10_030, 10_045, 10_060);
    const of = (bars: LevelBar[]) =>
      tradesOf(bars, every(bars, zone()), "STRONG", 0);
    expect(of(held)).toMatchObject({ breaks: 1, failed: 0 });
    expect(of(held).trades.map((t) => t.rule)).toEqual(["break"]);
    const back = path(9_995, 10_010, 10_015, 9_990, 9_980, 9_970, 9_900);
    const result = of(back);
    expect(result.failed).toBe(1);
    expect(result.trades.map((t) => [t.rule, t.direction])).toContainEqual([
      "failed break",
      -1,
    ]);
  });

  it("is not bought after 14:30, nor held past the 15:05 candle", () => {
    // Bar 63 opens at 14:30 and bar 70 at 15:05. Price comes down at `at`.
    const day = (at: number) =>
      path(
        ...Array.from({ length: 75 }, (_, i) =>
          i < at ? 10_020 : i < 72 ? 10_002 : 10_100,
        ),
      );
    const of = (at: number) =>
      tradesOf(day(at), every(day(at), zone()), "STRONG", 0).trades;
    expect(of(63)).toEqual([]);
    expect(of(62)).toMatchObject([{ rule: "bounce", exit: "TIME" }]);
    // Flat from the 14:30 open to the 15:05 candle's close, so costs alone.
    expect(of(62)[0]?.net).toBeCloseTo(-0.02 - (0.005 * 40) / 60, 9);
  });

  it("counts a break as failed only within half an hour", () => {
    const closedBack = (after: number) => {
      const bars = path(
        9_995,
        ...Array<number>(after).fill(10_010),
        ...Array<number>(8).fill(9_990),
      );
      return tradesOf(bars, every(bars, zone()), "STRONG", 0);
    };
    // Closing back through the whole zone is itself a break, downward.
    expect(closedBack(6)).toMatchObject({ breaks: 2, failed: 1 });
    expect(closedBack(7)).toMatchObject({ breaks: 2, failed: 0 });
  });

  it("takes the break that failed first, not the one that began first", () => {
    // Two zones broken upward, the lower one first. The upper one closes back
    // inside at bar 3, the lower only at bar 5: the day's one trade is bar 3's.
    const bars = path(
      9_990,
      10_020,
      10_040,
      10_020,
      10_015,
      9_990,
      9_985,
      9_980,
      9_700,
    );
    const lower = zone();
    const upper = zone({ id: 2, low: 10_030, high: 10_030 });
    const { trades, failed } = tradesOf(
      bars,
      every(bars, lower, upper),
      "STRONG",
      0,
    );
    expect(failed).toBe(2);
    const only = trades.filter((t) => t.rule === "failed break");
    expect(only).toHaveLength(1);
    // In at bar 4's open of 10,020, with the stop 0.03% over the high of 10,040.
    const risk = 10_040 * 1.0003 - 10_020;
    expect(only[0]?.exit).toBe("TARGET");
    expect(only[0]?.net).toBeCloseTo(
      ((2 * risk) / 10_020) * 100 - 0.02 - (0.005 * 25) / 60,
      9,
    );
  });

  it("adds up to its profit factor, expectancy and deepest fall", () => {
    const t = (net: number, exit: "TARGET" | "STOP") => ({
      session: 0,
      rule: "bounce" as const,
      direction: 1 as const,
      exit,
      net,
    });
    expect(
      tradeResult("bounce", [
        t(0.3, "TARGET"),
        t(-0.2, "STOP"),
        t(-0.2, "STOP"),
        t(0.3, "TARGET"),
      ]),
    ).toMatchObject({ trades: 4, won: 2, targetFirst: 2, stopFirst: 2 });
    const r = tradeResult("bounce", [t(0.3, "TARGET"), t(-0.2, "STOP")]);
    expect(r.profitFactor).toBeCloseTo(1.5, 9);
    expect(r.expectancy).toBeCloseTo(0.05, 9);
    expect(r.drawdown).toBeCloseTo(0.2, 9);
  });

  it("names the day by where it closed", () => {
    expect(dayKind(path(10_000, 10_040))).toBe("UP");
    expect(dayKind(path(10_000, 9_960))).toBe("DOWN");
    expect(dayKind(path(10_000, 10_010))).toBe("SIDEWAYS");
  });
});

describe("the verdict (17.21 §3)", () => {
  const period = (
    name: "learn" | "test",
    over: { rate?: number; p?: number; expectancy?: number; trades?: number },
  ): PeriodResult => ({
    period: name,
    from: "",
    to: "",
    sessions: 100,
    reactions: [
      {
        group: "STRONG",
        events: 500,
        rate: over.rate ?? 0.65,
        madeUp: 0.55,
        pMadeUp: over.p ?? 0.005,
        overSingle: (over.rate ?? 0.65) - 0.56,
        pSingle: over.p ?? 0.005,
      },
    ],
    trades: [
      {
        rule: "bounce",
        trades: over.trades ?? 100,
        won: 50,
        targetFirst: 40,
        stopFirst: 40,
        profitFactor: 1.3,
        expectancy: over.expectancy ?? 0.05,
        drawdown: 1,
        p: over.p ?? 0.001,
      },
    ],
    breaks: 0,
    failedBreaks: 0,
    byDay: [],
  });
  const verdict = (
    nifty: PeriodResult[],
    bank: PeriodResult[] = [period("learn", {}), period("test", {})],
  ) =>
    zoneVerdict(
      new Map([
        ["NIFTY", nifty],
        ["BANKNIFTY", bank],
      ]),
    );

  it("passes only with both periods, both indices, and money after costs", () => {
    const good = [period("learn", {}), period("test", {})];
    expect(verdict(good)).toEqual({
      holds: true,
      adds: true,
      pays: true,
      pass: true,
      failures: [],
    });
    for (const bad of [{ rate: 0.5 }, { expectancy: -0.01 }, { trades: 29 }]) {
      expect(verdict([period("learn", bad), period("test", {})]).pass).toBe(
        false,
      );
      expect(verdict([period("learn", {}), period("test", bad)]).pass).toBe(
        false,
      );
      expect(
        verdict(good, [period("learn", {}), period("test", bad)]).pass,
      ).toBe(false);
    }
    expect(zoneVerdict(new Map()).pass).toBe(false);
  });

  it("says apart whether counting the tests adds to a single swing", () => {
    const alike = (name: "learn" | "test"): PeriodResult => {
      const p = period(name, {});
      return {
        ...p,
        reactions: p.reactions.map((r) => ({ ...r, overSingle: -0.01 })),
      };
    };
    const v = verdict([alike("learn"), alike("test")]);
    expect([v.holds, v.adds, v.pass]).toEqual([true, false, true]);
    expect(v.failures).toEqual([
      "NIFTY: not above single swings in both periods",
    ]);
  });

  it("asks for more when two indices were asked: 0.03 is not enough", () => {
    expect(
      verdict(
        [period("learn", {}), period("test", { p: 0.03 })],
        [period("learn", {}), period("test", { p: 0.03 })],
      ).holds,
    ).toBe(false);
    // Three rules on two indices are six questions: 0.01 each is not enough.
    const v = verdict(
      [period("learn", {}), period("test", { p: 0.01 })],
      [period("learn", {}), period("test", { p: 0.01 })],
    );
    expect([v.holds, v.pays, v.pass]).toEqual([true, false, false]);
  });
});

describe("a whole year (17.21)", () => {
  it(
    "finds nothing where price wanders at random",
    () => {
      const results = new Map([
        ["NIFTY", runZoneLab(year(11), "SWINGS")],
        ["BANKNIFTY", runZoneLab(year(12), "SWINGS")],
      ]);
      const v = zoneVerdict(results);
      expect([v.holds, v.adds, v.pays]).toEqual([false, false, false]);
      // Enough was looked at for that to mean something.
      for (const r of results.values())
        for (const p of r) expect(p.reactions[2]?.events).toBeGreaterThan(150);
    },
    SLOW,
  );

  it(
    "finds zones that really do throw price back",
    () => {
      const v = zoneVerdict(
        new Map([
          ["NIFTY", runZoneLab(pushed(51), "SWINGS")],
          ["BANKNIFTY", runZoneLab(pushed(52), "SWINGS")],
        ]),
      );
      expect(v.holds, v.failures.join("; ")).toBe(true);
    },
    SLOW,
  );
});

/**
 * A random year, but for each morning's strong zones: all day, a step into
 * one turns round three times in ten. Price then bounces there about 75% of
 * the time, where at a made-up zone it does about 60%.
 */
function pushed(seed: number): Session[] {
  const random = seeded(seed);
  let price = 20_000;
  const out: Session[] = [];
  for (const s of year(seed)) {
    const opening = { ...s, bars: s.bars.slice(0, 1) };
    const zones = (
      zonesBySession([...out.slice(-6), opening], "SWINGS").at(-1)?.[0] ?? []
    ).filter((z) => isIn(z, "STRONG"));
    const bars = s.bars.map((b) => {
      const open = price;
      let high = open;
      let low = open;
      for (let i = 0; i < 12; i += 1) {
        const step = 3 * normal(random);
        const into = zones.some(
          (z) =>
            price > z.low - 6 &&
            price < z.high + 6 &&
            step * (price - (z.low + z.high) / 2) < 0,
        );
        price += into && random() < 0.3 ? -step : step;
        high = Math.max(high, price);
        low = Math.min(low, price);
      }
      return { ts: b.ts, open, high, low, close: price };
    });
    out.push({ ...s, bars });
  }
  return out;
}
