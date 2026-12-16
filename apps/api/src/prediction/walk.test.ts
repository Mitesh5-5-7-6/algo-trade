import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Candle } from "@neelkanth/core";
import { buildPool, type SessionPool } from "../odds/pool.js";
import { gradeDay, predictDay, shownFor } from "./day.js";
import { FEATURES, sessionFeatures } from "./features.js";
import type { Verdict } from "./score.js";
import { marketCandles, marketPool, TEST_SYMBOL } from "./test-support.js";
import {
  columnsOf,
  gradeWalk,
  predictWalk,
  walkFolds,
  type SealedWalk,
  type WalkReport,
} from "./walk.js";

/** Every feature of every candle is worked out: seconds, not milliseconds. */
const SLOW = 240_000;
/** Lets the runner be heard between two long calculations. */
const breathe = () => new Promise((done) => setImmediate(done));
// Between tests too: vitest gives up on a file that is silent for a minute.
beforeEach(async () => {
  await breathe();
});
const symbol = TEST_SYMBOL;
const only = { symbol, arms: ["ALL"] } as const;

/** The same bars until `from`, and another market's moves after it. */
const rewritten = (candles: readonly Candle[], from: number): Candle[] =>
  candles.map((b, i) =>
    i < from
      ? b
      : {
          ...b,
          open: b.open + 300,
          high: b.high + 380,
          low: b.low + 250,
          close: b.close + (i % 2 === 0 ? 260 : 370),
        },
  );

describe("the features (17.19 D2)", { timeout: SLOW }, () => {
  const market = { seed: 3, fromDate: "2026-01-05", toDate: "2026-01-09" };
  const candles = marketCandles(market);
  const rowsOf = (bars: Candle[]) =>
    sessionFeatures(buildPool(bars, { planDate: "2099-01-01" }).sessions).map(
      (s) => s.rows,
    );

  it("are the same whatever the bars after the candle turn out to be", () => {
    const whole = rowsOf(candles);
    const cut = 3 * 75 + 40;
    const other = rowsOf(rewritten(candles, cut));
    for (let t = 0; t < cut; t += 1)
      expect(other[Math.floor(t / 75)]?.[t % 75]).toEqual(
        whole[Math.floor(t / 75)]?.[t % 75],
      );
    // And are not simply deaf to the bars: the first one changed is read.
    expect(other[3]?.[40]).not.toEqual(whole[3]?.[40]);
  });

  it("are the same for a day still running as for that day complete", () => {
    const pool = buildPool(candles, { planDate: "2099-01-01" });
    const last = pool.sessions[4];
    const running = sessionFeatures([
      ...pool.sessions.slice(0, 4),
      { date: last?.date ?? "", bars: last?.bars.slice(0, 20) ?? [] },
    ]);
    expect(running[4]?.rows).toHaveLength(20);
    expect(running[4]?.rows).toEqual(
      sessionFeatures(pool.sessions)[4]?.rows.slice(0, 20),
    );
  });

  it("wait for a session before and for the indicators to warm up", () => {
    const rows = rowsOf(candles);
    expect(rows[0]?.every((r) => r === null)).toBe(true);
    // ATR(14) is known from bar 13, and its mean over 75 bars from bar 87.
    expect(rows[1]?.slice(0, 12).every((r) => r === null)).toBe(true);
    expect(rows[1]?.[12]?.values).toHaveLength(FEATURES.length);
    expect(
      rows.flat().every((r) => r === null || r.values.every(Number.isFinite)),
    ).toBe(true);
  });

  it("turn over when the market is turned upside down", () => {
    // Mirrored about 20,000: what leaned up must lean down by as much.
    const upside = candles.map((b) => ({
      ...b,
      open: 40_000 - b.open,
      high: 40_000 - b.low,
      low: 40_000 - b.high,
      close: 40_000 - b.close,
    }));
    const one = rowsOf(candles)[3] ?? [];
    const two = rowsOf(upside)[3] ?? [];
    const even = new Set([
      "minute",
      "minuteSquared",
      "atrRatio",
      "rangeAtr",
      "insideBar",
    ]);
    for (const [i, f] of FEATURES.entries())
      for (const [t, row] of one.entries()) {
        const a = row?.values[i] ?? NaN;
        const b = two[t]?.values[i] ?? NaN;
        expect(
          even.has(f.name) ? b : -b,
          `${f.name} at ${String(t)}`,
        ).toBeCloseTo(a, 6);
      }
  });

  it("are split between the arms, and every arm has the context", () => {
    expect(columnsOf("ALL")).toHaveLength(FEATURES.length);
    expect(columnsOf("CONTEXT")).toEqual([0, 1, 2, 3]);
    const parts = ["CANDLE", "CHART", "INDICATORS"] as const;
    for (const arm of parts)
      expect(columnsOf(arm).slice(0, 4)).toEqual([0, 1, 2, 3]);
    expect(parts.flatMap((a) => columnsOf(a).slice(4))).toEqual(
      columnsOf("ALL").slice(4),
    );
  });
});

