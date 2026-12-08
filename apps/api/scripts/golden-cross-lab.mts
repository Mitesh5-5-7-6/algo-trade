/**
 * PLAN.md 14.45 — skill 3's golden cross (EMA 10/30, NIFTY 3-minute, a call
 * or put 200 points in the money, 20-point stop, 40-point target, out at
 * 15:15, six a day) tested the way skill 3 §3 asks, from the year of 1-minute
 * index bars in neelkanth_research. The rules and numbers come from
 * `src/learning/golden-cross-lab.ts`.
 *
 *   pnpm --filter @neelkanth/api build
 *   node --env-file=../../.env.local scripts/golden-cross-lab.mts --dns=1.1.1.1 [--capital=20000]
 *
 * Reads only. The first 60% of sessions are "learn", the last 40% "test";
 * the spec is the video's and nothing is fitted, so the gate is read on the
 * test period. Research only: nothing in the order path reads it.
 */
import dns from "node:dns";
import { MongoClient } from "mongodb";
import { DEFAULT_CHARGES } from "@neelkanth/broker";
import { istDateKey } from "@neelkanth/core";
import {
  GOLDEN_CROSS_SPEC,
  goldenCrossGate,
  goldenCrossTrades,
  shuffledDrawdowns,
  sweepSpecs,
  toInterval,
  tradeMetrics,
  type GoldenCrossSpec,
  type LabTradeResult,
  type MinuteBar,
  type TradeMetrics,
} from "../dist/learning/golden-cross-lab.js";
import { isExpiryDate } from "../dist/learning/history-signals.js";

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
const CAPITAL = Number(args.get("capital") ?? "20000");
const DB = "neelkanth_research";

const client = new MongoClient(process.env["MONGO_URI"] ?? "");
await client.connect();
async function minuteBars(symbol: string): Promise<MinuteBar[]> {
  const rows = await client
    .db(DB)
    .collection("candles")
    .find(
      { symbol, interval: "1m" },
      { projection: { _id: 0, ts: 1, open: 1, high: 1, low: 1, close: 1 } },
    )
    .sort({ ts: 1 })
    .toArray();
  return rows.map((r) => ({
    ts: Number(r["ts"]),
    open: Number(r["open"]),
    high: Number(r["high"]),
    low: Number(r["low"]),
    close: Number(r["close"]),
  }));
}
const nifty1m = await minuteBars("NSE:NIFTY50-INDEX");
const bank1m = await minuteBars("NSE:NIFTYBANK-INDEX");
await client.close();

const rs = (x: number | null, places = 0): string =>
  x === null
    ? "—"
    : `₹${x.toLocaleString("en-IN", { maximumFractionDigits: places })}`;
const n2 = (x: number | null): string => (x === null ? "—" : x.toFixed(2));
const pct = (x: number | null): string =>
  x === null ? "—" : `${(x * 100).toFixed(1)}%`;
const row = (label: string, m: TradeMetrics): string =>
  `  ${label.padEnd(26)} trades ${String(m.trades).padStart(4)}  win ${pct(m.winRate).padStart(6)}  avg win ${rs(m.averageWin).padStart(8)}  avg loss ${rs(m.averageLoss).padStart(8)}  RR ${n2(m.realisedRR)}  PF ${n2(m.profitFactor)}  exp ${rs(m.expectancy).padStart(6)} (${n2(m.expectancyR)}R)  gross ${rs(m.gross).padStart(9)}  costs ${rs(m.costs).padStart(8)}${m.costShare === null ? "" : ` (${pct(m.costShare)} of gross)`}  net ${rs(m.net).padStart(9)}  maxDD ${rs(m.maxDrawdown)}  losing streak ${String(m.longestLosingStreak)}  under water ${String(m.longestUnderwaterTrades)} trades`;

