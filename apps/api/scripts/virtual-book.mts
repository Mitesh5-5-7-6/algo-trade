/**
 * The virtual book — the blind walk's plans bought as options with Greeks
 * levels, in a ₹40,000 book of its own (Phase 17, task 17.11; operator
 * request 2026-12-07/08; design docs/superpowers/specs/2026-12-08-virtual-book-design.md).
 *
 *   node --env-file=../../.env.local scripts/virtual-book.mts <command> [flags]
 *
 *   day    --date=YYYY-MM-DD | --from=… --to=…  [--basis=premium|index] [--json]
 *          A past day (or days) from stored bars. Keeps nothing. PREMIUM needs
 *          the day's option bars stored (FYERS serves an option only while it
 *          is listed); INDEX grades on the index, in R.
 *   live   Today, from now to 15:30: at every 5-minute close (+65 s) fetch the
 *          index and the options from FYERS, walk the day so far, run the
 *          book, and replace the day's records. Candles that closed before it
 *          started, or whose cycle failed, are never money trades.
 *   report [--from=… --to=…]  The kept book: balance by day, the T1/T2/T3 table.
 *   status [--date=YYYY-MM-DD] [--out=<file>] [--follow]  The day's one status
 *          file (Markdown): the balance, the money trades, every candle's CE and
 *          PE plan with why it was or was not bought, the shadow book. Reads
 *          only. --follow rewrites it each time the live run saves a candle,
 *          until 15:45 IST.
 *   compare [--date=YYYY-MM-DD | --from=… --to=…] [--out=<file>]
 *          The four timeframes' kept books side by side (17.15): each money
 *          book, each shadow by side with its T1/T2/T3 shares, which is ahead.
 *          Reads only. Absent dates: everything kept.
 *   check  [--from=2025-09-30 --to=2026-12-07] [--iv=0.13] [--slippage=0.5]
 *          [--walk-cache=<file>] [--json]
 *          The Phase 13 check (17.13; design
 *          docs/superpowers/specs/2026-12-08-virtual-book-check-design.md):
 *          CE and PE on Black-Scholes premiums, walked forward month by month,
 *          judged by the Phase 13 gate; again at IV 0.10 and 0.16. Keeps
 *          nothing in the database; the blind walks (about 20 s a session)
 *          are kept in --walk-cache, a file, and reused.
 *   signals --date=YYYY-MM-DD | --from=… --to=…  [--top=10] [--walk-cache=<file>] [--json]
 *          The confluence decision (17.17): every 5-minute candle's CE and PE
 *          plan read through the candle pattern, the market's structure, a
 *          chart pattern's break and the book's CPR and room, decided BUY_CE,
 *          BUY_PE, WAIT, CONFLICT or NO_TRADE; each day's preferred signals,
 *          best first; then every layer judged against the book's three
 *          conditions on the index in gross R, the earlier two thirds of the
 *          days and the last third apart. Order flow and liquidity read
 *          NO_DATA: candles cannot show them. Keeps nothing; the walk cache is
 *          the check's, shared.
 *
 * --interval=1m|3m|5m|60m (default 5m; PLAN.md 17.15): the candle size, each
 * its own book and records. 3m candles are built from 1m bars and hourly ones
 * (09:15 … the 15:15 quarter-hour) from 5m bars, stored and fetched alike;
 * `check` is 5m only.
 *
 * Settings (defaults are the operator's of 2026-12-08): --trade-sides=PE
 * --last-candle=14:30 --max-stop-atr=1.5 --min-target-odds=0.3
 * --cpr-filter=true --room-filter=true --min-room-r=1 --capital=40000
 * --risk-per-trade=1000 --max-losses-per-day=2 (0: no daily stop)
 * --strike-offset=1 --min-days-to-expiry=1
 * --exit-candle=15:15. Also --db=neelkanth_research --dns=1.1.1.1
 * --token-db=NAME --token-from-db --lot-size=65.
 *
 * Reads and writes only neelkanth_research or a scratch neelkanth_it_… or
 * neelkanth_ci_… database, refused by name before anything connects. Never
 * calls an order API. The FYERS token is read where the dashboard stored it,
 * as the backfill reads it.
 *
 * Runs the BUILT code: `pnpm build` first.
 */
import dns from "node:dns";
import fs from "node:fs";
import { MongoClient, type Db } from "mongodb";
import { FyersHistoryProvider, RateLimiter } from "@neelkanth/broker";
import {
  BrokerTokensRepository,
  CandlesRepository,
  DEFAULT_GLOBAL_SETTINGS,
} from "@neelkanth/db";
import {
  IST_OFFSET_MS,
  istDateKey,
  istDayStart,
  parseHHMM,
  type Candle,
} from "@neelkanth/core";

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
const command = process.argv.slice(2).find((a) => !a.startsWith("--"));

// The research database or a scratch one, nothing else — decided from the
// names alone, before connecting. --db wins over the one MONGO_URI names.
const RESEARCH = /^(neelkanth_research|neelkanth_(it|ci)_.+)$/;
const uri = process.env["MONGO_URI"];
if (!uri) throw new Error("MONGO_URI is not set");
const client = new MongoClient(uri);
const db = client.db(args.get("db"));
if (!RESEARCH.test(db.databaseName))
  throw new Error(
    `refusing "${db.databaseName}": the virtual book reads and writes only neelkanth_research or a scratch neelkanth_it_*/neelkanth_ci_* database`,
  );
if (command !== "day" && command !== "live" && command !== "report" && command !== "check" && command !== "status" && command !== "compare" && command !== "signals")
  throw new Error("usage: virtual-book.mts <day|live|report|check|status|compare|signals> [flags]");

