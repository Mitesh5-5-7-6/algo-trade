/**
 * PLAN.md 14.43 — skill 5's regime filter tested the way its §4 asks, on the
 * option chain kept every 5 minutes since 14.23. The regime comes from
 * `@neelkanth/core` straddle-regime — the same code the Charts page and the
 * paper runtime read — and the tests from `src/learning/straddle-lab.ts`.
 *
 *   pnpm --filter @neelkanth/api build
 *   node --env-file=../../.env.local scripts/regime-lab.mts --dns=1.1.1.1 [--db=neelkanth_paper] [--min=40]
 *     [--bars-db=A,B]   where the indices' 5m bars are read, merged, the first
 *                       named winning a tie (default: --db). The sessions
 *                       14.44 rebuilt sit in neelkanth_research, whose bars
 *                       end before paper's begin: --bars-db=neelkanth_research,neelkanth_paper
 *
 * Reads only: the snapshots and paper's closed trades of --db, and the
 * indices' 5m bars. No verdict until each index has `--min` sessions.
 * Research only: nothing in the order path reads it.
 */
import dns from "node:dns";
import { MongoClient } from "mongodb";
import {
  OptionChainSnapshotSchema,
  straddleDays,
  type StraddleDay,
} from "@neelkanth/core";
import {
  LAB_MIN_SESSIONS,
  straddleLab,
  type CallStats,
  type LabBar,
} from "../dist/learning/straddle-lab.js";

const args = new Map(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith("--"))
    .map((a) => {
      const [k, v] = a.replace(/^--/, "").split("=");
      return [k, v ?? "true"] as const;
    }),
);
const servers = args.get("dns");
if (servers !== undefined) dns.setServers(servers.split(","));
const DB = args.get("db") ?? "neelkanth_paper";
const MIN = Number(args.get("min") ?? String(LAB_MIN_SESSIONS));
const BARS_DBS = (args.get("bars-db") ?? DB).split(",");

const INDEX: Record<string, string> = {
  NIFTY: "NSE:NIFTY50-INDEX",
  BANKNIFTY: "NSE:NIFTYBANK-INDEX",
};
const IST = 19_800_000;
const dateOf = (ts: number): string =>
  new Date(ts + IST).toISOString().slice(0, 10);

const client = new MongoClient(process.env["MONGO_URI"] ?? "");
await client.connect();
const db = client.db(DB);

const raw = await db
  .collection("option_chain_snapshots")
  .find({}, { projection: { _id: 0 } })
  .toArray();
const days: StraddleDay[] = straddleDays(
  raw.map((doc) => OptionChainSnapshotSchema.parse(doc)),
);
const from = Math.min(...raw.map((d) => Number(d["asOf"])));

const bars = new Map<string, LabBar[]>();
for (const [underlying, symbol] of Object.entries(INDEX)) {
  const seen = new Set<number>();
  const rows = [];
  for (const name of BARS_DBS) {
    const found = await client
      .db(name)
      .collection("candles")
      .find(
        { symbol, interval: "5m", ts: { $gte: from - IST } },
        { projection: { _id: 0, ts: 1, high: 1, low: 1, close: 1 } },
      )
      .toArray();
    for (const r of found) {
      if (seen.has(Number(r["ts"]))) continue;
      seen.add(Number(r["ts"]));
      rows.push(r);
    }
  }
  for (const r of rows) {
    const bar: LabBar = {
      ts: Number(r["ts"]),
      high: Number(r["high"]),
      low: Number(r["low"]),
      close: Number(r["close"]),
    };
    const key = `${underlying}|${dateOf(bar.ts)}`;
    const list = bars.get(key);
    if (list === undefined) bars.set(key, [bar]);
    else list.push(bar);
  }
}

const trades = (
  await db
    .collection("trades")
    .find(
      { status: "CLOSED", entryTime: { $gte: from - IST } },
      { projection: { _id: 0, symbol: 1, entryTime: 1, netPnl: 1 } },
    )
    .toArray()
).map((t) => ({
  symbol: String(t["symbol"]),
  entryTime: Number(t["entryTime"]),
  netPnl: Number(t["netPnl"] ?? 0),
}));