describe("the folds (17.19 D4)", () => {
  it("train on every whole month before the one predicted, and never on it", () => {
    const folds = walkFolds(
      marketPool({ seed: 1, fromDate: "2025-12-15", toDate: "2026-06-10" }),
    );
    // December and June are not whole.
    expect(folds).toEqual([
      {
        train: { fromDate: "2026-01-01", toDate: "2026-03-31" },
        test: { fromDate: "2026-04-01", toDate: "2026-04-30" },
      },
      {
        train: { fromDate: "2026-01-01", toDate: "2026-04-30" },
        test: { fromDate: "2026-05-01", toDate: "2026-05-31" },
      },
    ]);
  });

  it("reach the month of a day being predicted, whole or not (17.20 D1)", () => {
    const pool = marketPool({
      seed: 1,
      fromDate: "2025-12-15",
      toDate: "2026-05-29",
    });
    const last = (through?: string) => walkFolds(pool, through).at(-1);
    // May ends on a Sunday, so by its sessions alone it is not whole yet.
    expect(last()?.test.fromDate).toBe("2026-04-01");
    const may = {
      train: { fromDate: "2026-01-01", toDate: "2026-04-30" },
      test: { fromDate: "2026-05-01", toDate: "2026-05-31" },
    };
    expect(last("2026-05-04")).toEqual(may);
    expect(last("2026-05-31")).toEqual(may);
    expect(last("2026-06-01")).toEqual({
      train: { fromDate: "2026-01-01", toDate: "2026-05-31" },
      test: { fromDate: "2026-06-01", toDate: "2026-06-30" },
    });
  });

  it("refuses a pool with no month to predict", () => {
    expect(() =>
      predictWalk(
        marketPool({ seed: 1, fromDate: "2026-01-01", toDate: "2026-03-31" }),
        only,
      ),
    ).toThrow(/no three whole months of training and a month to predict/);
  });
});

describe("blind (17.19 D5)", () => {
  // To June, so that May is whole: its last weekday is the 29th.
  const market = { seed: 5, fromDate: "2026-01-01", toDate: "2026-06-02" };
  const candles = marketCandles(market);
  const pool = buildPool(candles, { planDate: "2099-01-01" });
  let sealed: SealedWalk;
  beforeAll(() => {
    sealed = predictWalk(pool, only);
  }, SLOW);

  it(
    "leaves every prediction as it was when the bars after it are changed",
    () => {
      // Half-way through a day in April, the first month predicted.
      const day = pool.sessions.findIndex((s) => s.date === "2026-04-15");
      const cut = day * 75 + 30;
      const other = predictWalk(
        buildPool(rewritten(candles, cut), { planDate: "2099-01-01" }),
        only,
      );
      const before = (walk: SealedWalk) =>
        walk.series.map((s) =>
          s.rows.filter(
            ([date, bar]) =>
              date < "2026-04-15" || (date === "2026-04-15" && bar < 30),
          ),
        );
      expect(before(sealed).flat().length).toBeGreaterThan(1_500);
      expect(before(other)).toEqual(before(sealed));
      // The change was seen, only not early: the models of May learned it.
      expect(other.fingerprint).not.toBe(sealed.fingerprint);
      const may = (walk: SealedWalk) => walk.series.find((s) => s.fold === 2);
      expect(may(other)?.base).not.toEqual(may(sealed)?.base);
    },
    SLOW,
  );

  it("grades what was sealed, kept and read back, and nothing altered since", () => {
    const kept = JSON.parse(JSON.stringify(sealed)) as SealedWalk;
    expect(gradeWalk(kept, pool).sealed).toBe(sealed.fingerprint);
    const row = kept.series[0]?.rows[0];
    if (row !== undefined) row[2] += 0.01;
    expect(() => gradeWalk(kept, pool)).toThrow(
      /not the ones that were sealed/,
    );
    expect(() =>
      gradeWalk(
        sealed,
        buildPool(rewritten(candles, candles.length - 10), {
          planDate: "2099-01-01",
        }),
      ),
    ).toThrow(/candles are not the ones/);
  });

  it("does not grade what rests on the bars a session ended frozen in (17.10)", () => {
    const whole = gradeWalk(sealed, pool);
    expect(whole.ungraded).toBe(0);
    const at = pool.sessions.findIndex((s) => s.date === "2026-05-20") * 75;
    const stuck = candles[at + 71]?.close ?? 0;
    const frozen = buildPool(
      candles.map((b, i) =>
        i === at + 72 || i === at + 73
          ? { ...b, open: stuck, high: stuck, low: stuck, close: stuck }
          : b,
      ),
      { planDate: "2099-01-01" },
    );
    const report = gradeWalk(predictWalk(frozen, only), frozen);
    // The last three predictions of each horizon reach past 15:10.
    expect(report.ungraded).toBe(9);
    for (const [i, j] of report.judged.entries())
      expect(j.score.probabilities.predictions).toBe(
        (whole.judged[i]?.score.probabilities.predictions ?? 0) - 3,
      );
  }, 240_000);

  it("makes no prediction that would cross the night", () => {
    for (const s of sealed.series)
      for (const [, bar] of s.rows) expect(bar + s.horizon).toBeLessThan(75);
  });
});

