import { describe, expect, it } from "vitest";
import { istDateKey, istDayStart, type Candle } from "@neelkanth/core";
import { DEFAULT_GLOBAL_SETTINGS } from "@neelkanth/db";
import {
  blindWalk,
  closedBars,
  frozenClose,
  DEFAULT_BLIND_WALK_RULE,
  plansAt,
  type BlindWalkMemo,
  type BlindWalkRequest,
  type BlindWalkRow,
} from "./blind-walk.js";
import { runSetupOdds } from "./run.js";

const SYMBOL = "NSE:NIFTY50-INDEX";
const DATE = "2026-03-16";

/** A 5-minute bar of `date`, `i` bars after the 09:15 bell. */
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

/** Every bar 20,000 ± 10: a true range of 20 a bar, so an ATR of exactly 20. */
const flatSession = (date: string): Candle[] =>
  Array.from({ length: 75 }, (_, i) =>
    bar(date, i, 20_000, 20_010, 19_990, 20_000),
  );

/** A session that swings and drifts, so no two of its bars are alike. */
function swingSession(date: string, phase: number, drift: number): Candle[] {
  const bars: Candle[] = [];
  let close = 20_000;
  for (let i = 0; i < 75; i += 1) {
    const open = close;
    close =
      Math.round((20_000 + 40 * Math.sin(i / 6 + phase) + drift * i) * 100) /
      100;
    bars.push(
      bar(
        date,
        i,
        open,
        Math.max(open, close) + 6,
        Math.min(open, close) - 6,
        close,
      ),
    );
  }
  return bars;
}

/**
 * `swingSession` at another candle size: `minutes`-minute bars from 09:15,
 * as many as fit the day (an hour's last is the 15:15 quarter).
 */
function swingAt(
  minutes: number,
  date: string,
  phase: number,
  drift: number,
): Candle[] {
  const interval = ({ 1: "1m", 3: "3m", 5: "5m", 60: "60m" } as const)[
    minutes as 1 | 3 | 5 | 60
  ];
  return Array.from({ length: Math.ceil(375 / minutes) }, (_, i) => i).reduce<
    Candle[]
  >((bars, i) => {
    const open = bars.at(-1)?.close ?? 20_000;
    const close =
      Math.round((20_000 + 40 * Math.sin(i / 6 + phase) + drift * i) * 100) /
      100;
    bars.push({
      ...bar(date, 0, open, Math.max(open, close) + 6, Math.min(open, close) - 6, close),
      interval,
      ts: istDayStart(date) + (555 + minutes * i) * 60_000,
    });
    return bars;
  }, []);
}

const EARLIER = [
  swingSession("2026-03-10", 0, 0.5),
  swingSession("2026-03-11", 2, -0.8),
  swingSession("2026-03-12", 4, 0.2),
  swingSession("2026-03-13", 1, -0.3),
].flat();
const DAY = swingSession(DATE, 1.3, 1.5);
const RESAMPLING = { replays: 200, seed: 3, window: 1 };

const request = (over: Partial<BlindWalkRequest> = {}): BlindWalkRequest => ({
  symbol: SYMBOL,
  date: DATE,
  earlier: EARLIER,
  day: DAY,
  rule: DEFAULT_BLIND_WALK_RULE,
  resampling: RESAMPLING,
  hours: DEFAULT_GLOBAL_SETTINGS.marketHours,
  allocatedCapital: 1_000_000,
  limits: DEFAULT_GLOBAL_SETTINGS.globalRiskLimits,
  ...over,
});

