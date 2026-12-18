import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { averageTrueRange } from "@neelkanth/core";
import { buildPool } from "../odds/pool.js";
import { predictDay } from "./day.js";
import { SIDEWAYS_ATR } from "./outcome.js";
import { recordDays, type RecordedDay } from "./record.js";
import { marketCandles, TEST_SYMBOL } from "./test-support.js";
import { predictWalk } from "./walk.js";

/** Every feature of every candle is worked out: seconds, not milliseconds. */
const SLOW = 240_000;
const breathe = () => new Promise((done) => setImmediate(done));
// Between tests too: vitest gives up on a file that is silent for a minute.
beforeEach(async () => {
  await breathe();
});

/** Three months learned from, three predicted, and July still running. */
const market = {
  seed: 2,
  fromDate: "2026-01-01",
  toDate: "2026-07-10",
  momentum: 0.25,
};
const candles = marketCandles(market);
const poolTo = (planDate: string) => buildPool(candles, { planDate });
const recordTo = (last: string, planDate: string): RecordedDay[] => {
  const pool = poolTo(planDate);
  return recordDays(
    predictWalk(pool, { symbol: TEST_SYMBOL, arms: ["ALL"], through: last }),
    pool,
  );
};

describe("a finished day's record (17.20)", () => {
  let days: RecordedDay[];
  const dayOf = (date: string): RecordedDay => {
    const day = days.find((d) => d.manifest.date === date);
    if (day === undefined) throw new Error(`no record of ${date}`);
    return day;
  };
  beforeAll(() => {
    days = recordTo("2026-07-10", "2099-01-01");
  }, SLOW);

  it("is kept for every session after the months only learned from", () => {
    expect(days[0]?.manifest.date).toBe("2026-04-01");
    expect(days.at(-1)?.manifest.date).toBe("2026-07-10");
    expect(days).toHaveLength(
      poolTo("2099-01-01").sessions.filter((s) => s.date >= "2026-04-01")
        .length,
    );
    expect(dayOf("2026-07-08").manifest.learnedTo).toBe("2026-06-30");
    // 15:25 has nothing after it: 74, 72 and 70 candles to be right about.
    expect(dayOf("2026-07-08").result.candles.map((c) => c.length)).toEqual([
      74, 72, 70,
    ]);
  });

  it(
    "holds the prediction the day itself would have been given (D1)",
    async () => {
      await breathe();
      const date = "2026-07-08";
      const pool = poolTo(date);
      const walk = predictWalk(pool, {
        symbol: TEST_SYMBOL,
        arms: ["ALL"],
        through: date,
      });
      await breathe();
      const day = predictDay({
        date,
        pool,
        walk,
        day: candles.slice(-3 * 75, -2 * 75),
      });
      const recorded = dayOf(date);
      for (const [h, horizon] of ([1, 3, 5] as const).entries())
        for (const [bar, row] of (recorded.result.candles[h] ?? []).entries())
          expect({ up: row.up, down: row.down }).toEqual(
            (({ up, down }) => ({ up, down }))(
              day.rows[bar]?.horizons.find((x) => x.horizon === horizon)
                ?.model ?? { up: NaN, down: NaN },
            ),
          );
    },
    SLOW,
  );

  it(
    "is the same whatever came after, and whenever it is made (D2, D6)",
    async () => {
      await breathe();
      const then = recordTo("2026-06-10", "2026-06-11");
      expect(then.at(-1)?.manifest.date).toBe("2026-06-10");
      for (const day of then)
        expect(day.fingerprint).toBe(dayOf(day.manifest.date).fingerprint);
    },
    SLOW,
  );

  it("is unproven until the months before it have proven it (D2, D3)", () => {
    const april = dayOf("2026-04-15").result;
    expect(april.standings.map((s) => s.proven)).toEqual([false, false, false]);
    expect(april.standings[0]?.why).toMatch(/0 sessions graded, 60 needed/);
    expect(april.candles.flat().every((c) => c.chance === null)).toBe(true);

    // April to June together are 65 sessions, and the effect is strong.
    const july = dayOf("2026-07-08").result;
    expect(july.standings[0]).toMatchObject({ proven: true, why: null });
    for (const c of july.candles[0] ?? [])
      expect(c.chance).toBe(c.side === "UP" ? c.up : c.down);
  });

  it("is right, wrong or flat by the candles themselves (D4, D5)", () => {
    const pool = poolTo("2099-01-01");
    const atrs = averageTrueRange(pool.sessions.flatMap((s) => s.bars));
    const s = pool.sessions.findIndex((x) => x.date === "2026-07-08");
    const bars = pool.sessions[s]?.bars ?? [];
    const { candles: kept, standings } = dayOf("2026-07-08").result;
    for (const [h, horizon] of [1, 3, 5].entries()) {
      const count = {
        RIGHT: 0,
        WRONG: 0,
        FLAT: 0,
        NOT_GRADED: 0,
        WAITING: 0,
      };
      for (const [bar, c] of (kept[h] ?? []).entries()) {
        const made = bars[bar];
        const about = bars[bar + horizon];
        expect([c.madeTs, c.ts]).toEqual([made?.ts, about?.ts]);
        const atr = atrs[s * 75 + bar] ?? 0;
        const move = (about?.close ?? 0) - (made?.close ?? 0);
        const band = SIDEWAYS_ATR * atr * Math.sqrt(horizon);
        const expected =
          Math.abs(move) <= band
            ? "FLAT"
            : move > 0 === (c.side === "UP")
              ? "RIGHT"
              : "WRONG";
        expect(c.result).toBe(expected);
        expect(c.points).toBeCloseTo(move, 1);
        expect(c.side).toBe(c.up >= c.down ? "UP" : "DOWN");
        // The candle drawn starts at that close and goes the predicted way,
        // further than the band: it draws a move, not a flat line.
        expect(c.from).toBeCloseTo(made?.close ?? 0, 2);
        expect((c.to - c.from) * (c.side === "UP" ? 1 : -1)).toBeGreaterThan(
          band,
        );
        count[c.result] += 1;
      }
      // A finished day waits on nothing (17.22).
      expect(count.WAITING).toBe(0);
      expect(standings[h]?.tally).toEqual({
        predicted: kept[h]?.length,
        right: count.RIGHT,
        wrong: count.WRONG,
        flat: count.FLAT,
        notGraded: 0,
      });
    }
  });
});