describe("a market with nothing to find (17.19 D7)", () => {
  let report: WalkReport;
  beforeAll(async () => {
    // Livelier at the open and close, as NIFTY is, and otherwise a coin.
    const pool = marketPool({
      seed: 1,
      fromDate: "2026-01-01",
      toDate: "2026-06-30",
      smile: 1,
    });
    const sealed = predictWalk(pool, { symbol });
    await breathe();
    report = gradeWalk(sealed, pool);
  }, SLOW);

  it("earns no direction, at any horizon, from any part", () => {
    expect(report.judged.map((j) => j.horizon)).toEqual([1, 3, 5]);
    expect(report.components).toHaveLength(12);
    for (const j of [...report.judged, ...report.components]) {
      expect(j.score.direction.sessions).toBeGreaterThan(60);
      expect(j.direction.pass, `${j.arm} ${String(j.horizon)}`).toBe(false);
    }
  });

  it("does not take knowing that it will move for knowing which way", () => {
    // The open is livelier: that much can be known, and is found.
    const next = report.judged[0];
    expect(next?.score.probabilities.gain).toBeGreaterThan(0);
    expect(next?.score.direction.gain).toBeLessThan(0.0005);
  });
});

describe("a market with something to find", () => {
  let pool: SessionPool;
  let report: WalkReport;
  let walk: SealedWalk;
  const date = "2026-07-01";
  const market = {
    seed: 2,
    fromDate: "2026-01-01",
    toDate: "2026-06-30",
    momentum: 0.25,
  };
  beforeAll(async () => {
    pool = marketPool(market);
    report = gradeWalk(predictWalk(pool, only), pool);
    await breathe();
    // To the day after the pool ends: July, still running, comes last.
    walk = predictWalk(pool, { ...only, through: date });
  }, SLOW);

  it("is found, and its percentages are true", () => {
    const next = report.judged[0];
    expect(next?.probabilities).toMatchObject({ pass: true, failures: [] });
    expect(next?.direction).toMatchObject({ pass: true, failures: [] });
    expect(next?.score.lean.pointsInFavour).toBeGreaterThan(0.5);
    const checked = next?.score.direction.bands.filter(
      (b) => b.predictions >= 100,
    );
    expect(checked?.length).toBeGreaterThanOrEqual(2);
    for (const b of checked ?? [])
      expect(Math.abs(b.said - b.happened)).toBeLessThan(0.05);
  });

  it(
    "shows a day's percentages, each made from the candles up to it",
    async () => {
      const day = marketCandles({
        ...market,
        seed: 99,
        fromDate: date,
        toDate: date,
      });
      const whole = predictDay({ date, pool, walk, day });
      await breathe();
      const early = predictDay({ date, pool, walk, day: day.slice(0, 20) });

      expect(whole.rows).toHaveLength(75);
      expect(early.rows).toHaveLength(20);
      expect(early.rows).toEqual(whole.rows.slice(0, 20));
      expect(whole.manifest.quality).toEqual({
        candles: "COMPLETE",
        used: 75,
        stored: 75,
        previousSession: "2026-06-30",
        skipped: [],
        orderFlow: "NO_DATA",
        volume: "NO_DATA",
      });
      expect(early.manifest.quality.candles).toBe("RUNNING");
      expect(whole.rows[0]).toMatchObject({ candle: "09:15", at: "09:20" });
      expect(whole.rows[0]?.horizons.map((h) => h.until)).toEqual([
        "09:25",
        "09:35",
        "09:45",
      ]);
      // 15:20 can be followed by one candle, 15:25 by none.
      expect(whole.rows[73]?.horizons.map((h) => h.horizon)).toEqual([1]);
      expect(whole.rows[74]?.horizons).toEqual([]);

      for (const row of whole.rows) {
        const next = row.horizons[0];
        if (next === undefined) continue;
        const { shown, model, evidence } = next;
        expect(shown.withheld).toBeNull();
        expect(
          (shown.up ?? 0) + (shown.down ?? 0) + (shown.sideways ?? 0),
        ).toBeCloseTo(1, 12);
        // The evidence adds up to the lean: nothing of it is left out.
        const push = [...evidence.up, ...evidence.down].reduce(
          (a, e) => a + e.push,
          0,
        );
        const lean = Math.log(model.up / model.down);
        expect(lean - push).toBeCloseTo(leanAtRest(whole.rows), 6);
      }

      const happened = gradeDay(whole, day, 75);
      expect(happened).toHaveLength(75);
      expect(happened[0]?.every((m) => m !== null)).toBe(true);
      // The day cut short: the last candle has no outcome yet.
      expect(gradeDay(early, day, 75)[19]).toEqual([null, null, null]);
    },
    SLOW,
  );

  it(
    "leaves out the candles after a missing one, and refuses another walk's word",
    () => {
      const day = marketCandles({ ...market, fromDate: date, toDate: date });
      const gapped = predictDay({
        date,
        pool,
        walk,
        day: day.filter((_, i) => i !== 10),
      });
      expect(gapped.manifest.quality).toMatchObject({
        candles: "GAP",
        used: 10,
        stored: 74,
      });
      expect(gapped.rows).toHaveLength(10);
      expect(() =>
        predictDay({
          date,
          pool,
          day,
          walk: {
            ...walk,
            manifest: { ...walk.manifest, candles: "other" },
          },
        }),
      ).toThrow(/not the ones that were sealed/);
      // A walk that stops at June says nothing of how a July day is made.
      expect(() => predictDay({ date: "2026-08-03", pool, walk, day })).toThrow(
        /the walk does not reach the month of 2026-08-03/,
      );
      expect(() => predictDay({ date: "2026-06-30", pool, walk, day })).toThrow(
        /not only days before 2026-06-30/,
      );
    },
    SLOW,
  );
});

