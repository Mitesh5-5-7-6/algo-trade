/**
 * PLAN.md 14.33 — the ₹20,000 week (operator decisions 2026-11-30: "real mode
 * has only 20k"). A dry run unless --apply. Run AFTER apply-payoff-fix.mts
 * --apply, so the Open-Drive experiments it creates are adjusted too.
 *
 *   node --env-file=../../.env.local scripts/apply-20k-week.mts --dns=1.1.1.1            # show
 *   node --env-file=../../.env.local scripts/apply-20k-week.mts --dns=1.1.1.1 --apply    # write
 *
 * - Paper capital ₹20,000, shared by every strategy: each strategy's own
 *   `allocatedCapital` is removed, so together they can never commit more
 *   than the account (the exposure limit is 1 × capital).
 * - Daily loss ₹2,000; ₹20,000 the most one trade may commit.
 * - NIFTY option strategies only. A BANK NIFTY lot (~₹39,000) and one unit of
 *   an index (₹26,000–64,000) do not fit ₹20,000, so the BANK NIFTY strategies
 *   and the four index-holding ones (the two Phase 14 test subjects and the
 *   two ORB strategies) are switched off. Open positions are not touched.
 * - Open positions at once: unchanged — as many as fit ₹20,000.
 *
 * Prints what it changes and the values to restore. Takes effect when the
 * API next starts. Refuses any database but the paper one.
 */
import dns from "node:dns";
import { MongoClient } from "mongodb";
import { SettingsRepository, StrategiesRepository } from "@neelkanth/db";

const CAPITAL = 20_000;
const DAILY_LOSS = 2_000;
const NIFTY = "NSE:NIFTY50-INDEX";
/** Strategies that buy an option on the index — never the index itself. */
const OPTION_TYPES = new Set([
  "INDEX_OPTION_MOMENTUM",
  "INDEX_OPTION_FLOW_BREAKOUT",
  "INDEX_OPTION_SENTIMENT_FADE",
  "INDEX_OPTION_PCR_OI",
  "OPTION_MOMENTUM_SCALPER",
  "OPEN_DRIVE",
]);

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
      `refusing ${db.databaseName}: the ₹20k week is for the paper database`,
    );
  const settingsRepo = new SettingsRepository(db);
  const strategiesRepo = new StrategiesRepository(db);
  const collection = db.collection("strategies");
  console.log(APPLY ? "APPLYING" : "DRY RUN (add --apply to write)");

  const settings = await settingsRepo.getGlobal();
  const limits = {
    ...settings.globalRiskLimits,
    maxDailyLoss: DAILY_LOSS,
    maxCapitalPerTrade: CAPITAL,
    fnoMaxCapitalPerTrade: CAPITAL,
  };
  console.log(
    `\nSettings: capital ₹${String(settings.capitalAllocation)} → ₹${String(CAPITAL)};` +
      ` daily loss ₹${String(settings.globalRiskLimits.maxDailyLoss)} → ₹${String(DAILY_LOSS)};` +
      ` per trade ₹${String(settings.globalRiskLimits.maxCapitalPerTrade)} → ₹${String(CAPITAL)};` +
      ` open positions ${String(settings.globalRiskLimits.maxOpenPositions)} (unchanged)`,
  );

  const all = await collection
    .find({ status: { $ne: "deleted" } }, { projection: { _id: 0 } })
    .toArray();
  const undo: Array<Record<string, unknown>> = [];
  console.log("\nStrategies:");
  for (const s of all) {
    const symbols = (s["symbols"] as string[] | undefined) ?? [];
    const keep =
      OPTION_TYPES.has(String(s["type"])) &&
      symbols.length === 1 &&
      symbols[0] === NIFTY;
    const was = s["enabled"] === true;
    const capital = s["allocatedCapital"] as number | undefined;
    console.log(
      `  ${keep ? "ON " : "OFF"} ${String(s["name"])}` +
        `${was === keep ? "" : `  (was ${was ? "on" : "off"})`}` +
        `${capital === undefined ? "" : `  — own ₹${String(capital)} removed, shares ₹${String(CAPITAL)}`}`,
    );
    undo.push({
      strategyId: s["strategyId"],
      enabled: was,
      allocatedCapital: capital ?? null,
    });
    if (APPLY) {
      await collection.updateOne(
        { strategyId: s["strategyId"] },
        {
          $set: { enabled: keep, updatedAt: Date.now() },
          $unset: { allocatedCapital: "" },
        },
      );
      // Read back through the schema: a record the runtime could not parse
      // would stop it enabling anything at boot.
      if ((await strategiesRepo.findById(String(s["strategyId"]))) === null)
        throw new Error(`strategy ${String(s["strategyId"])} vanished`);
    }
  }

  if (APPLY) {
    await settingsRepo.updateGlobal({
      capitalAllocation: CAPITAL,
      globalRiskLimits: limits,
    });
    console.log(
      "\nApplied. Restart the API before the open for it to take effect.",
    );
  }
  console.log(
    "\nTo restore the previous values:\n" +
      JSON.stringify(
        {
          capitalAllocation: settings.capitalAllocation,
          globalRiskLimits: settings.globalRiskLimits,
          strategies: undo,
        },
        null,
        2,
      ),
  );
} finally {
  await client.close();
}