await client.close();

const report = straddleLab({ days, bars, trades, minSessions: MIN });
const pct = (x: number | null): string =>
  x === null ? "—" : `${(x * 100).toFixed(1)}%`;
const pp = (x: number | null): string =>
  x === null ? "—" : `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}pp`;
const range = (s: CallStats): string =>
  s.liftCi === null ? "—" : `${pp(s.liftCi[0])} to ${pp(s.liftCi[1])}`;

const off = new Set(report.offTheMoney.map((o) => `${o.underlying}|${o.date}`));
console.log(
  `Skill 5 regime lab — ${DB}: ${String(raw.length)} snapshots; sessions judged NIFTY ${String(report.sessions.NIFTY)}, BANK NIFTY ${String(report.sessions.BANKNIFTY)} (${String(off.size)} not at the money, left out); ${String(report.readings)} warm readings with a full hour after them.`,
);
console.log(
  "\nPer session (5-minute readings from the lock; OFF = locked more than half a strike step from the index, not judged):",
);
for (const d of days) {
  const c = { SIDEWAYS: 0, TRENDING: 0, UNKNOWN: 0 };
  for (const p of d.points) c[p.regime] += 1;
  const lockSpot = d.points[0]?.spot;
  console.log(
    `  ${off.has(`${d.underlying}|${d.date}`) ? "OFF" : "   "} ${d.underlying.padEnd(9)} ${d.date}${d.expiryDay ? " expiry" : "       "}  strike ${String(d.strike)}${lockSpot === undefined ? "" : ` (index ${lockSpot.toFixed(0)})`}  sideways ${String(c.SIDEWAYS).padStart(2)}  trending ${String(c.TRENDING).padStart(2)}  unknown ${String(c.UNKNOWN).padStart(2)}`,
  );
}

console.log(
  "\nForward test — does the next hour do what the call says, more often than any hour?",
);
for (const f of report.forward) {
  if (f.sideways.readings === 0) continue;
  for (const s of [f.sideways, f.trending])
    console.log(
      `  ${f.underlying.padEnd(9)} ${f.days.padEnd(10)} ${s.call.padEnd(8)} calls ${String(s.calls).padStart(3)}/${String(s.readings).padEnd(4)} precision ${pct(s.precision).padStart(6)} base ${pct(s.base).padStart(6)} lift ${pp(s.lift).padStart(8)} (95% ${range(s)}) recall ${pct(s.recall)}  [${s.outcome}]`,
    );
  console.log(
    `  ${f.underlying.padEnd(9)} ${f.days.padEnd(10)} direction: trending's side ${String(f.trendDirection.hits)}/${String(f.trendDirection.n)} (${pct(f.trendDirection.rate)}, always one side ${pct(f.trendDirection.naive)}); change in OI's side ${String(f.oiDirection.hits)}/${String(f.oiDirection.n)} (${pct(f.oiDirection.rate)}, always one side ${pct(f.oiDirection.naive)})`,
  );
}

console.log(
  `\nVerdicts (learn = first 60% of sessions, test = last 40%; at least ${String(MIN)} sessions):`,
);
for (const v of report.verdicts)
  console.log(
    `  ${v.underlying.padEnd(9)} ${v.call.padEnd(8)} ${v.verdict}${v.verdict === "TOO_FEW_SESSIONS" ? ` (${String(v.sessions)} of ${String(MIN)})` : ` — learn lift ${pp(v.learn?.lift ?? null)}, test lift ${pp(v.test?.lift ?? null)} (95% ${v.test === null ? "—" : range(v.test)})`}`,
  );

console.log(
  "\nPaper's closed trades on the two indices, by the regime at entry:",
);
for (const t of report.trades)
  console.log(
    `  ${t.regime.padEnd(10)} trades ${String(t.trades).padStart(3)}  wins ${String(t.wins).padStart(3)}  net ₹${t.netPnl.toFixed(0)}`,
  );