describe("a candle's CE and PE plans (17.10)", () => {
  // The session before: an ATR of 20, its lows all 19,990, its highs 20,010.
  const BEFORE = flatSession("2026-03-13");
  // Each of these has a true range of 20 too, so the ATR stays at 20.
  const t0 = bar(DATE, 0, 20_010, 20_020, 20_000, 20_015);
  const t1 = bar(DATE, 1, 20_015, 20_025, 20_005, 20_020);
  const t2 = bar(DATE, 2, 20_020, 20_030, 20_010, 20_028);
  const t3 = bar(DATE, 3, 20_028, 20_038, 20_018, 20_030);
  const t4 = bar(DATE, 4, 20_030, 20_035, 20_015, 20_016);

  it("keeps the stop one ATR away when the day's own swing is nearer, the target at 2R", () => {
    // The day's low, 20,000, is 15 under the 20,015 close: 1 ATR, 19,995,
    // target 20,055. The day's high, 20,020, is 5 over: 20,035, target
    // 19,975. The session before's lows of 19,990 are not the day's swing:
    // read as one, the CE stop would be 19,990.
    expect(plansAt(BEFORE, [t0], DEFAULT_BLIND_WALK_RULE)).toEqual({
      atr: 20,
      ce: { entry: 20_015, stop: 19_995, target: 20_055 },
      pe: { entry: 20_015, stop: 20_035, target: 19_975 },
    });
  });

  it("puts the stop beyond the swing of the day's last three candles when that is farther", () => {
    // t0..t2: lows → 20,000, 28 under 20,028: there, target 20,028 + 56.
    // Highs → 20,030, 2 over: 1 ATR, 20,048, target 19,988.
    expect(plansAt(BEFORE, [t0, t1, t2], DEFAULT_BLIND_WALK_RULE)).toEqual({
      atr: 20,
      ce: { entry: 20_028, stop: 20_000, target: 20_084 },
      pe: { entry: 20_028, stop: 20_048, target: 19_988 },
    });
    // t1..t3: the window has moved on. Lows → 20,005, 25 under 20,030.
    expect(plansAt(BEFORE, [t0, t1, t2, t3], DEFAULT_BLIND_WALK_RULE)).toEqual({
      atr: 20,
      ce: { entry: 20_030, stop: 20_005, target: 20_080 },
      pe: { entry: 20_030, stop: 20_050, target: 19_990 },
    });
    // t2..t4: highs → 20,038, 22 over 20,016: there, target 20,016 − 44.
    expect(
      plansAt(BEFORE, [t0, t1, t2, t3, t4], DEFAULT_BLIND_WALK_RULE),
    ).toEqual({
      atr: 20,
      ce: { entry: 20_016, stop: 19_996, target: 20_056 },
      pe: { entry: 20_016, stop: 20_038, target: 19_972 },
    });
  });

  it("follows the rule it is given: its swing, ATR period, floor and R", () => {
    const rule = { swingBars: 1, atrPeriod: 5, minStopAtr: 2, targetR: 3 };
    // 40 wild bars (a true range of 100), then 25 calm ones (10): an ATR(5)
    // warmed up over its own 25 bars before the day is exactly 10; over all
    // 65 it would still carry some of the wild ones.
    const earlier = Array.from({ length: 65 }, (_, i) =>
      i < 40
        ? bar("2026-03-13", i, 20_000, 20_050, 19_950, 20_000)
        : bar("2026-03-13", i, 20_000, 20_005, 19_995, 20_000),
    );
    const day = [
      bar(DATE, 0, 20_000, 20_005, 19_955, 20_000),
      bar(DATE, 1, 20_000, 20_005, 19_995, 20_000),
      bar(DATE, 2, 20_000, 20_005, 19_995, 20_000),
    ];
    // The ATR: 10, then (10 × 4 + 50) / 5 = 18, 16.4, 15.12. The last
    // candle's low is 5 under the close, the floor 2 ATRs, 30.24, and the
    // target 3 × 30.24 away. The last three candles' low would be 19,955.
    const plans = plansAt(earlier, day, rule);
    expect(plans.atr).toBeCloseTo(15.12, 10);
    expect(plans.ce).toEqual({
      entry: 20_000,
      stop: 19_969.76,
      target: 20_090.72,
    });
    expect(plans.pe).toEqual({
      entry: 20_000,
      stop: 20_030.24,
      target: 19_909.28,
    });
  });

  it("refuses to size a stop with no ATR yet: too few bars before the candle", () => {
    expect(() => plansAt([], [t0], DEFAULT_BLIND_WALK_RULE)).toThrow(/ATR/);
  });

  it("refuses a candle that leaves no room for a stop", () => {
    const still = Array.from({ length: 75 }, (_, i) =>
      bar("2026-03-13", i, 20_000, 20_000, 20_000, 20_000),
    );
    expect(() =>
      plansAt(
        still,
        [bar(DATE, 0, 20_000, 20_000, 20_000, 20_000)],
        DEFAULT_BLIND_WALK_RULE,
      ),
    ).toThrow(/no room for a stop/);
  });
});

