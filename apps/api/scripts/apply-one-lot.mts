/**
 * PLAN.md 14.37 — one lot a trade, and only the NIFTY option strategies on
 * (operator decisions 2026-12-02, after one 2-lot stop cost ₹4,415 — more
 * than twice the ₹2,000 daily limit). A dry run unless --apply.
 *
 *   node --env-file=../../.env.local scripts/apply-one-lot.mts --dns=1.1.1.1            # show
 *   node --env-file=../../.env.local scripts/apply-one-lot.mts --dns=1.1.1.1 --apply    # write
 *
 * - `fnoMaxLotsPerTrade` 1. Capital and every other limit are left as they are.
 * - Strategies: on only those that buy an option on NIFTY (the five NIFTY
 *   option strategies and NIFTY Open-Drive); the BANK NIFTY ones (a lot costs
 *   more than the account) and the index-holding ones off. Open positions are
 *   not touched.
 *
 * Prints the values to restore. Takes effect when the API next starts.
 * Refuses any database but the paper one.
 */
import dns from "node:dns";
import { MongoClient } from "mongodb";
import { SettingsRepository, StrategiesRepository } from "@neelkanth/db";

const NIFTY = "NSE:NIFTY50-INDEX";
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
      `refusing ${db.databaseName}: this is for the paper database`,
    );
  const settingsRepo = new SettingsRepository(db);
  const strategiesRepo = new StrategiesRepository(db);
  console.log(APPLY ? "APPLYING" : "DRY RUN (add --apply to write)");

  const settings = await settingsRepo.getGlobal();
  const before = settings.globalRiskLimits.fnoMaxLotsPerTrade;
  console.log(
    `\nLots per F&O trade: ${String(before ?? "unbounded")} → 1 (capital ₹${String(settings.capitalAllocation)} unchanged)`,
  );

  console.log("\nStrategies:");
  const undo: Array<{ strategyId: string; enabled: boolean }> = [];
  for (const s of await strategiesRepo.findEnabled()) {
    const keep =
      OPTION_TYPES.has(s.type) &&
      s.symbols.length === 1 &&
      s.symbols[0] === NIFTY;
    console.log(
      `  ${keep ? "ON " : "OFF"} ${s.name}${keep ? "" : "  (was on)"}`,
    );
    if (!keep) {
      undo.push({ strategyId: s.strategyId, enabled: true });
      if (APPLY) await strategiesRepo.setEnabled(s.strategyId, false);
    }
  }

  if (APPLY) {
    await settingsRepo.updateGlobal({
      globalRiskLimits: { ...settings.globalRiskLimits, fnoMaxLotsPerTrade: 1 },
    });
    console.log("\nApplied. Takes effect when the API next starts.");
  }
  console.log(
    "\nTo restore:\n" +
      JSON.stringify(
        { fnoMaxLotsPerTrade: before ?? null, strategies: undo },
        null,
        2,
      ),
  );
} finally {
  await client.close();
}
