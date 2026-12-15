/**
 * PLAN.md 14.48.7 — the acceptance's parity check: one session's decisions by
 * the paper strategy on Render against the PC run's of the same day, candle
 * by candle (design 2026-12-15 D6). Reads only.
 *
 *   pnpm --filter @neelkanth/api build
 *   node --env-file=../../.env.local scripts/virtual-book-parity.mts --date=2026-12-16 --dns=1.1.1.1
 *
 * The paper strategy's signals from the paper database (--paper-db, default
 * neelkanth_paper), the PC run's from the research database (--research-db,
 * default neelkanth_research); both on the cluster MONGO_URI names. A
 * scratch neelkanth_it_* / neelkanth_ci_* database is allowed for either.
 *
 * Each candle and side is SAME, or names the step the two parted at: the
 * plan (the live bar and FYERS's history bar differed), the odds, or the
 * rule. Exits 1 when the rule answered otherwise on the same plan and odds
 * — a defect — or when the paper strategy has no decisions for the day.
 */
import dns from "node:dns";
import { MongoClient } from "mongodb";
import { istDayStart, SignalSchema } from "@neelkanth/core";

const { loadDay } = await import("../dist/virtual-book/store.js");
const { compareDecisions, paperDecisionOf } = await import(
  "../dist/virtual-book/paper-compare.js"
);

const args = new Map(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith("--"))
    .map((a) => {
      const eq = a.indexOf("=");
      return eq === -1
        ? ([a.slice(2), "true"] as const)
        : ([a.slice(2, eq), a.slice(eq + 1)] as const);
    }),
);
const dnsArg = args.get("dns");
if (dnsArg !== undefined) dns.setServers(dnsArg.split(","));

const date = args.get("date") ?? "";
if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
  throw new Error("usage: virtual-book-parity.mts --date=YYYY-MM-DD");

const uri = process.env["MONGO_URI"];
if (!uri) throw new Error("MONGO_URI is not set");
const SCRATCH = /^neelkanth_(it|ci)_.+$/;
const paperName = args.get("paper-db") ?? "neelkanth_paper";
const researchName = args.get("research-db") ?? "neelkanth_research";
if (paperName !== "neelkanth_paper" && !SCRATCH.test(paperName))
  throw new Error(`refusing paper database "${paperName}"`);
if (researchName !== "neelkanth_research" && !SCRATCH.test(researchName))
  throw new Error(`refusing research database "${researchName}"`);

const client = new MongoClient(uri);
await client.connect();
try {
  const paperDb = client.db(paperName);
  const researchDb = client.db(researchName);

  // The book's strategies, deleted ones too: their signals are the day's.
  const sideOf = new Map<string, "CE" | "PE">();
  for (const s of await paperDb
    .collection("strategies")
    .find({ type: "VIRTUAL_BOOK" }, { projection: { _id: 0, strategyId: 1, params: 1 } })
    .toArray()) {
    const side = (s["params"] as { side?: unknown } | undefined)?.side;
    if (side === "CE" || side === "PE") sideOf.set(String(s["strategyId"]), side);
  }
  if (sideOf.size === 0)
    throw new Error(`no VIRTUAL_BOOK strategy in ${paperName}`);

  const from = istDayStart(date);
  const stored = await paperDb
    .collection("signals")
    .find(
      { strategyId: { $in: [...sideOf.keys()] }, ts: { $gte: from, $lt: from + 86_400_000 } },
      // A HOLD is kept 30 days (plan/07 §4): check within the month.
      { projection: { _id: 0, expireAt: 0 } },
    )
    .sort({ ts: 1 })
    .toArray();
  const paper = stored.map((doc) => {
    const signal = SignalSchema.parse(doc);
    return paperDecisionOf(signal, sideOf.get(signal.strategyId) ?? "PE");
  });
  const { signals: pc } = await loadDay(researchDb, date);

  console.log(
    `${date}: ${String(paper.length)} paper decisions (${paperName}), ${String(pc.length)} PC decisions (${researchName})`,
  );
  const { rows, counts } = compareDecisions(pc, paper);
  console.log(JSON.stringify(counts));
  for (const r of rows) {
    if (r.verdict === "SAME") continue;
    const pcText =
      r.pc === null
        ? "—"
        : `${r.pc.buys ? "buys" : "passes"} entry ${String(r.pc.entry)} stop ${String(r.pc.stop)} T2 ${String(r.pc.t2)} odds ${(r.pc.share * 100).toFixed(2)}%`;
    const paperText =
      r.paper === null
        ? "—"
        : r.paper.plan === null
          ? r.paper.reason
          : `${r.paper.plan.bookBuys ? "buys" : "passes"} entry ${String(r.paper.plan.entry)} stop ${String(r.paper.plan.stop)} T2 ${String(r.paper.plan.t2)} odds ${(r.paper.plan.share * 100).toFixed(2)}%`;
    console.log(`${r.candle} ${r.side} ${r.verdict}\n  PC:    ${pcText}\n  paper: ${paperText}`);
  }

  const failed = paper.length === 0 || counts.DECISION_DIFFERS > 0;
  console.log(
    failed
      ? "\nNOT ACCEPTED: " +
          (paper.length === 0
            ? "the paper strategy recorded no decisions for the day."
            : `${String(counts.DECISION_DIFFERS)} candle(s) where the same plan and odds were answered otherwise.`)
      : "\nNo candle where the same plan and odds were answered otherwise.",
  );
  process.exitCode = failed ? 1 : 0;
} finally {
  await client.close();
}
