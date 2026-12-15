/**
 * PLAN.md 14.48.6 — the virtual book's two paper strategies, stored
 * DISABLED (design 2026-12-15 §5). A dry run unless --apply.
 *
 *   node --env-file=../../.env.local scripts/virtual-book-configs.mts --dns=1.1.1.1            # show
 *   node --env-file=../../.env.local scripts/virtual-book-configs.mts --dns=1.1.1.1 --apply    # write
 *
 * One `VIRTUAL_BOOK` config a side, PE and CE, on NSE:NIFTY50-INDEX:
 * - the book's rule decides (`buyRule: BOOK`, D3); the confluence is
 *   recorded beside it on every signal;
 * - held to the `VIRTUAL_BOOK` risk book (D2): ₹40,000 of its own, ₹1,000 a
 *   trade with charges, one lot, one open per side, done for the day after
 *   two losing trades — apart from the 16 and their guards;
 * - out at T2, the stop, or 15:20 (`squareOffAt`), no checkpoint (14.48.5).
 *
 * Stored with `enabled: false`: nothing trades until the operator turns a
 * side on (the Strategies page, or POST /strategies/:id/enable), which takes
 * effect at once. A side already stored is shown and left as it is.
 *
 * Written to the database directly, as the other apply-* scripts, because the
 * dashboard's form sends no `riskBook` or `exitRules`; the API's step-up for a
 * later square-off is the database credential here. Refuses any database but
 * the paper one.
 */
import dns from "node:dns";
import { randomUUID } from "node:crypto";
import { MongoClient } from "mongodb";
import {
  StrategyConfigSchema,
  VIRTUAL_BOOK_RISK,
  type StrategyConfig,
} from "@neelkanth/core";
import { StrategiesRepository } from "@neelkanth/db";
import { VirtualBookParamsSchema } from "@neelkanth/strategies";

const NIFTY = "NSE:NIFTY50-INDEX";
const SIDES = ["PE", "CE"] as const;
/** As the API stamps a strategy made from the dashboard. */
const OPERATOR_ID = "operator";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const dnsArg = args.find((a) => a.startsWith("--dns="));
if (dnsArg !== undefined) dns.setServers(dnsArg.slice(6).split(","));

const client = new MongoClient(process.env["MONGO_URI"] ?? "");
await client.connect();
try {
  const db = client.db();
  if (db.databaseName !== "neelkanth_paper")
    throw new Error(
      `refusing ${db.databaseName}: this is for the paper database`,
    );
  const strategies = new StrategiesRepository(db);
  console.log(APPLY ? "APPLYING" : "DRY RUN (add --apply to write)");

  const stored = (
    await db
      .collection("strategies")
      .find(
        { type: "VIRTUAL_BOOK", status: { $ne: "deleted" } },
        { projection: { _id: 0 } },
      )
      .toArray()
  ).map((doc) => StrategyConfigSchema.parse(doc));

  for (const side of SIDES) {
    const existing = stored.find((c) => c.params["side"] === side);
    if (existing !== undefined) {
      console.log(
        `\n${side}: already stored — ${existing.name} (${existing.strategyId}), ${existing.enabled ? "ENABLED" : "disabled"}, risk book ${existing.riskBook ?? "none"}; left as it is.`,
      );
      continue;
    }
    const now = Date.now();
    // Every param written out, defaults included: a later change of a
    // default must not change what a stored side decides.
    const config: StrategyConfig = StrategyConfigSchema.parse({
      strategyId: `str_${randomUUID()}`,
      ownerId: OPERATOR_ID,
      type: "VIRTUAL_BOOK",
      name: `Virtual book ${side}`,
      params: VirtualBookParamsSchema.parse({ side }),
      symbols: [NIFTY],
      riskBook: VIRTUAL_BOOK_RISK.name,
      exitRules: { squareOffAt: "15:20", checkpoints: false },
      enabled: false,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    console.log(`\n${side}: ${APPLY ? "storing" : "would store"}`);
    console.log(JSON.stringify(config, null, 2));
    if (APPLY) await strategies.create(config);
  }

  console.log(
    `\nThe ${VIRTUAL_BOOK_RISK.name} book: ₹${String(VIRTUAL_BOOK_RISK.capital)}, ₹${String(VIRTUAL_BOOK_RISK.riskPerTrade)} a trade with charges, ${String(VIRTUAL_BOOK_RISK.maxLotsPerTrade)} lot, ${String(VIRTUAL_BOOK_RISK.maxOpenPerStrategy)} open a side, done after ${String(VIRTUAL_BOOK_RISK.maxLosingTradesPerDay)} losing trades.`,
  );
  console.log(
    "Odds come from the research service: RESEARCH_API_URL and RESEARCH_API_TOKEN must be set on the API service, or every candle is recorded `undecided: no odds source`.",
  );
  if (APPLY)
    console.log(
      "\nStored, disabled. Enabling a side puts it in the book and starts it, without a restart.",
    );
} finally {
  await client.close();
}