function required(name: string): string {
  const value = args.get(name);
  if (value === undefined || value === "true")
    throw new Error(`--${name}=<value> is required`);
  return value;
}
function number(name: string, fallback: number): number {
  const raw = args.get(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (raw === "true" || !Number.isFinite(value))
    throw new Error(`--${name}=<number> is required; got "${raw}"`);
  return value;
}
function flag(name: string, fallback: boolean): boolean {
  const raw = args.get(name);
  if (raw === undefined) return fallback;
  if (raw !== "true" && raw !== "false")
    throw new Error(`--${name} is true or false; got "${raw}"`);
  return raw === "true";
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
function dateArg(name: string): string {
  const value = required(name);
  if (!DATE.test(value)) throw new Error(`--${name} is an IST date, YYYY-MM-DD; got "${value}"`);
  return value;
}

// Arguments are checked before anything connects.
const dayRange =
  command === "day"
    ? args.has("date")
      ? { from: dateArg("date"), to: dateArg("date") }
      : { from: dateArg("from"), to: dateArg("to") }
    : null;
const checkRange =
  command === "check"
    ? {
        from: args.has("from") ? dateArg("from") : "2025-09-30",
        to: args.has("to") ? dateArg("to") : "2026-12-07",
        iv: number("iv", 0.13),
        slippage: number("slippage", 0.5),
      }
    : null;
const signalsRange =
  command === "signals"
    ? {
        ...(args.has("date")
          ? { from: dateArg("date"), to: dateArg("date") }
          : { from: dateArg("from"), to: dateArg("to") }),
        top: number("top", 10),
      }
    : null;
const basis = (args.get("basis") ?? "premium").toUpperCase();
if (basis !== "PREMIUM" && basis !== "INDEX")
  throw new Error(`--basis is premium or index; got "${basis}"`);
const timeframe = (args.get("interval") ?? "5m") as "1m" | "3m" | "5m" | "60m";
if (!["1m", "3m", "5m", "60m"].includes(timeframe))
  throw new Error(`--interval is 1m, 3m, 5m or 60m; got "${timeframe}"`);
if ((command === "check" || command === "signals") && timeframe !== "5m")
  throw new Error(`${command} runs on 5-minute candles only`);

const resolvers = (args.get("dns") ?? "").split(",").filter(Boolean);
if (resolvers.length > 0) dns.setServers(resolvers);

const { blindWalk, closedBars, DEFAULT_BLIND_WALK_RULE } = await import(
  "../dist/odds/blind-walk.js"
);
const { loadCandlesBefore } = await import("../dist/odds/store.js");
const { runBookDay } = await import("../dist/virtual-book/day.js");
const { bookTable } = await import("../dist/virtual-book/report.js");
const { parseWeeklyOption } = await import("../dist/virtual-book/premium.js");
const { BOOK_ODDS_REQUEST, DEFAULT_BOOK_SETTINGS } = await import("../dist/virtual-book/settings.js");
const { CHECK_GRID, bookTradesFor, walkForwardBook } = await import("../dist/virtual-book/check.js");
const store = await import("../dist/virtual-book/store.js");
const { renderStatus } = await import("../dist/virtual-book/status.js");
const { buildCandles, sourceInterval, TIMEFRAMES } = await import("../dist/virtual-book/timeframe.js");
const { renderComparison } = await import("../dist/virtual-book/compare.js");
const { contractsToRefresh } = await import("../dist/virtual-book/live-fetch.js");
const { bucketStats, confluenceDay, preferredSignals } = await import("../dist/virtual-book/confluence.js");
/** The bars the timeframe's candles are built from, as stored and fetched. */
const SOURCE = sourceInterval(timeframe);
const WIDTH = { "1m": 60_000, "3m": 180_000, "5m": 300_000, "60m": 3_600_000 }[timeframe];

type Side = "CE" | "PE";
type BookSettings = typeof DEFAULT_BOOK_SETTINGS;
type DayResult = ReturnType<typeof runBookDay>;
type Trade = DayResult["trades"][number];

const D = DEFAULT_BOOK_SETTINGS;
const sides = (args.get("trade-sides") ?? D.tradeSides.join(","))
  .split(",")
  .filter(Boolean);
if (!sides.every((s) => s === "CE" || s === "PE"))
  throw new Error(`--trade-sides is CE, PE or CE,PE; got "${sides.join(",")}"`);
const settings: BookSettings = {
  tradeSides: sides as Side[],
  lastCandle: args.get("last-candle") ?? D.lastCandle,
  maxStopAtr: number("max-stop-atr", D.maxStopAtr),
  minTargetOdds: number("min-target-odds", D.minTargetOdds),
  cprFilter: flag("cpr-filter", D.cprFilter),
  roomFilter: flag("room-filter", D.roomFilter),
  minRoomR: number("min-room-r", D.minRoomR),
  capital: number("capital", D.capital),
  riskPerTrade: number("risk-per-trade", D.riskPerTrade),
  maxLossesPerDay: number("max-losses-per-day", D.maxLossesPerDay),
  strikeOffset: number("strike-offset", D.strikeOffset),
  minDaysToExpiry: number("min-days-to-expiry", D.minDaysToExpiry),
  exitCandle: args.get("exit-candle") ?? D.exitCandle,
};
if (!Number.isInteger(settings.maxLossesPerDay) || settings.maxLossesPerDay < 0)
  throw new Error(`--max-losses-per-day is a whole number, 0 for none; got ${String(settings.maxLossesPerDay)}`);
const LOT_SIZE = number("lot-size", 65);
const SYMBOL = "NSE:NIFTY50-INDEX";
const DAY_MS = 86_400_000;
const STEP = 50;

const walkSettings = {
  interval: timeframe,
  rule: DEFAULT_BLIND_WALK_RULE,
  resampling: { ...BOOK_ODDS_REQUEST.resampling },
  hours: DEFAULT_GLOBAL_SETTINGS.marketHours,
  allocatedCapital: BOOK_ODDS_REQUEST.allocatedCapital,
  limits: DEFAULT_GLOBAL_SETTINGS.globalRiskLimits,
};

const clock = (ts: number): string =>
  new Date(ts + IST_OFFSET_MS).toISOString().slice(11, 16);
const rupees = (n: number): string =>
  `${n < 0 ? "−" : ""}₹${Math.abs(n).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
const share = (n: number, of: number): string =>
  of === 0 ? "—" : `${((n / of) * 100).toFixed(1)}%`;

function tradeLine(t: Trade): string {
  const g = t.grade;
  const what =
    g.kind === "OPEN"
      ? "open"
      : `${g.kind === "T2" ? "T2" : g.kind === "STOP" ? "stop" : "15:20 close"} ${clock(g.exitTs ?? 0)} at ${String(g.exitPrice)}${g.gap ? " (gap)" : ""}`;
  const money = t.pnl === null ? "" : ` │ ${rupees(t.pnl)}`;
  const r = t.grossR === null ? "" : ` │ ${t.grossR >= 0 ? "+" : ""}${t.grossR.toFixed(2)}R`;
  return `${t.candle} ${t.side} ${t.contract ?? "index"} ×${String(t.lots)} │ entry ${String(t.entry)} stop ${String(t.stop)} T1 ${String(t.t1)} T2 ${String(t.t2)} T3 ${String(t.t3)} │ ${what}${g.t1 ? " T1✓" : ""}${g.t3 ? " T3✓" : ""}${r}${money}`;
}

function printTable(trades: readonly Trade[]): void {
  console.log(
    "book    side  filters  trades │     T1      T2      T3    stop   15:20  open │  avg R │ P&L after charges",
  );
  for (const row of bookTable(trades)) {
    const decided = row.trades - row.open;
    console.log(
      [
        row.book.padEnd(7),
        row.side.padEnd(5),
        row.filters.padEnd(8),
        String(row.trades).padStart(6),
        "│",
        share(row.t1, row.trades).padStart(6),
        share(row.t2, row.trades).padStart(7),
        share(row.t3, row.trades).padStart(7),
        share(row.stop, row.trades).padStart(7),
        share(row.close, row.trades).padStart(7),
        String(row.open).padStart(5),
        "│",
        (row.avgR === null ? "—" : `${row.avgR >= 0 ? "+" : ""}${row.avgR.toFixed(2)}`).padStart(6),
        "│",
        row.pnl === null ? (decided === 0 ? "—" : "index R only") : rupees(row.pnl),
      ].join(" "),
    );
  }
}

/** The strike `offset` steps out of the money of the ATM, and the nearest expiry far enough. */
function pickStored(
  contracts: readonly { symbol: string; strike: number; expiry: number; optionType: Side; lotSize: number }[],
  spot: number,
  side: Side,
  at: number,
) {
  const atm = Math.round(spot / STEP) * STEP;
  const strike = side === "CE" ? atm + STEP * settings.strikeOffset : atm - STEP * settings.strikeOffset;
  const fit = contracts
    .filter(
      (c) =>
        c.optionType === side &&
        c.strike === strike &&
        c.expiry - at >= settings.minDaysToExpiry * DAY_MS,
    )
    .sort((a, b) => a.expiry - b.expiry);
  return fit[0] ?? null;
}

async function runDay(): Promise<void> {
  if (dayRange === null) throw new Error("unreachable");
  const { from, to } = dayRange;
  const candles = db.collection("candles");
  const all: Candle[] = await loadCandlesBefore(db, [SYMBOL], SOURCE, to, 0);
  const lastDay = await new CandlesRepository(db).findRange(
    SYMBOL,
    SOURCE,
    istDayStart(to),
    istDayStart(to) + DAY_MS,
  );
  const bars: Candle[] = buildCandles([...all, ...lastDay], timeframe);
  const dates = [...new Set(bars.map((b) => istDateKey(b.ts)))]
    .filter((d) => d >= from && d <= to)
    .sort();
  let balance = settings.capital;
  const everything: Trade[] = [];
  const out: unknown[] = [];
  for (const date of dates) {
    const start = istDayStart(date);
    const day = bars.filter((b) => b.ts >= start && b.ts < start + DAY_MS);
    try {
      const walk = await blindWalk({ symbol: SYMBOL, date, earlier: bars, day, ...walkSettings });
      const optionCache = new Map<string, Candle[]>();
      let contracts: ReturnType<typeof parseWeeklyOption>[] = [];
      if (basis === "PREMIUM") {
        const symbols = (await candles.distinct("symbol", {
          interval: SOURCE,
          ts: { $gte: start, $lt: start + DAY_MS },
          symbol: { $regex: "^NSE:NIFTY\\d{2}[1-9OND]\\d{2}\\d+(CE|PE)$" },
        })) as string[];
        contracts = symbols.map((s) => parseWeeklyOption(s, LOT_SIZE)).filter((c) => c !== null);
        for (const c of contracts)
          if (c !== null)
            optionCache.set(
              c.symbol,
              buildCandles(
                await new CandlesRepository(db).findRange(c.symbol, SOURCE, start, start + DAY_MS),
                timeframe,
              ),
            );
      }
      const result = runBookDay({
        date,
        walk,
        day,
        earlier: bars,
        basis,
        chooseContract: (spot: number, side: Side, at: number) =>
          pickStored(contracts.filter((c) => c !== null), spot, side, at),
        optionBars: (symbol: string) => optionCache.get(symbol) ?? [],
        onTime: () => true,
        settings,
        openingBalance: balance,
      });
      balance = result.closingBalance;
      everything.push(...result.trades);
      if (args.get("json") === "true") {
        out.push({ date, walkFingerprint: walk.fingerprint, ...result });
        continue;
      }
      const money = result.trades.filter((t: Trade) => t.book === "MONEY");
      const shadow = result.trades.length - money.length;
      console.log(
        `${date} │ ${String(walk.rows.length)} candles │ ${String(money.length)} money, ${String(shadow)} shadow │ balance ${basis === "PREMIUM" ? rupees(balance) : "— (index R)"}`,
      );
      for (const t of money) console.log(`   ${tradeLine(t)}`);
    } catch (error) {
      console.log(`${date} │ skipped: ${(error as Error).message}`);
    }
  }
  if (args.get("json") === "true") {
    console.log(JSON.stringify({ settings, basis, days: out }));
    return;
  }
  console.log("");
  console.log(`${dates.length} day(s), ${timeframe} candles, ${basis} basis; settings ${JSON.stringify(settings)}`);
  printTable(everything);
}

async function runCheck(): Promise<void> {
  if (checkRange === null) throw new Error("unreachable");
  const { from, to } = checkRange;
  const all: Candle[] = await loadCandlesBefore(db, [SYMBOL], "5m", to, 0);
  const lastDay = await new CandlesRepository(db).findRange(SYMBOL, "5m", istDayStart(to), istDayStart(to) + DAY_MS);
  const bars = [...all, ...lastDay];
  const byDate = new Map<string, Candle[]>();
  for (const b of bars) {
    const key = istDateKey(b.ts);
    const list = byDate.get(key) ?? [];
    list.push(b);
    byDate.set(key, list);
  }
  const stored = [...byDate.keys()].sort();
  const dates = stored.filter((d) => d >= from && d <= to);

  // The blind walks: from the cache file when it holds this date under these
  // walk settings, else computed and appended.
  const cachePath = args.get("walk-cache");
  const walkKey = JSON.stringify({ rule: walkSettings.rule, resampling: walkSettings.resampling });
  const cached = new Map<string, { rows: unknown[] }>();
  if (cachePath !== undefined && fs.existsSync(cachePath))
    for (const line of fs.readFileSync(cachePath, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      const entry = JSON.parse(line) as { date: string; key: string; rows: unknown[] };
      if (entry.key === walkKey) cached.set(entry.date, { rows: entry.rows });
    }
  const sessions: { date: string; walk: { rows: never[] }; day: Candle[]; earlier: Candle[] }[] = [];
  const skipped: string[] = [];
  let computed = 0;
  for (const date of dates) {
    const day = (byDate.get(date) ?? []).sort((a, b) => a.ts - b.ts);
    const before = stored.filter((d) => d < date).at(-1);
    let walk = cached.get(date);
    if (walk === undefined) {
      try {
        const result = await blindWalk({ symbol: SYMBOL, date, earlier: bars, day, ...walkSettings });
        walk = { rows: result.rows };
        computed += 1;
        if (cachePath !== undefined)
          fs.appendFileSync(cachePath, JSON.stringify({ date, key: walkKey, rows: result.rows }) + "\n");
      } catch (error) {
        skipped.push(`${date} (${(error as Error).message.slice(0, 90)})`);
        continue;
      }
    }
    sessions.push({ date, walk: walk as { rows: never[] }, day, earlier: before === undefined ? [] : byDate.get(before) ?? [] });
    if (computed > 0 && computed % 20 === 0) console.error(`  walked ${String(computed)} sessions…`);
  }

  const capital = DEFAULT_BOOK_SETTINGS.capital;
  const run = (iv: number) => {
    const per = CHECK_GRID.map((s: BookSettings) => bookTradesFor(sessions, s, iv));
    const refused = per[0]?.skipped ?? [];
    const result = walkForwardBook({
      sessions: sessions.map((s) => s.date).filter((d) => !refused.includes(d)),
      tradesFor: (v: number, d: string) => per[v]?.trades.get(d) ?? [],
      capital,
      slippagePoints: checkRange.slippage,
    });
    return { result, refused };
  };
  const main = run(checkRange.iv);
  const sensitivity = [0.1, 0.16].filter((iv) => iv !== checkRange.iv).map((iv) => ({ iv, ...run(iv) }));

  if (args.get("json") === "true") {
    console.log(JSON.stringify({ from, to, iv: checkRange.iv, slippage: checkRange.slippage, skipped, main, sensitivity }));
    return;
  }
  const r = main.result;
  const oos = r.outOfSample;
  const pct = (x: number | null) => (x === null ? "—" : `${(x * 100).toFixed(1)}%`);
  const num = (x: number | null, places = 2) => (x === null ? "—" : x.toFixed(places));
  const variant = (v: number | null) =>
    v === null ? "none (no variant with 30 training trades)" : `#${String(v)} odds ≥ ${String(CHECK_GRID[v]?.minTargetOdds)} stop ≤ ${String(CHECK_GRID[v]?.maxStopAtr)} ATR`;
  console.log(`The virtual book's Phase 13 check — ${from} to ${to}, CE and PE, IV ${String(checkRange.iv)}, slippage ${String(checkRange.slippage)} point a fill`);
  console.log(`${String(sessions.length)} sessions walked (${String(computed)} computed now, the rest from the cache); skipped: ${skipped.length === 0 ? "none" : skipped.join("; ")}${main.refused.length === 0 ? "" : `; refused by the book: ${main.refused.join(", ")}`}`);
  console.log("");
  console.log("Folds (three months' training, the next month tested)");
  for (const f of r.folds)
    console.log(`  test ${f.test.fromDate.slice(0, 7)} │ trained ${f.train.fromDate.slice(0, 7)}…${f.train.toDate.slice(0, 7)} │ chosen ${variant(f.chosen)}`);
  console.log("");
  console.log("The gate (Phase 13, version 1), on the test months pooled");
  for (const c of r.verdict.criteria)
    console.log(`  ${c.held ? "✓" : "✗"} ${c.name.padEnd(19)} ${c.threshold.padEnd(42)} ${c.value}`);
  console.log(`  VERDICT: ${r.verdict.verdict}${r.verdict.failed.length === 0 ? "" : ` — failed: ${r.verdict.failed.join(", ")}`}`);
  console.log("");
  console.log("By side, normal costs (test months)");
  for (const [name, m] of [["CE", r.bySide.CE], ["PE", r.bySide.PE], ["both", oos.normal], ["baseline", oos.baseline], ["stressed", oos.stressed]] as const)
    console.log(`  ${name.padEnd(8)} │ ${String(m.trades).padStart(4)} trades │ won ${pct(m.winRate)} │ ${rupees(m.expectancy ?? 0)} a trade │ PF ${num(m.profitFactor)} │ net ${rupees(m.net)} │ worst drawdown ${rupees(m.maxDrawdown)} (${pct(m.maxDrawdownPct)} of ${rupees(capital)}) │ longest losing run ${String(m.longestLosingStreak)}`);
  console.log("");
  console.log("Month by month (both sides, normal costs)");
  for (const m of oos.normal.monthly) console.log(`  ${m.month} │ ${String(m.trades).padStart(3)} trades │ ${rupees(m.net)}`);
  const byDay = new Map<string, number>();
  for (const t of r.testTrades) {
    const d = istDateKey(t.entryTime);
    byDay.set(d, (byDay.get(d) ?? 0) + (t.netPnl ?? 0));
  }
  const worst = [...byDay.entries()].sort((a, b) => a[1] - b[1])[0];
  console.log(`  worst day: ${worst === undefined ? "—" : `${worst[0]} ${rupees(worst[1])}`}`);
  console.log("");
  console.log("The same check at other IVs");
  for (const s of sensitivity) {
    const m = s.result.outOfSample.normal;
    console.log(`  IV ${String(s.iv)} │ ${s.result.verdict.verdict}${s.result.verdict.failed.length === 0 ? "" : ` (failed: ${s.result.verdict.failed.join(", ")})`} │ ${String(m.trades)} trades │ ${rupees(m.expectancy ?? 0)} a trade │ PF ${num(m.profitFactor)} │ drawdown ${pct(m.maxDrawdownPct)}`);
  }
  console.log("");
  console.log("Limits (design §5): premiums are modelled by Black-Scholes at a fixed IV, not real (no expired option history; no IV moves, no bid/ask);");
  console.log("  the two chart filters and the 2-loss stop were chosen after seeing these months, so they are not fully unseen; lot 75 to the 2025-12-30 expiry, 65 after.");
  console.log(`fingerprint ${r.fingerprint}`);
}

async function runReport(): Promise<void> {
  const from = args.has("from") ? dateArg("from") : undefined;
  const to = args.has("to") ? dateArg("to") : undefined;
  const { trades, days } = await store.loadBook(db, from, to, timeframe);
  if (days.length === 0) {
    console.log("no days kept yet");
    return;
  }
  for (const d of days) {
    const date = String(d["date"]);
    const own = trades.filter((t: Trade) => t.date === date && t.book === "MONEY");
    console.log(
      `${date} │ ${String(own.length)} money trades │ closing ${typeof d["closingBalance"] === "number" ? rupees(d["closingBalance"]) : "—"} │ on time ${String((d["onTime"] as string[] | undefined)?.length ?? 0)} candles`,
    );
    for (const t of own) console.log(`   ${tradeLine(t)}`);
  }
  console.log("");
  printTable(trades);
}

async function loadToken(tokenDb: Db): Promise<string> {
  const envToken = args.has("token-from-db") ? undefined : process.env["FYERS_ACCESS_TOKEN"];
  if (envToken) return envToken;
  const keyHex = process.env["TOKEN_ENCRYPTION_KEY"];
  if (!keyHex)
    throw new Error("TOKEN_ENCRYPTION_KEY is not set and FYERS_ACCESS_TOKEN was not provided");
  const user = await tokenDb.collection("users").findOne({});
  if (!user) throw new Error("no operator account in the users collection");
  const stored = await new BrokerTokensRepository(tokenDb, keyHex).getDecryptedToken(
    user["userId"] as string,
  );
  if (!stored) throw new Error("no FYERS token stored — connect the broker from Settings first");
  if (stored.expiresAt <= Date.now())
    throw new Error("the stored FYERS token has expired — log in to FYERS from the dashboard Settings first");
  return stored.accessToken;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function runLive(): Promise<void> {
  const date = istDateKey(Date.now());
  const weekday = new Date(istDayStart(date) + 12 * 3_600_000).getUTCDay();
  const global = await db.collection("settings").findOne({ scope: "global" });
  const holidays = new Set((global?.["marketHolidays"] as string[] | undefined) ?? []);
  if (weekday === 0 || weekday === 6 || holidays.has(date))
    throw new Error(`${date} is not a trading day`);

  const stored: Candle[] = await loadCandlesBefore(db, [SYMBOL], SOURCE, date, 0);
  const lastDate = stored.length === 0 ? null : istDateKey(stored[stored.length - 1]!.ts);
  const earlier: Candle[] = buildCandles(stored, timeframe);
  let prev = istDayStart(date) - DAY_MS;
  for (;;) {
    const key = istDateKey(prev + 12 * 3_600_000);
    const wd = new Date(prev + 12 * 3_600_000).getUTCDay();
    if (wd !== 0 && wd !== 6 && !holidays.has(key)) break;
    prev -= DAY_MS;
  }
  const prevKey = istDateKey(prev + 12 * 3_600_000);
  if (lastDate !== prevKey)
    throw new Error(
      `the research data ends ${lastDate ?? "nowhere"}, not ${prevKey}, the session before ${date}: backfill it first —\n` +
        `  FYERS_APP_ID=<the dashboard's app id> node --env-file=../../.env.local scripts/backfill-candles.mts --symbols=${SYMBOL} --interval=${SOURCE} --from=${prevKey} --to=${prevKey} --max-days=100 --db=neelkanth_research --token-from-db --dns=1.1.1.1`,
    );

  const appId = process.env["FYERS_APP_ID"];
  if (!appId) throw new Error("FYERS_APP_ID is not set");
  const token = await loadToken(client.db(args.get("token-db")));
  const { loadInstrumentMaster } = await import("../dist/engines/load-instruments.js");
  const { createLogger } = await import("@neelkanth/logger");
  const master = await loadInstrumentMaster(createLogger({ level: "warn", name: "virtual-book" }));
  if (master.size === 0) throw new Error("the FYERS symbol master did not load: no contract can be chosen");
  const provider = new FyersHistoryProvider({
    appId,
    getToken: () => Promise.resolve(token),
    rateLimiter: new RateLimiter({ minIntervalMs: 1_300, maxConcurrent: 1 }),
    maxDaysPerRequest: 1,
    requestDelayMs: 0,
    holidays,
  });
  const fetchBars = async (symbol: string, now: number): Promise<Candle[]> => {
    const got = await provider.getHistory({
      symbol,
      interval: SOURCE,
      fromTs: istDayStart(date),
      toTs: now,
    });
    return buildCandles(closedBars([...got.candles], now).closed, timeframe);
  };
  const chooseContract = (spot: number, side: Side, at: number) => {
    const c = master.nearestOption("NIFTY", spot, side, at, settings.strikeOffset, settings.minDaysToExpiry);
    if (c === null || c.strike === undefined || c.expiry === undefined) return null;
    return { symbol: c.symbol, strike: c.strike, expiry: c.expiry, optionType: side, lotSize: c.lotSize };
  };
  const opening = await store.openingBalance(db, date, settings.capital, timeframe);
  console.log(
    `live ${date}, ${timeframe} candles: opening balance ${rupees(opening)}; settings ${JSON.stringify(settings)}; research data to ${prevKey}`,
  );

  const bell = istDayStart(date) + parseHHMM("09:15") * 60_000;
  const closing = istDayStart(date) + parseHHMM("15:30") * 60_000;
  const optionCache = new Map<string, Candle[]>();
  // The candles already walked: each later walk asks the Time Machine only
  // about the new one (on 1-minute candles, 375 a day).
  const memo = new Map();
  let lastSaved: DayResult | null = null;
  const candles = Math.ceil((closing - bell) / WIDTH);
  for (let k = 1; k <= candles; k += 1) {
    // An hour's last candle, 15:15, closes with the market at 15:30.
    const due = Math.min(bell + k * WIDTH, closing) + 65_000;
    const candle = clock(bell + (k - 1) * WIDTH);
    if (Date.now() > due + 120_000) continue; // long past: never decided on time
    if (Date.now() < due) await sleep(due - Date.now());
    const now = Date.now();
    try {
      const day = await fetchBars(SYMBOL, now);
      if (!day.some((b) => clock(b.ts) === candle))
        throw new Error(`the ${candle} bar has not closed in FYERS's data yet`);
      const walk = await blindWalk({ symbol: SYMBOL, date, earlier, day, ...walkSettings, memo });
      const onTime = new Set<string>([...(await store.onTimeCandles(db, date, timeframe)), candle]);
      const run = () =>
        runBookDay({
          date,
          walk,
          day,
          earlier,
          basis: "PREMIUM",
          chooseContract,
          optionBars: (symbol: string) => optionCache.get(symbol) ?? [],
          onTime: (c: string) => onTime.has(c),
          settings,
          openingBalance: opening,
        });
      // First pass names the contracts; those whose bars can still matter are
      // fetched (FYERS allows 5,000 requests a day); the second pass is kept.
      for (const symbol of contractsToRefresh(run(), candle, optionCache))
        optionCache.set(symbol, await fetchBars(symbol, now));
      const result = run();
      await store.saveDay(db, date, result, settings, timeframe);
      await store.markOnTime(db, date, candle, now, timeframe);
      lastSaved = result;
      const fresh = result.signals.filter(
        (s: DayResult["signals"][number]) => s.candle === candle && s.check.three,
      );
      console.log(
        `${clock(now)} │ ${candle} decided │ ${String(fresh.length)} signal(s): ${fresh.map((s: DayResult["signals"][number]) => `${s.side} ${s.money}${s.skip === null ? "" : ` (${s.skip})`}`).join(", ") || "none"} │ balance ${rupees(result.closingBalance)}`,
      );
      for (const t of result.trades.filter((x: Trade) => x.book === "MONEY" && x.candle === candle))
        console.log(`   BOUGHT ${tradeLine(t)}`);
    } catch (error) {
      console.log(`${clock(now)} │ ${candle} not decided: ${(error as Error).message}`);
    }
  }
  console.log("");
  if (lastSaved !== null) {
    for (const t of lastSaved.trades.filter((x: Trade) => x.book === "MONEY"))
      console.log(`   ${tradeLine(t)}`);
    printTable(lastSaved.trades);
  }
}

/**
 * The day's one status file, from the saved records (it reads only). With
 * --follow it waits for each save of the live run and rewrites the file —
 * written to a temporary name and renamed, so a reader never sees half.
 */
async function runStatus(): Promise<void> {
  const date = args.has("date") ? dateArg("date") : istDateKey(Date.now());
  const out = args.get("out");
  const follow = flag("follow", false);
  const end = istDayStart(date) + parseHHMM("15:45") * 60_000;
  let seen: string | null = null;
  for (;;) {
    const { signals, trades, day } = await store.loadDay(db, date, timeframe);
    const savedAt = day?.["savedAt"] instanceof Date ? day["savedAt"].toISOString() : "";
    if (savedAt !== seen) {
      seen = savedAt;
      const settings = (day?.["settings"] as BookSettings | undefined) ?? DEFAULT_BOOK_SETTINGS;
      const opening = await store.openingBalance(db, date, settings.capital, timeframe);
      const text = renderStatus({
        date,
        timeframe,
        updatedAt: Date.now(),
        settings,
        openingBalance: opening,
        closingBalance: typeof day?.["closingBalance"] === "number" ? day["closingBalance"] : opening,
        signals,
        trades,
      });
      if (out === undefined || out === "true") console.log(text);
      else {
        fs.writeFileSync(`${out}.tmp`, text);
        fs.renameSync(`${out}.tmp`, out);
        if (follow) console.log(`${clock(Date.now())} │ ${out} rewritten (${String(signals.length)} plans, ${String(trades.length)} trades)`);
      }
    }
    if (!follow || Date.now() > end) break;
    await sleep(15_000);
  }
}

/** The timeframes' kept books side by side (17.15). Reads only. */
async function runCompare(): Promise<void> {
  const from = args.has("date") ? dateArg("date") : args.has("from") ? dateArg("from") : undefined;
  const to = args.has("date") ? dateArg("date") : args.has("to") ? dateArg("to") : undefined;
  const books = [];
  const seen: string[] = [];
  for (const tf of TIMEFRAMES) {
    const { trades, days } = await store.loadBook(db, from, to, tf);
    const dates = days.map((d: { date?: unknown }) => String(d.date)).sort();
    seen.push(...dates);
    const last = days.at(-1)?.["closingBalance"];
    const opening = await store.openingBalance(db, dates[0] ?? from ?? "9999-12-31", settings.capital, tf);
    books.push({
      timeframe: tf,
      openingBalance: opening,
      closingBalance: typeof last === "number" ? last : opening,
      trades,
    });
  }
  seen.sort();
  const text = renderComparison({
    from: from ?? seen[0] ?? "—",
    to: to ?? seen.at(-1) ?? "—",
    books,
  });
  const out = args.get("out");
  if (out === undefined || out === "true") console.log(text);
  else {
    fs.writeFileSync(`${out}.tmp`, text);
    fs.renameSync(`${out}.tmp`, out);
  }
}

type Confluent = ReturnType<typeof confluenceDay>[number];
type Bucket = ReturnType<typeof bucketStats>[number];

function confluentLine(rank: number, s: Confluent): string {
  const g = s.signal.indexGrade;
  const r =
    g.exitPrice === null
      ? null
      : ((s.signal.side === "CE" ? 1 : -1) * (g.exitPrice - s.signal.entry)) /
        Math.abs(s.signal.entry - s.signal.stop);
  const after =
    g.kind === "OPEN"
      ? "still open"
      : `${g.kind === "T2" ? "T2" : g.kind === "STOP" ? "stop" : "15:20 close"} ${clock(g.exitTs ?? 0)} (${r === null ? "—" : `${r >= 0 ? "+" : ""}${r.toFixed(2)}R`})`;
  const c = s.confluence;
  return [
    `  #${String(rank)} ${s.signal.candle} ${s.signal.side} ${c.decision}`,
    `${String(c.for)} for, ${String(c.against)} against`,
    `odds ${share(s.signal.odds.targetFirst, s.signal.odds.replays)}`,
    `entry ${String(s.signal.entry)} stop ${String(s.signal.stop)} T2 ${String(s.signal.t2)}`,
    c.reasons.join("; ") || "—",
    `after the fact: ${after}`,
  ].join(" │ ");
}

function bucketTable(title: string, rows: readonly Bucket[]): void {
  console.log(title);
  console.log("  side  bucket                              signals  decided │     T2   stop │  avg R");
  for (const b of rows)
    console.log(
      [
        `  ${b.side.padEnd(5)}`,
        b.bucket.padEnd(35),
        String(b.signals).padStart(7),
        String(b.decided).padStart(8),
        "│",
        share(b.t2, b.decided).padStart(6),
        share(b.stop, b.decided).padStart(6),
        "│",
        (b.avgR === null ? "—" : `${b.avgR >= 0 ? "+" : ""}${b.avgR.toFixed(2)}`).padStart(6),
        b.decided < 30 ? "  (under 30: too few to judge)" : "",
      ].join(" "),
    );
}

/** The confluence decision over stored days (17.17). Reads only. */
async function runSignals(): Promise<void> {
  if (signalsRange === null) throw new Error("unreachable");
  const { from, to, top } = signalsRange;
  const all: Candle[] = await loadCandlesBefore(db, [SYMBOL], "5m", to, 0);
  const lastDay = await new CandlesRepository(db).findRange(SYMBOL, "5m", istDayStart(to), istDayStart(to) + DAY_MS);
  const bars = [...all, ...lastDay];
  const byDate = new Map<string, Candle[]>();
  for (const b of bars) {
    const key = istDateKey(b.ts);
    const list = byDate.get(key) ?? [];
    list.push(b);
    byDate.set(key, list);
  }
  const dates = [...byDate.keys()].filter((d) => d >= from && d <= to).sort();

  // The check's walk cache, under the same key: a session walked by either is reused.
  const cachePath = args.get("walk-cache");
  const walkKey = JSON.stringify({ rule: walkSettings.rule, resampling: walkSettings.resampling });
  const cached = new Map<string, { rows: unknown[] }>();
  if (cachePath !== undefined && fs.existsSync(cachePath))
    for (const line of fs.readFileSync(cachePath, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      const entry = JSON.parse(line) as { date: string; key: string; rows: unknown[] };
      if (entry.key === walkKey) cached.set(entry.date, { rows: entry.rows });
    }

  const json = args.get("json") === "true";
  const everything: { date: string; read: Confluent[] }[] = [];
  for (const date of dates) {
    const day = (byDate.get(date) ?? []).sort((a, b) => a.ts - b.ts);
    try {
      let walk = cached.get(date);
      if (walk === undefined) {
        const result = await blindWalk({ symbol: SYMBOL, date, earlier: bars, day, ...walkSettings });
        walk = { rows: result.rows };
        // Only a whole session is kept: today's is walked again next time.
        if (cachePath !== undefined && result.manifest.complete)
          fs.appendFileSync(cachePath, JSON.stringify({ date, key: walkKey, rows: result.rows }) + "\n");
      }
      const book = runBookDay({
        date,
        walk: walk as { rows: never[] },
        day,
        earlier: bars,
        basis: "INDEX",
        chooseContract: () => null,
        optionBars: () => [],
        onTime: () => true,
        settings,
        openingBalance: settings.capital,
      });
      const read = confluenceDay({ date, signals: book.signals, day, earlier: bars, minRoomR: settings.minRoomR });
      everything.push({ date, read });
      if (json) continue;
      const count = (d: string) => read.filter((s: Confluent) => s.confluence.decision === d).length;
      const best = preferredSignals(read).slice(0, top);
      console.log(
        `${date} │ ${String(walk.rows.length)} candles │ BUY_CE ${String(count("BUY_CE"))} BUY_PE ${String(count("BUY_PE"))} WAIT ${String(count("WAIT"))} CONFLICT ${String(count("CONFLICT"))} NO_TRADE ${String(count("NO_TRADE"))}`,
      );
      if (best.length === 0) console.log("  no preferred signal");
      best.forEach((s: Confluent, i: number) => console.log(confluentLine(i + 1, s)));
    } catch (error) {
      if (!json) console.log(`${date} │ skipped: ${(error as Error).message}`);
    }
  }

  // The earlier two thirds of the days and the last third, judged apart: a
  // layer that helps only in one of them has not shown anything.
  const split = everything.length >= 3 ? everything[Math.ceil((everything.length * 2) / 3)]?.date : undefined;
  const earlier = everything.filter((d) => split === undefined || d.date < split).flatMap((d) => d.read);
  const later = split === undefined ? [] : everything.filter((d) => d.date >= split).flatMap((d) => d.read);
  if (json) {
    console.log(
      JSON.stringify({
        from,
        to,
        settings,
        days: everything.map((d) => ({ date: d.date, preferred: preferredSignals(d.read).slice(0, top) })),
        split: split ?? null,
        earlier: bucketStats(earlier),
        later: bucketStats(later),
      }),
    );
    return;
  }
  console.log("");
  const span = (list: typeof everything) => `${list[0]?.date ?? "—"} … ${list.at(-1)?.date ?? "—"}, ${String(list.length)} day(s)`;
  bucketTable(
    `Each layer against the book's three conditions — ${span(split === undefined ? everything : everything.filter((d) => d.date < split))}`,
    bucketStats(earlier),
  );
  if (split !== undefined) {
    console.log("");
    bucketTable(`The same on the later days — ${span(everything.filter((d) => d.date >= split))}`, bucketStats(later));
  }
  console.log("");
  console.log("Index points in gross R (stop 1R, T2 2R; no charges or slippage): T2 at 33% only breaks even.");
  console.log("Order flow and liquidity: NO_DATA — candles cannot show footprint, delta, absorption or the order book (17.18).");
  console.log(`Settings ${JSON.stringify(settings)}; confluence version 1. Keeps nothing.`);
}

async function main(): Promise<void> {
  await client.connect();
  try {
    if (command === "signals") await runSignals();
    else if (command === "day") await runDay();
    else if (command === "compare") await runCompare();
    else if (command === "report") await runReport();
    else if (command === "check") await runCheck();
    else if (command === "status") await runStatus();
    else await runLive();
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