function study(
  name: string,
  oneMinute: MinuteBar[],
  base: GoldenCrossSpec,
): void {
  const bars = toInterval(oneMinute, base.minutes);
  const sessions = [...new Set(bars.map((b) => istDateKey(b.ts)))].sort();
  const cut = sessions[Math.floor(sessions.length * 0.6)] ?? "";
  const split = (ts: readonly LabTradeResult[]) => ({
    learn: ts.filter((t) => t.session < cut),
    test: ts.filter((t) => t.session >= cut),
  });
  const monthly = (ts: readonly LabTradeResult[]) => {
    const m = new Map<string, number>();
    for (const t of ts)
      m.set(t.session.slice(0, 7), (m.get(t.session.slice(0, 7)) ?? 0) + t.net);
    return m;
  };

  console.log(
    `\n=== ${name} — ${String(sessions.length)} sessions ${sessions[0] ?? ""} to ${sessions.at(-1) ?? ""}; learn to ${cut}, test from it; ${String(base.minutes)}m bars; lot ${String(base.lotSize)}; IV ${pct(base.iv)}; slippage ${String(base.slippagePoints)} pt a fill`,
  );
  const readings: Array<[string, GoldenCrossSpec]> = [
    ["stop/target on premium", base],
    ["stop/target on the index", { ...base, pointsOn: "INDEX" }],
    ["premium, target 60", { ...base, targetPoints: 60 }],
  ];
  for (const [label, spec] of readings) {
    const trades = goldenCrossTrades(bars, spec);
    const { learn, test } = split(trades);
    console.log(`\n${label}:`);
    console.log(row("all", tradeMetrics(trades)));
    console.log(row("learn (first 60%)", tradeMetrics(learn)));
    const tm = tradeMetrics(test);
    console.log(row("test (last 40%)", tm));
    const exp = trades.filter((t) => isExpiryDate(t.session, base.underlying));
    console.log(row("expiry days", tradeMetrics(exp)));
    console.log(
      row("other days", tradeMetrics(trades.filter((t) => !exp.includes(t)))),
    );
    console.log(
      row(
        "test, paper's equity charges",
        tradeMetrics(
          goldenCrossTrades(bars, { ...spec, charges: DEFAULT_CHARGES }).filter(
            (t) => t.session >= cut,
          ),
        ),
      ),
    );
    const reasons = new Map<string, number>();
    for (const t of trades)
      reasons.set(t.exitReason, (reasons.get(t.exitReason) ?? 0) + 1);
    console.log(
      `  exits: ${[...reasons].map(([k, v]) => `${k} ${String(v)}`).join(", ")}`,
    );
    const months = monthly(trades);
    console.log(
      `  by month: ${[...months].map(([k, v]) => `${k} ${rs(v)}${k >= cut.slice(0, 7) ? "*" : ""}`).join("  ")}   (* test)`,
    );
    const dd = shuffledDrawdowns(
      trades.map((t) => t.net),
      1_000,
      1445,
    );
    console.log(
      `  max drawdown as traded ${rs(tradeMetrics(trades).maxDrawdown)}; trade order reshuffled 1,000×: 5th ${rs(dd.p5)}, median ${rs(dd.p50)}, 95th ${rs(dd.p95)} (capital ${rs(CAPITAL)})`,
    );
    const testMonths = [...monthly(test).values()];
    const gate = goldenCrossGate(tm, testMonths, CAPITAL);
    console.log(
      `  gate on test: ${gate.verdict}${gate.failed.length === 0 ? "" : ` — failed: ${gate.failed.join("; ")}`}; Phase 13's PF ≥ 1.1: ${tm.profitFactor !== null && tm.profitFactor >= 1.1 ? "held" : "not held"}`,
    );
  }

  console.log(
    "\nEach setting 30% either way (all sessions, premium reading) — an island of profit among losses is a fit to the past:",
  );
  const baseM = tradeMetrics(goldenCrossTrades(bars, base));
  console.log(
    `  ${"base".padEnd(22)} net ${rs(baseM.net).padStart(9)}  PF ${n2(baseM.profitFactor)}  trades ${String(baseM.trades)}`,
  );
  for (const v of sweepSpecs(base)) {
    const m = tradeMetrics(goldenCrossTrades(bars, v.spec));
    console.log(
      `  ${`${v.param} ${v.param === "iv" ? pct(v.value) : String(v.value)}`.padEnd(22)} net ${rs(m.net).padStart(9)}  PF ${n2(m.profitFactor)}  trades ${String(m.trades)}`,
    );
  }
}

study("NIFTY (the video's index)", nifty1m, GOLDEN_CROSS_SPEC);
study("BANK NIFTY (for comparison)", bank1m, {
  ...GOLDEN_CROSS_SPEC,
  underlying: "BANKNIFTY",
  strikeStep: 100,
  lotSize: 30,
  iv: 0.15,
});