/** The log-odds of UP against DOWN with no evidence either way. */
function leanAtRest(rows: ReturnType<typeof predictDay>["rows"]): number {
  const first = rows[0]?.horizons[0];
  if (first === undefined) return NaN;
  const push = [...first.evidence.up, ...first.evidence.down].reduce(
    (a, e) => a + e.push,
    0,
  );
  return Math.log(first.model.up / first.model.down) - push;
}

describe("what is shown (17.19 D8)", () => {
  const p = { up: 0.4, down: 0.25, sideways: 0.35 };
  const pass: Verdict = { pass: true, adjustedP: 0.01, failures: [] };
  const fail: Verdict = {
    pass: false,
    adjustedP: 0.8,
    failures: ["no better than the averages"],
  };

  it("is all three only when both questions passed", () => {
    expect(shownFor(p, 3, pass, pass)).toEqual({
      ...p,
      moves: 0.65,
      expectedPoints: 3,
      withheld: null,
    });
  });

  it("names no side, and no expected move, without a known direction", () => {
    expect(shownFor(p, 3, pass, fail)).toEqual({
      up: null,
      down: null,
      sideways: 0.35,
      moves: 0.65,
      expectedPoints: null,
      withheld: "no direction is known: no better than the averages",
    });
  });

  it("is nothing at all when the percentages are not known to be true", () => {
    for (const direction of [pass, fail])
      expect(shownFor(p, 3, fail, direction)).toEqual({
        up: null,
        down: null,
        sideways: null,
        moves: null,
        expectedPoints: null,
        withheld:
          "no percentage is known to be true: no better than the averages",
      });
  });
});