/** A row without its outcomes: what was known when the candle closed. */
const blindPart = (row: BlindWalkRow) => ({
  bar: row.bar,
  candle: row.candle,
  time: row.time,
  close: row.close,
  atr: row.atr,
  ce: { ...row.ce, outcome: undefined },
  pe: { ...row.pe, outcome: undefined },
});

describe("the blind walk through one session (17.10)", () => {
  it("plans at every candle with one after it, 09:15 to 15:20, at the Time Machine's own odds", async () => {
    const walk = await blindWalk(request());

    expect(walk.rows).toHaveLength(74);
    expect(walk.rows[0]).toMatchObject({
      bar: 0,
      candle: "09:15",
      time: "09:20",
    });
    expect(walk.rows[73]).toMatchObject({
      bar: 73,
      candle: "15:20",
      time: "15:25",
    });
    expect(walk.manifest).toMatchObject({ dayBars: 75, complete: true });
    expect(walk.manifest.pool.sessions).toBe(4);

    for (const row of walk.rows)
      for (const side of [row.ce, row.pe]) {
        // As the operator would type the printed levels into odds.mts.
        const run = await runSetupOdds({
          plan: {
            symbol: SYMBOL,
            side: side.side,
            entry: Number(side.entry.toFixed(2)),
            stop: Number(side.stop.toFixed(2)),
            target: Number(side.target.toFixed(2)),
            date: DATE,
            time: row.time,
          },
          candles: EARLIER,
          resampling: RESAMPLING,
          hours: DEFAULT_GLOBAL_SETTINGS.marketHours,
          allocatedCapital: 1_000_000,
          limits: DEFAULT_GLOBAL_SETTINGS.globalRiskLimits,
        });
        expect(run.manifest.plan.entryBar).toBe(row.bar);
        expect(side.odds).toEqual({
          replays: 200,
          targetFirst: run.result.resampled.targetFirst,
          stopFirst: run.result.resampled.stopFirst,
          neither: run.result.resampled.neither,
          breakEven: run.result.resampledVerdict.breakEven,
          edgePoints: run.result.resampledVerdict.edgePoints,
          verdict: run.result.resampledVerdict.verdict,
          fingerprint: run.fingerprint,
        });
      }
  });

  it("draws its odds from the last sessions it is told to, as odds.mts --pool-sessions does", async () => {
    const walk = await blindWalk(request({ lookbackSessions: 2 }));
    expect(walk.manifest.lookbackSessions).toBe(2);
    expect(walk.manifest.pool.sessions).toBe(2);
    for (const row of [walk.rows[0], walk.rows[37], walk.rows[73]]) {
      if (row === undefined) throw new Error("missing row");
      for (const side of [row.ce, row.pe]) {
        const run = await runSetupOdds({
          plan: {
            symbol: SYMBOL,
            side: side.side,
            entry: side.entry,
            stop: side.stop,
            target: side.target,
            date: DATE,
            time: row.time,
          },
          candles: EARLIER,
          resampling: RESAMPLING,
          lookbackSessions: 2,
          hours: DEFAULT_GLOBAL_SETTINGS.marketHours,
          allocatedCapital: 1_000_000,
          limits: DEFAULT_GLOBAL_SETTINGS.globalRiskLimits,
        });
        expect(side.odds.fingerprint).toBe(run.fingerprint);
      }
    }
  });

  it("is blind: nothing after a candle changes its plans or their odds", async () => {
    const k = 30;
    const crashed = DAY.map((b, i) =>
      i <= k
        ? b
        : bar(DATE, i, b.open - 400, b.high - 300, b.low - 500, b.close - 400),
    );
    const real = await blindWalk(request());
    const other = await blindWalk(request({ day: crashed }));

    for (let i = 0; i <= k; i += 1) {
      const a = real.rows[i];
      const b = other.rows[i];
      if (a === undefined || b === undefined) throw new Error("missing row");
      expect(blindPart(b)).toEqual(blindPart(a));
    }
    // The crash does reach the plans after it, so a leak would show.
    expect(other.rows[k + 1]?.ce.entry).not.toBe(real.rows[k + 1]?.ce.entry);
  });

  it("never reads the walked day's bars as ones from before it", async () => {
    const walk = await blindWalk(request());
    const handedIn = await blindWalk(
      request({ earlier: [...EARLIER, ...DAY] }),
    );
    expect(handedIn.fingerprint).toBe(walk.fingerprint);
  });

  it("refuses a day that is not the regular 5-minute grid from the bell", async () => {
    await expect(blindWalk(request({ day: [] }))).rejects.toThrow(
      /no bars of NSE:NIFTY50-INDEX on 2026-03-16/,
    );
    await expect(
      blindWalk(request({ day: DAY.filter((_, i) => i !== 2) })),
    ).rejects.toThrow(/not the regular 5-minute grid/);
    await expect(blindWalk(request({ day: DAY.slice(1) }))).rejects.toThrow(
      /not the regular 5-minute grid/,
    );
    await expect(
      blindWalk(
        request({
          day: DAY.map((b, i) =>
            i === 5 ? { ...b, symbol: "NSE:NIFTYBANK-INDEX" } : b,
          ),
        }),
      ),
    ).rejects.toThrow(/not the regular 5-minute grid/);
  });

  it("refuses a rule it cannot follow, before it reads a bar", async () => {
    const cases: [Partial<typeof DEFAULT_BLIND_WALK_RULE>, string][] = [
      [{ swingBars: 0 }, "swingBars must be a whole number, 1 or more; got 0"],
      [
        { atrPeriod: 2.5 },
        "atrPeriod must be a whole number, 1 or more; got 2.5",
      ],
      [{ minStopAtr: 0 }, "minStopAtr must be more than 0; got 0"],
      [{ targetR: -1 }, "targetR must be more than 0; got -1"],
    ];
    for (const [change, why] of cases)
      await expect(
        blindWalk(request({ rule: { ...DEFAULT_BLIND_WALK_RULE, ...change } })),
      ).rejects.toThrow(why);
    await expect(blindWalk(request({ lookbackSessions: 0 }))).rejects.toThrow(
      "lookbackSessions must be a whole number, 1 or more; got 0",
    );
  });

  it("refuses a bar of another interval, or one past the close", async () => {
    await expect(
      blindWalk(
        request({
          day: DAY.map((b, i) => (i === 3 ? { ...b, interval: "1m" } : b)),
        }),
      ),
    ).rejects.toThrow(/not the regular 5-minute grid/);
    await expect(
      blindWalk(
        request({
          day: [...DAY, bar(DATE, 75, 20_000, 20_010, 19_990, 20_000)],
        }),
      ),
    ).rejects.toThrow(/not the regular 5-minute grid/);
  });

  it("reads the day in time order, and only the symbol's own bars before it", async () => {
    const walk = await blindWalk(request());
    expect(
      (await blindWalk(request({ day: [...DAY].reverse() }))).fingerprint,
    ).toBe(walk.fingerprint);
    const other = EARLIER.map((b) => ({
      ...b,
      symbol: "NSE:NIFTYBANK-INDEX",
      high: b.high + 300,
      low: b.low - 300,
    }));
    expect(
      (await blindWalk(request({ earlier: [...other, ...EARLIER] })))
        .fingerprint,
    ).toBe(walk.fingerprint);
  });

  it("refuses a date that is not an IST date before it reads a bar", async () => {
    // istDayStart reads each as a day, but every 2026 date sorts before
    // "2026-3-16" as text: the walked day and the ones after it would pass
    // for sessions before it. The last is the one that reads back as itself.
    for (const date of [
      "2026-3-16",
      "2026-03-16 ",
      "2026-02-30",
      "NaN-NaN-NaN",
    ])
      await expect(
        blindWalk(request({ date, earlier: [...EARLIER, ...DAY] })),
      ).rejects.toThrow(`"${date}" is not an IST date, YYYY-MM-DD`);
  });
});

