/**
 * PLAN.md 17.21 — support and resistance as zones: whether a zone price has
 * tested three times or more, and been thrown back from hard, holds better
 * than a single swing and than a made-up zone, and whether it pays an option
 * buyer after costs. The rules are `src/learning/zone-lab.ts`, each number
 * fixed before a stored candle was read:
 * docs/superpowers/specs/2026-12-17-zone-test-design.md.
 *
 *   pnpm --filter @neelkanth/api build
 *   node --env-file=../../.env.local scripts/zone-lab.mts
 *     [--before=YYYY-MM-DD] [--db=neelkanth_research] [--dns=1.1.1.1] [--json]
 *
 * Three ways of finding turns: SWINGS, which the verdict is on; SAVGOL, the
 * filter of the video the test came from, used only once each turn can be
 * known; and SAVGOL_PEEK, the same as it looks on a finished chart, which no
 * one can trade and which shows what looking ahead fakes.
 *
 * Reads only, `candles` of the research database or a scratch one; any other
 * is refused before anything connects. Nothing in the order path reads it.
 */
import dns from "node:dns";
import { MongoClient } from "mongodb";
import { istDateKey, istDayStart } from "@neelkanth/core";
import { sessionsOf, type Bar } from "../dist/learning/history-signals.js";
import {
  runZoneLab,
  ZONE_LAB,
  zoneVerdict,
  type Detector,
  type PeriodResult,
} from "../dist/learning/zone-lab.js";
import {
  databaseNameOf,
  researchDatabaseProblem,
} from "../dist/research-api/environment.js";

const args = new Map(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith("--"))
    .map((a) => {
      const [k, v] = a.slice(2).split("=");
      return [k, v ?? "true"] as const;
    }),
);
const INDEX = {
  NIFTY: "NSE:NIFTY50-INDEX",
  BANKNIFTY: "NSE:NIFTYBANK-INDEX",
} as const;
const DETECTORS: ReadonlyArray<[Detector, string]> = [
  ["SWINGS", "zones of confirmed swings: the verdict is on these"],
  ["SAVGOL", "the video's filter, each turn used only once it can be known"],
  ["SAVGOL_PEEK", "the video's filter looking ahead: NOT TRADABLE"],
];

const pct = (x: number | null): string =>
  x === null ? "—" : `${(100 * x).toFixed(1)}%`;

function print(name: string, results: readonly PeriodResult[]): void {
  for (const r of results) {
    console.log(
      `\n${name}, ${r.period} months: ${String(r.sessions)} sessions, ${r.from} to ${r.to}`,
    );
    console.log(
      "  zones                           came to   bounced   made-up zones      p   over single      p",
    );
    for (const x of r.reactions) {
      const label = {
        SINGLE: "a single swing",
        TESTED: `tested ${String(ZONE_LAB.minTests)} times or more`,
        STRONG: "  and thrown back hard",
      }[x.group];
      console.log(
        `  ${label.padEnd(28)} ${String(x.events).padStart(10)} ${pct(x.rate).padStart(9)} ${pct(x.madeUp).padStart(15)} ${x.pMadeUp.toFixed(3).padStart(6)} ${(x.overSingle === null ? "—" : `${(100 * x.overSingle).toFixed(1)}pp`).padStart(13)} ${(x.overSingle === null ? "—" : x.pSingle.toFixed(3)).padStart(6)}`,
      );
    }
    console.log(
      "  trades at strong zones    trades    won   target first   stop first     PF   % a trade   deepest fall      p",
    );
    for (const t of r.trades) {
      const of = (n: number) => pct(t.trades === 0 ? null : n / t.trades);
      console.log(
        `  ${t.rule.padEnd(24)} ${String(t.trades).padStart(7)} ${of(t.won).padStart(6)} ${of(t.targetFirst).padStart(14)} ${of(t.stopFirst).padStart(12)} ${(t.profitFactor === null ? "—" : t.profitFactor.toFixed(2)).padStart(6)} ${t.expectancy.toFixed(3).padStart(11)} ${`${t.drawdown.toFixed(2)}%`.padStart(14)} ${t.p.toFixed(3).padStart(6)}`,
      );
    }
    console.log(
      `  ${String(r.breaks)} breaks, ${pct(r.breaks === 0 ? null : r.failedBreaks / r.breaks)} closed back within half an hour`,
    );
    console.log(
      `  bounced by how the day ended: ${r.byDay.map((d) => `${d.kind} ${pct(d.rate)} (${String(d.sessions)} days)`).join(", ")}`,
    );
  }
}

async function main(): Promise<void> {
  const uri = process.env["MONGO_URI"] ?? "";
  const database = args.get("db") ?? databaseNameOf(uri);
  const problem = researchDatabaseProblem(database);
  if (problem !== null) throw new Error(problem);
  const before = args.get("before") ?? istDateKey(Date.now());
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(before) ||
    istDateKey(istDayStart(before)) !== before
  )
    throw new Error(`--before is an IST date, YYYY-MM-DD; got "${before}"`);
  const servers = args.get("dns");
  if (servers !== undefined) dns.setServers(servers.split(","));

  const client = new MongoClient(uri);
  await client.connect();
  try {
    const sessions = new Map<string, ReturnType<typeof sessionsOf>>();
    for (const [name, symbol] of Object.entries(INDEX)) {
      const bars = await client
        .db(database)
        .collection<Bar>("candles")
        .find(
          { symbol, interval: "5m", ts: { $lt: istDayStart(before) } },
          { projection: { _id: 0, ts: 1, open: 1, high: 1, low: 1, close: 1 } },
        )
        .toArray();
      const days = sessionsOf(bars);
      if (days.length <= ZONE_LAB.warmupSessions * 2)
        throw new Error(
          `${database} holds ${String(days.length)} sessions of ${symbol} before ${before}: too few to test`,
        );
      sessions.set(name, days);
    }
    console.log(
      `${database}, sessions before ${before}. Bounced: 0.15% back before 0.15% through. Costs and decay included in every trade.`,
    );
    const kept: Record<string, unknown> = {};
    for (const [detector, what] of DETECTORS) {
      console.log(`\n=== ${detector}: ${what}`);
      const results = new Map(
        [...sessions].map(([name, days]) => [name, runZoneLab(days, detector)]),
      );
      for (const [name, r] of results) print(name, r);
      const verdict = zoneVerdict(results);
      kept[detector] = { results: Object.fromEntries(results), verdict };
      if (detector !== "SWINGS") continue;
      console.log(
        `\nVERDICT: ${verdict.pass ? "PASS — earns a forward test on new days, nothing more" : "FAIL"}`,
      );
      const yes = (is: boolean): string => (is ? "yes" : "NO");
      console.log(
        `  holds better than made-up zones: ${yes(verdict.holds)}; better than a single swing: ${yes(verdict.adds)}; makes money after costs: ${yes(verdict.pays)}`,
      );
      for (const f of verdict.failures) console.log(`  ${f}`);
    }
    if (args.has("json")) console.log(JSON.stringify(kept));
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
