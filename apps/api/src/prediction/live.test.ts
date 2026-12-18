import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { istDayStart, type PredictedCandle } from "@neelkanth/core";
import { buildPool } from "../odds/pool.js";
import { sessionFeatures } from "./features.js";
import { predictLive, prepareLive, type LiveModels } from "./live.js";
import { recordDays } from "./record.js";
import { marketCandles, TEST_SYMBOL } from "./test-support.js";
import { predictWalk } from "./walk.js";

/** A walk over half a year, twice: most of a minute. */
const SLOW = 240_000;
const breathe = () => new Promise((done) => setImmediate(done));
// Between tests too: vitest gives up on a file that is silent for a minute.
beforeEach(async () => {
  await breathe();
});

const DATE = "2026-07-10";
const candles = marketCandles({
  seed: 2,
  fromDate: "2026-01-01",
  toDate: DATE,
  momentum: 0.25,
});
const before = buildPool(candles, { planDate: DATE });
const today = candles.filter((b) => b.ts >= istDayStart(DATE));
const BELL = istDayStart(DATE) + 555 * 60_000;
const STEP = 300_000;
const AFTER_CLOSE = istDayStart(DATE) + 16 * 3_600_000;

describe("today's predicted candles (17.22)", () => {
  let models: LiveModels;
  beforeAll(() => {
    models = prepareLive(before, TEST_SYMBOL, DATE);
  }, SLOW);

  it(
    "are, once the day is over, what record keeps for it (D1)",
    () => {
      const whole = buildPool(candles, { planDate: "2099-01-01" });
      const kept = recordDays(
        predictWalk(whole, {
          symbol: TEST_SYMBOL,
          arms: ["ALL"],
          through: DATE,
        }),
        whole,
      ).find((d) => d.manifest.date === DATE);
      if (kept === undefined) throw new Error(`no record of ${DATE}`);
      const live = predictLive(models, before, today, AFTER_CLOSE);

      expect(live.day.learnedTo).toBe(kept.manifest.learnedTo);
      expect(live.day.bars).toHaveLength(75);
      expect(live.asOf).toBe(BELL + 75 * STEP);
      live.day.horizons.forEach((h, i) => {
        const standing = kept.result.standings[i];
        expect({ ...h, candles: undefined }).toEqual({
          ...standing,
          candles: undefined,
        });
        // As the page is sent a kept day: no percentage while unproven.
        const shown = (kept.result.candles[i] ?? []).map(
          (c): PredictedCandle => ({
            madeTs: c.madeTs,
            ts: c.ts,
            side: c.side,
            from: c.from,
            to: c.to,
            chance: h.proven ? c.chance : null,
            result: c.result,
            points: c.points,
          }),
        );
        expect(h.candles).toEqual(shown);
      });
    },
    SLOW,
  );

  it("predict at each closed candle, and wait on the ones not closed (D5)", () => {
    // 20 candles closed; the 21st is stored, forming.
    const now = BELL + 20 * STEP + 60_000;
    const running = predictLive(models, before, today.slice(0, 21), now);
    const over = predictLive(models, before, today, AFTER_CLOSE);
    expect(running.day.bars).toHaveLength(20);
    expect(running.asOf).toBe(BELL + 20 * STEP);

    running.day.horizons.forEach((h, i) => {
      const waiting = h.candles.filter((c) => c.result === "WAITING");
      // The last `horizon` predictions are about candles still to come.
      expect(waiting.map((c) => c.madeTs)).toEqual(
        Array.from(
          { length: h.horizon },
          (_, k) => BELL + (20 - h.horizon + k) * STEP,
        ),
      );
      for (const c of waiting) {
        expect(c.ts).toBe(c.madeTs + h.horizon * STEP);
        expect(c.points).toBeNull();
      }
      expect(h.tally.predicted).toBe(h.candles.length - waiting.length);

      // What later candles brought changes no prediction made before them.
      const later = new Map(
        (over.day.horizons[i]?.candles ?? []).map((c) => [c.madeTs, c]),
      );
      for (const c of h.candles) {
        const then = later.get(c.madeTs);
        expect(then).toBeDefined();
        if (c.result === "WAITING")
          expect({ ...c, result: then?.result, points: then?.points }).toEqual(
            then,
          );
        else expect(c).toEqual(then);
      }
    });
  });

  it("stop at a missing candle, and read none after it", () => {
    const holed = today.filter((_, i) => i !== 10);
    const live = predictLive(models, before, holed, AFTER_CLOSE);
    expect(live.day.bars.map((b) => b.ts)).toEqual(
      today.slice(0, 10).map((b) => b.ts),
    );
  });

  it("leave out a candle that was stored while it was forming", () => {
    const now = BELL + 30 * STEP + 30_000;
    // Bar 29 closed at `now - 30 s`, but was stored ten seconds into it.
    const early = today
      .slice(0, 30)
      .map((b, i) => (i === 29 ? { ...b, ingestedAt: b.ts + 10_000 } : b));
    expect(predictLive(models, before, early, now).day.bars).toHaveLength(29);
  });

  it("have nothing to say before the first candle closes", () => {
    const live = predictLive(models, before, today.slice(0, 1), BELL + 60_000);
    expect(live.asOf).toBeNull();
    expect(live.day.bars).toEqual([]);
    for (const h of live.day.horizons) expect(h.candles).toEqual([]);
  });

  it("refuse sessions other than the ones the models were fitted on", () => {
    const fewer = buildPool(candles.slice(75), { planDate: DATE });
    expect(() => predictLive(models, fewer, today, AFTER_CLOSE)).toThrow(
      /not the ones the day's models were fitted on/,
    );
  });

  it("refuse to fit on a pool that already holds the day", () => {
    const whole = buildPool(candles, { planDate: "2099-01-01" });
    expect(() => prepareLive(whole, TEST_SYMBOL, DATE)).toThrow(
      /not only days before/,
    );
  });
});

describe("today's features (17.22 D3)", () => {
  it("are, read for today alone, the ones the whole run makes", () => {
    const sessions = [
      ...before.sessions.slice(-30),
      { date: DATE, bars: today.slice(0, 40) },
    ];
    const whole = sessionFeatures(sessions);
    const alone = sessionFeatures(sessions, { rowsFrom: sessions.length - 1 });
    expect(alone.at(-1)).toEqual(whole.at(-1));
    expect(alone.at(-1)?.rows.filter((r) => r !== null)).toHaveLength(40);
    for (const s of alone.slice(0, -1)) expect(s.rows).toEqual([]);
  });
});