describe("the blind walk on other timeframes (17.15)", () => {
  const earlierAt = (minutes: number): Candle[] =>
    [
      swingAt(minutes, "2026-03-10", 0, 0.5),
      swingAt(minutes, "2026-03-11", 2, -0.8),
      swingAt(minutes, "2026-03-12", 4, 0.2),
      swingAt(minutes, "2026-03-13", 1, -0.3),
    ].flat();
  const at = (minutes: number, interval: "1m" | "3m" | "60m") =>
    request({
      interval,
      earlier: earlierAt(minutes),
      day: swingAt(minutes, DATE, 1.3, 1.5),
    });

  it("walks an hourly session: six candles, 09:15 to 14:15, the last set at 15:15", async () => {
    const walk = await blindWalk(at(60, "60m"));
    expect(walk.rows.map((r) => [r.candle, r.time])).toEqual([
      ["09:15", "10:15"],
      ["10:15", "11:15"],
      ["11:15", "12:15"],
      ["12:15", "13:15"],
      ["13:15", "14:15"],
      ["14:15", "15:15"],
    ]);
    expect(walk.manifest).toMatchObject({
      interval: "60m",
      dayBars: 7,
      complete: true,
    });
    expect(walk.manifest.pool.sessions).toBe(4);
    for (const row of [walk.rows[0], walk.rows[5]]) {
      if (row === undefined) throw new Error("missing row");
      for (const side of [row.ce, row.pe]) {
        const run = await runSetupOdds({
          plan: {
            symbol: SYMBOL,
            side: side.side,
            entry: side.entry,
            stop: side.stop,
            target: side.target,
            date: DATE,
            time: row.time,
          },
          candles: earlierAt(60),
          resampling: RESAMPLING,
          hours: DEFAULT_GLOBAL_SETTINGS.marketHours,
          allocatedCapital: 1_000_000,
          limits: DEFAULT_GLOBAL_SETTINGS.globalRiskLimits,
        });
        expect(run.manifest.plan.entryBar).toBe(row.bar);
        expect(side.odds.fingerprint).toBe(run.fingerprint);
      }
    }
  });

  it("walks a 3-minute session: 124 candles, 09:15 to 15:24", async () => {
    const walk = await blindWalk(at(3, "3m"));
    expect(walk.rows).toHaveLength(124);
    expect(walk.rows[123]).toMatchObject({
      bar: 123,
      candle: "15:24",
      time: "15:27",
    });
    expect(walk.manifest).toMatchObject({ interval: "3m", dayBars: 125 });
  });

  it("refuses a day off its own grid, naming its minutes", async () => {
    const day = swingAt(3, DATE, 1.3, 1.5);
    await expect(
      blindWalk({ ...at(3, "3m"), day: day.filter((_, i) => i !== 4) }),
    ).rejects.toThrow(/not the regular 3-minute grid/);
    await expect(
      blindWalk({ ...at(3, "3m"), day: DAY }),
    ).rejects.toThrow(/not the regular 3-minute grid/);
  });

  it("keeps a 5-minute walk's manifest, and so its fingerprint, as before", async () => {
    const walk = await blindWalk(request());
    expect(walk.manifest).not.toHaveProperty("interval");
    expect((await blindWalk(request({ interval: "5m" }))).fingerprint).toBe(
      walk.fingerprint,
    );
  });

  it("reuses the plans and odds it is handed for a candle, and keeps the ones it works out", async () => {
    const memo: BlindWalkMemo = new Map();
    // A session still running walks its last closed candle too.
    await blindWalk(request({ day: DAY.slice(0, 31), memo }));
    expect(memo.size).toBe(31);
    const full = await blindWalk(request({ day: DAY, memo }));
    expect(memo.size).toBe(74);
    expect(full.fingerprint).toBe((await blindWalk(request())).fingerprint);

    // What it reads back is what it was handed, not worked out again.
    for (const entry of memo.values())
      if (entry.row.bar === 0) entry.row = { ...entry.row, close: -1 };
    const reused = await blindWalk(request({ day: DAY, memo }));
    expect(reused.rows[0]?.close).toBe(-1);
  });
});

