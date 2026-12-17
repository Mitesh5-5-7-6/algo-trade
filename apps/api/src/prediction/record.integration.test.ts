import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  COLLECTIONS,
  ensureIndexes,
  type MongoConnection,
} from "@neelkanth/db";
import { tallyOf, type PredictionResult } from "@neelkanth/core";
import { seedCandles } from "../test-support/candles.js";
import {
  closeProbe,
  probeMongo,
  type MongoProbe,
} from "../test-support/infra.js";
import {
  keepDays,
  predictionDay,
  predictionReport,
  RECORD_VERSION,
  type RecordedCandle,
  type RecordedDay,
} from "./record.js";
import { marketCandles, TEST_SYMBOL } from "./test-support.js";

/** Task 17.20 D3, D5, D6: kept once, counted, and no unproven percentage out. */

const MONGO_URI =
  process.env["MONGO_URI"] ?? "mongodb://localhost:27017/placeholder";
let probe: MongoProbe | undefined;
let connection: MongoConnection;

beforeAll(async () => {
  probe = await probeMongo(
    MONGO_URI,
    "neelkanth_it_prediction_record",
    "prediction record",
  );
  if (!probe.reachable) return;
  connection = probe.connection;
  await connection.db.dropDatabase();
  await ensureIndexes(connection.db);
}, 60_000);
beforeEach(async (context) => {
  if (probe?.reachable !== true) {
    context.skip();
    return;
  }
  for (const name of [COLLECTIONS.strategyExperiments, COLLECTIONS.candles])
    await connection.db.collection(name).deleteMany({});
});
afterAll(async () => {
  await closeProbe(probe);
});

const DATE = "2026-07-08";
const bars = marketCandles({ seed: 1, fromDate: DATE, toDate: DATE });

const recorded = (
  date: string,
  results: PredictionResult[],
  proven = false,
  fingerprint = "a".repeat(64),
): RecordedDay => {
  const candles = results.map((result, i): RecordedCandle => ({
    madeTs: bars[i]?.ts ?? 0,
    ts: bars[i + 1]?.ts ?? 0,
    side: "UP",
    from: 100,
    to: 110,
    // Set even on the unproven, to see that it cannot get out.
    chance: 0.61,
    result,
    points: 5,
    up: 0.61,
    down: 0.2,
  }));
  return {
    manifest: {
      symbol: TEST_SYMBOL,
      date,
      version: RECORD_VERSION,
      learnedTo: "2026-06-30",
      sealed: "b".repeat(64),
    },
    result: {
      standings: ([1, 3] as const).map((horizon) => ({
        horizon,
        proven,
        why: proven ? null : "no direction is known",
        tally: tallyOf(candles),
      })),
      candles: [candles, candles],
    },
    fingerprint,
  };
};

describe("the record in the research database (17.20)", () => {
  it("keeps a day once, and says when it would now differ", async () => {
    const first = recorded(DATE, ["RIGHT", "WRONG"]);
    expect(await keepDays(connection.db, [first], 1)).toEqual({
      added: [DATE],
      same: [],
      different: [],
    });
    expect((await keepDays(connection.db, [first], 2)).same).toEqual([DATE]);
    const changed = recorded(DATE, ["RIGHT", "RIGHT"], false, "c".repeat(64));
    expect((await keepDays(connection.db, [changed], 3)).different).toEqual([
      DATE,
    ]);
    const docs = await connection.db
      .collection(COLLECTIONS.strategyExperiments)
      .find({})
      .toArray();
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({
      kind: "CANDLE_PREDICTIONS",
      createdAt: 1,
      fingerprint: first.fingerprint,
      result: { standings: [{ tally: { right: 1, wrong: 1 } }, {}] },
    });
  });

  it("counts every kept day, newest first, and what a coin would do", async () => {
    const other = recorded("2026-07-09", ["RIGHT"]);
    other.manifest.version = "w0.f0.m0.r0";
    const elsewhere = recorded("2026-07-09", ["RIGHT"]);
    elsewhere.manifest.symbol = "NSE:NIFTYBANK-INDEX";
    await keepDays(
      connection.db,
      [
        recorded("2026-07-06", ["RIGHT", "RIGHT", "WRONG", "FLAT"]),
        recorded("2026-07-07", ["RIGHT", "NOT_GRADED"], true),
        elsewhere,
      ],
      1,
    );
    // One made by another version is another engine's: not counted here.
    await connection.db.collection(COLLECTIONS.strategyExperiments).insertOne({
      experimentId: "older",
      kind: "CANDLE_PREDICTIONS",
      createdAt: 1,
      fingerprint: other.fingerprint,
      manifest: other.manifest,
      result: other.result,
    });

    const report = await predictionReport(connection.db, TEST_SYMBOL);
    expect(report.days.map((d) => d.date)).toEqual([
      "2026-07-07",
      "2026-07-06",
    ]);
    expect(report.totals[0]).toEqual({
      horizon: 1,
      proven: true,
      why: null,
      tally: { predicted: 6, right: 3, wrong: 1, flat: 1, notGraded: 1 },
      // Three or four heads of four: 5 in 16.
      coin: expect.closeTo(5 / 16, 10) as number,
    });
    expect(report.totals[1]).toMatchObject({ horizon: 3, coin: null });
    expect(JSON.stringify(report)).not.toContain("0.61");
  });

  it("gives a day's candles, with a percentage only where proven", async () => {
    await seedCandles(connection.db, bars);
    await keepDays(
      connection.db,
      [
        recorded(DATE, ["RIGHT", "WRONG"]),
        recorded("2026-07-09", ["RIGHT"], true),
      ],
      1,
    );
    const day = await predictionDay(connection.db, TEST_SYMBOL, DATE);
    expect(day?.bars).toHaveLength(75);
    expect(day?.bars[0]).toEqual({
      ts: bars[0]?.ts,
      open: bars[0]?.open,
      high: bars[0]?.high,
      low: bars[0]?.low,
      close: bars[0]?.close,
    });
    expect(day?.horizons[0]?.candles).toHaveLength(2);
    expect(day?.horizons[0]?.candles[0]).toEqual({
      madeTs: bars[0]?.ts,
      ts: bars[1]?.ts,
      side: "UP",
      from: 100,
      to: 110,
      chance: null,
      result: "RIGHT",
      points: 5,
    });
    expect(JSON.stringify(day)).not.toContain("0.61");

    const proven = await predictionDay(
      connection.db,
      TEST_SYMBOL,
      "2026-07-09",
    );
    expect(proven?.horizons[0]?.candles[0]?.chance).toBe(0.61);
    expect(
      await predictionDay(connection.db, TEST_SYMBOL, "2026-07-10"),
    ).toBeNull();
  });

  it("has nothing to report before anything is kept", async () => {
    expect(await predictionReport(connection.db, TEST_SYMBOL)).toEqual({
      symbol: TEST_SYMBOL,
      days: [],
      totals: [],
    });
  });
});
