import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { OptionChainSnapshot } from "@neelkanth/core";
import {
  closeProbe,
  probeMongo,
  type MongoProbe,
} from "./test-support/infra.js";
import {
  OptionChainSnapshotsRepository,
  type MongoConnection,
} from "./index.js";

/** The 14.23 archive against REAL MongoDB, and what 14.43 reads from it. */
const MONGO_URI =
  process.env["MONGO_URI"] ?? "mongodb://localhost:27017/neelkanth_chain_test";

let probe: MongoProbe | undefined;
let connection: MongoConnection;

beforeAll(async () => {
  probe = await probeMongo(
    MONGO_URI,
    "neelkanth_it_option_chain",
    "packages/db/src/option-chain-snapshots-repository.integration.test.ts",
  );
  if (!probe.reachable) return;
  connection = probe.connection;
  await connection.db.dropDatabase();
  await new OptionChainSnapshotsRepository(connection.db).ensureIndexes();
});

beforeEach(async (ctx) => {
  if (probe?.reachable !== true) {
    ctx.skip();
    return;
  }
  await connection.db.collection("option_chain_snapshots").deleteMany({});
});

afterAll(async () => {
  await closeProbe(probe);
});

const snap = (underlying: string, asOf: number): OptionChainSnapshot => ({
  underlying,
  expiry: 2_000_000,
  asOf,
  spot: 25_600,
  rows: [
    {
      strike: 25_600,
      callOI: 1,
      putOI: 1,
      callChangeOI: 0,
      putChangeOI: 0,
      callLtp: 120,
      putLtp: 110,
    },
  ],
});

describe("OptionChainSnapshotsRepository", () => {
  it("keeps one snapshot per underlying and instant, and reads a range oldest first", async () => {
    const repo = new OptionChainSnapshotsRepository(connection.db);
    expect(await repo.insert(snap("NIFTY", 300))).toBe(true);
    expect(await repo.insert(snap("NIFTY", 300))).toBe(false);
    await repo.insert(snap("NIFTY", 100));
    await repo.insert(snap("BANKNIFTY", 200));
    const range = await repo.findRange("NIFTY", 0, 1_000);
    expect(range.map((s) => s.asOf)).toEqual([100, 300]);
  });

  it("names the instant of an underlying's latest snapshot (PLAN.md 14.43)", async () => {
    const repo = new OptionChainSnapshotsRepository(connection.db);
    expect(await repo.latestAsOf("NIFTY")).toBeNull();
    await repo.insert(snap("NIFTY", 100));
    await repo.insert(snap("NIFTY", 500));
    await repo.insert(snap("BANKNIFTY", 900));
    expect(await repo.latestAsOf("NIFTY")).toBe(500);
  });
});