describe("the day's bars that had closed (17.10)", () => {
  /** When the bar `i` after the bell closes. */
  const closes = (i: number) => istDayStart(DATE) + (560 + 5 * i) * 60_000;
  const stored = (bars: Candle[], at: (i: number) => number): Candle[] =>
    bars.map((b, i) => ({ ...b, ingestedAt: at(i) }));

  it("keeps a bar whose five minutes are over, stored a minute after them or later", () => {
    const day = stored(DAY.slice(0, 4), (i) => closes(i) + 60_000);
    expect(closedBars(day, closes(3) + 60_000)).toEqual({
      closed: day,
      forming: [],
    });
    // Kept by the live aggregator, with no time stored: its clock alone.
    expect(closedBars(DAY.slice(0, 4), closes(3)).closed).toHaveLength(4);
  });

  it("leaves out a bar still forming", () => {
    const { closed, forming } = closedBars(DAY.slice(0, 4), closes(3) - 1);
    expect(closed).toEqual(DAY.slice(0, 3));
    expect(forming).toEqual(DAY.slice(3, 4));
  });

  it("keeps a 1-minute bar once its own minute is over (17.15)", () => {
    const one = swingAt(1, DATE, 0, 0).slice(0, 3);
    const end = (i: number) => istDayStart(DATE) + (556 + i) * 60_000;
    expect(closedBars(one, end(2)).closed).toEqual(one);
    expect(closedBars(one, end(2) - 1)).toEqual({
      closed: one.slice(0, 2),
      forming: one.slice(2),
    });
  });

  it("leaves out a bar stored before it closed, and every bar after it", () => {
    // A backfill at 09:27:39 kept the 09:25 candle's first 2½ minutes; a
    // minute's grace, as the broker may still be finishing the bar.
    const day = stored(DAY.slice(0, 6), (i) =>
      i === 2
        ? closes(2) - 141_000
        : i === 4
          ? closes(4) + 59_999
          : closes(5) + 60_000,
    );
    const { closed, forming } = closedBars(day, closes(5) + 60_000);
    expect(closed).toEqual(day.slice(0, 2));
    expect(forming).toEqual(day.slice(2));
    expect(closedBars(day.slice(3), closes(5) + 60_000).closed).toEqual(
      day.slice(3, 4),
    );
  });
});

describe("grading, once every plan is set (17.10)", () => {
  const BEFORE = flatSession("2026-03-13");

  it("scores each plan on the bars after its candle, as the Time Machine scores a replay", async () => {
    const day = [
      bar(DATE, 0, 20_010, 20_020, 20_000, 20_015),
      bar(DATE, 1, 20_015, 20_025, 20_005, 20_020),
      // Reaches 20,060 then closes at 20,055: both CE targets, both PE stops.
      bar(DATE, 2, 20_020, 20_060, 20_015, 20_055),
      // Then 20,066 to the close.
      ...Array.from({ length: 72 }, (_, i) =>
        bar(DATE, i + 3, 20_066, 20_066, 20_066, 20_066),
      ),
    ];
    const walk = await blindWalk(request({ earlier: BEFORE, day }));

    // 09:15: CE 20,015 / 19,995 / 20,055; PE 20,015 / 20,035 / 19,975.
    expect(walk.rows[0]?.ce).toMatchObject({
      entry: 20_015,
      stop: 19_995,
      target: 20_055,
      outcome: { kind: "TARGET", bar: 2, at: "09:25" },
    });
    expect(walk.rows[0]?.pe).toMatchObject({
      stop: 20_035,
      target: 19_975,
      outcome: { kind: "STOP", bar: 2, at: "09:25", gap: false },
    });
    // 09:20: CE swing 20,000 is exactly 1 ATR under 20,020; PE 1 ATR over.
    expect(walk.rows[1]?.ce).toMatchObject({
      stop: 20_000,
      target: 20_060,
      outcome: { kind: "TARGET", bar: 2, at: "09:25" },
    });
    expect(walk.rows[1]?.pe).toMatchObject({
      stop: 20_040,
      target: 19_980,
      outcome: { kind: "STOP", bar: 2, at: "09:25", gap: false },
    });
    // 09:25: the ATR is (20 × 13 + 45) / 14 = 21.7857…; CE at the swing,
    // 55 under; PE 1 ATR over, to the paisa. Neither is reached: out at
    // the 20,066 close, +11 points.
    expect(walk.rows[2]?.ce).toMatchObject({
      entry: 20_055,
      stop: 20_000,
      target: 20_165,
      outcome: { kind: "NEITHER", closeR: 0.2 },
    });
    expect(walk.rows[2]?.pe).toMatchObject({
      stop: 20_076.79,
      target: 20_011.42,
      outcome: { kind: "NEITHER" },
    });
    const peR = walk.rows[2]?.pe.outcome;
    expect(peR?.kind === "NEITHER" ? peR.closeR : null).toBeCloseTo(
      -11 / 21.79,
      6,
    );

    expect(walk.summary.ce).toMatchObject({
      plans: 74,
      happened: { target: 2, stop: 0, neither: 72, open: 0 },
    });
    expect(walk.summary.pe).toMatchObject({
      plans: 74,
      happened: { target: 0, stop: 2, neither: 72, open: 0 },
    });
  });

  it("counts a candle that reaches both levels as the stop, and leaves a plan open while the session runs", async () => {
    const day = [
      bar(DATE, 0, 20_010, 20_020, 20_000, 20_015),
      // 19,990 under the CE stop and 20,060 over its target, in one candle.
      bar(DATE, 1, 20_015, 20_060, 19_990, 20_020),
    ];
    const walk = await blindWalk(request({ earlier: BEFORE, day }));

    expect(walk.manifest).toMatchObject({ dayBars: 2, complete: false });
    expect(walk.rows).toHaveLength(2);
    // It reached the target too, which five-minute bars cannot order.
    expect(walk.rows[0]?.ce.outcome).toEqual({
      kind: "STOP",
      bar: 1,
      at: "09:20",
      gap: false,
      both: true,
    });
    expect(walk.rows[1]?.ce.outcome).toEqual({ kind: "OPEN", after: "09:20" });
    expect(walk.summary.ce.happened).toEqual({
      target: 0,
      stop: 1,
      neither: 0,
      open: 1,
    });
  });

  it("marks a stop the candle opened beyond, as the Time Machine counts a gap", async () => {
    const day = [
      bar(DATE, 0, 20_010, 20_020, 20_000, 20_015),
      // Opens at 19,980, under the CE stop of 19,995; falls to the PE target.
      bar(DATE, 1, 19_980, 19_985, 19_960, 19_970),
    ];
    const walk = await blindWalk(request({ earlier: BEFORE, day }));

    expect(walk.rows[0]?.ce.outcome).toEqual({
      kind: "STOP",
      bar: 1,
      at: "09:20",
      gap: true,
      both: false,
    });
    expect(walk.rows[0]?.pe.outcome).toEqual({
      kind: "TARGET",
      bar: 1,
      at: "09:20",
    });
  });

  it("counts a level touched exactly as reached, and a candle opening on the stop as a gap", async () => {
    // After 09:15: CE 20,015 / stop 19,995 / target 20,055; PE stop 20,035,
    // target 19,975.
    const after = async (next: Candle) =>
      (
        await blindWalk(
          request({
            earlier: BEFORE,
            day: [bar(DATE, 0, 20_010, 20_020, 20_000, 20_015), next],
          }),
        )
      ).rows[0];
    const stop = { kind: "STOP", bar: 1, at: "09:20", both: false };
    const target = { kind: "TARGET", bar: 1, at: "09:20" };

    let row = await after(bar(DATE, 1, 20_010, 20_012, 19_995, 20_005));
    expect(row?.ce.outcome).toEqual({ ...stop, gap: false });
    row = await after(bar(DATE, 1, 19_995, 20_000, 19_990, 19_998));
    expect(row?.ce.outcome).toEqual({ ...stop, gap: true });
    row = await after(bar(DATE, 1, 20_020, 20_055, 20_010, 20_050));
    expect(row?.ce.outcome).toEqual(target);
    row = await after(bar(DATE, 1, 20_030, 20_035, 20_020, 20_030));
    expect(row?.pe.outcome).toEqual({ ...stop, gap: false });
    row = await after(bar(DATE, 1, 20_035, 20_040, 20_030, 20_032));
    expect(row?.pe.outcome).toEqual({ ...stop, gap: true });
    row = await after(bar(DATE, 1, 20_000, 20_010, 19_975, 19_980));
    expect(row?.pe.outcome).toEqual(target);
  });

  it("leaves the 15:20 plans open while the 15:25 bar is still to come", async () => {
    const walk = await blindWalk(request({ day: DAY.slice(0, 74) }));
    expect(walk.manifest).toMatchObject({ dayBars: 74, complete: false });
    expect(walk.rows).toHaveLength(74);
    expect(walk.rows[73]?.ce.outcome).toEqual({ kind: "OPEN", after: "15:20" });
    expect(walk.rows[73]?.pe.outcome).toEqual({ kind: "OPEN", after: "15:20" });
  });

  it("gives each side the mean of its odds beside what happened", async () => {
    const walk = await blindWalk(request());
    for (const key of ["ce", "pe"] as const) {
      const sides = walk.rows.map((row) => row[key]);
      const total = (pick: (s: (typeof sides)[number]) => number): number =>
        sides.reduce((sum, s) => sum + pick(s), 0);
      const { meanOdds, happened, plans } = walk.summary[key];
      expect(plans).toBe(74);
      expect(meanOdds.target).toBeCloseTo(
        total((s) => s.odds.targetFirst) / (74 * 200),
        12,
      );
      expect(meanOdds.stop).toBeCloseTo(
        total((s) => s.odds.stopFirst) / (74 * 200),
        12,
      );
      expect(meanOdds.neither).toBeCloseTo(
        total((s) => s.odds.neither) / (74 * 200),
        12,
      );
      expect(
        happened.target + happened.stop + happened.neither + happened.open,
      ).toBe(74);
    }
  });
});

describe("a session that ends frozen (17.10)", () => {
  // The day's 15:15 and 15:20 bars do not move, and the 15:25 bar goes to
  // the close in one stroke: every stored NIFTY session from August 2026.
  const frozen = DAY.map((b, i) =>
    i === 72 || i === 73
      ? bar(DATE, i, 20_100, 20_100, 20_100, 20_100)
      : i === 74
        ? bar(DATE, i, 20_100, 20_100, 20_057.4, 20_057.4)
        : b,
  );

  it("names the bars before the last that did not move, and how far the last went", () => {
    expect(frozenClose(frozen, 75)).toEqual({
      from: "15:15",
      bars: 2,
      lastMove: -42.6,
    });
    const allThree = frozen.map((b, i) =>
      i === 74 ? bar(DATE, i, 20_100, 20_100, 20_100, 20_100) : b,
    );
    expect(frozenClose(allThree, 75)).toEqual({
      from: "15:15",
      bars: 2,
      lastMove: 0,
    });
  });

  it("finds none when the bar before the last moved, or the session is not over", () => {
    expect(frozenClose(DAY, 75)).toBeNull();
    // Only the last bar flat: nothing froze before it.
    expect(
      frozenClose(
        DAY.map((b, i) => (i === 74 ? bar(DATE, i, 1, 1, 1, 1) : b)),
        75,
      ),
    ).toBeNull();
    expect(frozenClose(frozen.slice(0, 74), 75)).toBeNull();
    // Nor a "session" with a bar past the close.
    expect(
      frozenClose(
        [...frozen, bar(DATE, 75, 20_057.4, 20_060, 20_050, 20_055)],
        75,
      ),
    ).toBeNull();
  });

  it("counts the pool's sessions that end frozen", async () => {
    const one = EARLIER.map((b) => {
      if (istDateKey(b.ts) !== "2026-03-12") return b;
      const i = (b.ts - istDayStart("2026-03-12")) / 300_000 - 111;
      return i === 72 || i === 73
        ? { ...b, open: 20_050, high: 20_050, low: 20_050, close: 20_050 }
        : i === 74
          ? { ...b, open: 20_050, high: 20_061, low: 20_050, close: 20_061 }
          : b;
    });
    expect((await blindWalk(request({ earlier: one }))).manifest).toMatchObject(
      {
        poolFrozenCloses: 1,
      },
    );
    expect((await blindWalk(request())).manifest.poolFrozenCloses).toBe(0);
  });

  it("carries it in the walk's manifest", async () => {
    const walk = await blindWalk(request({ day: frozen }));
    expect(walk.manifest.frozenClose).toEqual({
      from: "15:15",
      bars: 2,
      lastMove: -42.6,
    });
    expect((await blindWalk(request())).manifest.frozenClose).toBeNull();
  });
});
