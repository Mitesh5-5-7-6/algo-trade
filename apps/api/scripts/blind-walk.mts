/**
 * The blind walk — one session through the Time Machine, candle by candle
 * (Phase 17, task 17.10; operator request 2026-12-07).
 *
 * At every 5-minute close from 09:15 to 15:20 it sets a CE plan (long the
 * index) and a PE plan (short it) from the bars up to that candle alone,
 * asks the Time Machine for each plan's odds — drawn only from the sessions
 * before the day — and only once every plan is set reads the rest of the day
 * to say what really happened to each.
 *
 *   node --env-file=../../.env.local scripts/blind-walk.mts \
 *     --symbol=NSE:NIFTY50-INDEX --date=2026-12-07 \
 *     [--swing-bars=3] [--atr-period=14] [--min-stop-atr=1] [--target-r=2] \
 *     [--replays=10000] [--seed=0] [--window=1] [--pool-sessions=60] \
 *     [--db=neelkanth_research] [--dns=1.1.1.1] [--json]
 *
 * Reads `candles` and keeps nothing. Any database but the research one or a
 * scratch one is refused before anything connects: `refusing "<name>": …`.
 *
 * A session still running is walked to its last closed candle: a bar still
 * forming, or one a backfill stored before it closed, is left out with every
 * bar after it, and a plan the day has not yet settled stays OPEN.
 *
 * Each plan's odds are exactly what `odds.mts` prints for it, given the same
 * --pool-sessions, --replays, --seed and --window, and --time set to the
 * row's "at", the candle's time plus five minutes: `--json` carries every
 * plan's fingerprint.
 *
 * Runs the BUILT code: `pnpm build` first, as for odds.
 */
import dns from "node:dns";
import { MongoClient } from "mongodb";
import { CandlesRepository, DEFAULT_GLOBAL_SETTINGS } from "@neelkanth/db";
import { IST_OFFSET_MS, istDateKey, istDayStart } from "@neelkanth/core";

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

function required(name: string): string {
  const value = args.get(name);
  if (value === undefined || value === "true")
    throw new Error(`--${name}=<value> is required`);
  return value;
}
function number(name: string, fallback: string): number {
  const raw = args.get(name) ?? fallback;
  const value = Number(raw);
  if (raw === "true" || !Number.isFinite(value))
    throw new Error(`--${name}=<number> is required; got "${raw}"`);
  return value;
}

// The research database or a scratch one, nothing else — decided from the
// names alone, before connecting, as setup odds does. --db wins over the one
// MONGO_URI names.
const RESEARCH = /^(neelkanth_research|neelkanth_(it|ci)_.+)$/;
const uri = process.env["MONGO_URI"];
if (!uri) throw new Error("MONGO_URI is not set");
const client = new MongoClient(uri);
const db = client.db(args.get("db"));
if (!RESEARCH.test(db.databaseName))
  throw new Error(
    `refusing "${db.databaseName}": the blind walk reads only neelkanth_research or a scratch neelkanth_it_*/neelkanth_ci_* database`,
  );
const { blindWalk, closedBars, DEFAULT_BLIND_WALK_RULE } =
  await import("../dist/odds/blind-walk.js");
const { loadCandlesBefore } = await import("../dist/odds/store.js");

const symbol = required("symbol");
const date = required("date");
if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
  throw new Error(`--date is an IST date, YYYY-MM-DD; got "${date}"`);
const rule = {
  swingBars: number("swing-bars", String(DEFAULT_BLIND_WALK_RULE.swingBars)),
  atrPeriod: number("atr-period", String(DEFAULT_BLIND_WALK_RULE.atrPeriod)),
  minStopAtr: number(
    "min-stop-atr",
    String(DEFAULT_BLIND_WALK_RULE.minStopAtr),
  ),
  targetR: number("target-r", String(DEFAULT_BLIND_WALK_RULE.targetR)),
};
const poolSessions = args.get("pool-sessions");
const resolvers = (args.get("dns") ?? "").split(",").filter(Boolean);
if (resolvers.length > 0) dns.setServers(resolvers);

const price = (n: number): string => n.toFixed(2);
/** The Time Machine's verdicts, best first, to list them in one order. */
const VERDICTS = [
  "FAVOURABLE_STRONG",
  "FAVOURABLE",
  "NEAR_BREAK_EVEN",
  "UNFAVOURABLE",
  "UNFAVOURABLE_STRONG",
  "NO_DECIDED_OUTCOMES",
];
const istClock = (ts: number): string =>
  new Date(ts + IST_OFFSET_MS).toISOString().slice(11, 16);
const pct = (count: number, of: number): string =>
  `${((count / of) * 100).toFixed(1)}%`;
const share = (s: number): string => `${(s * 100).toFixed(1)}%`;
const line = (label: string, value: string): void => {
  console.log(`${label.padEnd(15)}${value}`);
};

await client.connect();
try {
  const earlier = await loadCandlesBefore(db, [symbol], "5m", date);
  const dayStart = istDayStart(date);
  const held = await new CandlesRepository(db).findRange(
    symbol,
    "5m",
    dayStart,
    dayStart + 86_400_000,
  );
  // A bar whose five minutes are not over has not closed, nor has one a
  // backfill stored before they were: no plan is set on it and none is
  // graded by it.
  const { closed: day, forming } = closedBars(held, Date.now());

  const walk = await blindWalk({
    symbol,
    date,
    earlier,
    day,
    rule,
    resampling: {
      replays: number("replays", "10000"),
      seed: number("seed", "0"),
      window: number("window", "1"),
    },
    ...(poolSessions === undefined
      ? {}
      : { lookbackSessions: number("pool-sessions", poolSessions) }),
    hours: DEFAULT_GLOBAL_SETTINGS.marketHours,
    allocatedCapital: 1_000_000,
    limits: DEFAULT_GLOBAL_SETTINGS.globalRiskLimits,
  });

  if (args.get("json") === "true") {
    console.log(JSON.stringify(walk));
  } else {
    const { manifest, rows, summary } = walk;
    const { pool } = manifest;
    const first = rows[0];
    const last = rows.at(-1);
    line("database", db.databaseName);
    line(
      "walk",
      `${symbol} ${date}: ${String(rows.length)} candles, ${first?.candle ?? "—"} .. ${last?.candle ?? "—"}, each planned when it closed (${first?.time ?? "—"} .. ${last?.time ?? "—"}); ${manifest.complete ? "the session complete" : istDateKey(Date.now()) === date ? `the session still running — ${String(manifest.dayBars)} of ${String(pool.barsPerSession)} bars closed, plans it has not settled OPEN` : `only ${String(manifest.dayBars)} of ${String(pool.barsPerSession)} bars stored — plans they do not settle are left OPEN`}`,
    );
    const firstForming = forming[0];
    if (firstForming !== undefined)
      line(
        "forming",
        `${String(forming.length)} bar${forming.length === 1 ? "" : "s"} from ${istClock(firstForming.ts)} left out: still forming, or stored before it closed (backfill again once it has)`,
      );
    line(
      "rule",
      `entry at the candle's close; CE stop at the lowest low of the day's last ${String(rule.swingBars)} candles (fewer at the open), PE stop at the highest high, moved out to ${String(rule.minStopAtr)} ATR(${String(rule.atrPeriod)}) from the entry when nearer; target ${String(rule.targetR)}R from the stop rounded to the paisa; a candle touching a level reaches it, and one reaching both counts as the stop (marked both), in the replays and in what happened`,
    );
    line(
      "basis",
      "the underlying's own bars — CE is a long plan on the index, PE a short one, not an option's premium; R is gross, in index points, with no charges or slippage",
    );
    line(
      "blind",
      `each plan is set from the bars up to its candle and its odds drawn only from sessions before ${date}; the bars after a candle are read only to grade it, once every plan is set`,
    );
    line(
      "pool",
      `${String(pool.sessions)} full sessions (${pool.dates[0] ?? "—"} .. ${pool.dates.at(-1) ?? "—"}), ${String(pool.barsPerSession)} bars each, ${JSON.stringify(pool.sources)}${manifest.poolFrozenCloses > 0 ? `; ${String(manifest.poolFrozenCloses)} of them end frozen (bars before the last that did not move), so the late candles' replays draw those too` : ""}`,
    );
    line(
      "left out",
      pool.excluded.length === 0
        ? "none"
        : pool.excluded
            .map((e) => `${e.date} ${e.reason} (${String(e.bars)} bars)`)
            .join(", "),
    );
    line(
      "resampled",
      `${String(manifest.resampling.replays)} replays a plan, seed ${String(manifest.resampling.seed)}, window ±${String(manifest.resampling.window)}`,
    );
    line(
      "odds",
      `target, stop and neither are shares of all the replays; edge is the target's share of the replays that reach a level, less the ${share(1 / (1 + rule.targetR))} a ${String(rule.targetR)}R target needs to break even, in points: the Time Machine calls a plan near break-even within ±5, favourable or unfavourable past that, strongly so past ±15`,
    );
    console.log("");

    // A day that ended frozen had its last outcomes decided by one print.
    const frozen = manifest.frozenClose;
    const lastBar = day.at(-1);
    const lastCandle =
      frozen !== null && lastBar !== undefined ? istClock(lastBar.ts) : null;
    type Outcome = (typeof rows)[number]["ce"]["outcome"];
    const byPrint = (o: Outcome): boolean =>
      (o.kind === "TARGET" || o.kind === "STOP") && o.at === lastCandle;
    const happened = (o: Outcome): string => {
      const mark = byPrint(o) ? "*" : "";
      switch (o.kind) {
        case "TARGET":
          return `target ${o.at}${mark}`;
        case "STOP":
          return `stop ${o.at}${o.gap ? " gap" : ""}${o.both ? " both" : ""}${mark}`;
        case "NEITHER":
          return `neither ${o.closeR >= 0 ? "+" : ""}${o.closeR.toFixed(2)}R`;
        case "OPEN":
          return "open";
      }
    };
    const edge = (points: number | null): string =>
      points === null ? "—" : `${points >= 0 ? "+" : ""}${points.toFixed(1)}`;
    const side = (s: (typeof rows)[number]["ce"]): string =>
      `${price(s.stop).padStart(9)} ${price(s.target).padStart(9)} │ ${pct(s.odds.targetFirst, s.odds.replays).padStart(6)} ${pct(s.odds.stopFirst, s.odds.replays).padStart(6)} ${pct(s.odds.neither, s.odds.replays).padStart(7)} ${edge(s.odds.edgePoints).padStart(6)} │ ${happened(s.outcome).padEnd(20)}`;
    const head = (name: string): string =>
      `${`${name} stop`.padStart(9)} ${"target".padStart(9)} │ ${"target".padStart(6)} ${"stop".padStart(6)} ${"neither".padStart(7)} ${"edge".padStart(6)} │ ${"happened".padEnd(20)}`;
    // "at" is when the plans were set, the candle's close: odds.mts --time.
    console.log(
      `candle ${"at".padStart(5)} ${"close".padStart(9)} ${"ATR".padStart(6)} │ ${head("CE")} │ ${head("PE")}`,
    );
    for (const row of rows)
      console.log(
        `${row.candle.padEnd(6)} ${row.time.padStart(5)} ${price(row.close).padStart(9)} ${row.atr.toFixed(2).padStart(6)} │ ${side(row.ce)} │ ${side(row.pe)}`,
      );
    console.log("");

    for (const [name, s] of [
      ["CE", summary.ce],
      ["PE", summary.pe],
    ] as const) {
      const sides = rows.map((row) => (name === "CE" ? row.ce : row.pe));
      // The candles that decided them: one candle can decide many plans.
      const on = (kind: "TARGET" | "STOP"): string => {
        const at = new Set(
          sides.flatMap((x) => (x.outcome.kind === kind ? [x.outcome.at] : [])),
        );
        return `on ${String(at.size)} candle${at.size === 1 ? "" : "s"}`;
      };
      const both = sides.filter(
        (x) => x.outcome.kind === "STOP" && x.outcome.both,
      ).length;
      const of = (n: number, more = ""): string =>
        `${String(n)} (${pct(n, Math.max(1, s.plans))}${more})`;
      const verdicts = new Map<string, number>();
      for (const x of sides)
        verdicts.set(x.odds.verdict, (verdicts.get(x.odds.verdict) ?? 0) + 1);
      line(
        name,
        `${String(s.plans)} plans on one session — the replays' odds, averaged: target first ${share(s.meanOdds.target)}, stop first ${share(s.meanOdds.stop)}, neither ${share(s.meanOdds.neither)}; the Time Machine's verdicts: ${[
          ...verdicts,
        ]
          .sort(([a], [b]) => VERDICTS.indexOf(a) - VERDICTS.indexOf(b))
          .map(([v, n]) => `${v} ${String(n)}`)
          .join(
            ", ",
          )}; what happened on this one path: target first ${of(s.happened.target, `, ${on("TARGET")}`)}, stop first ${of(s.happened.stop, `, ${on("STOP")}${both > 0 ? `, ${String(both)} of them on a candle that reached the target too` : ""}`)}, neither ${of(s.happened.neither)}, open ${of(s.happened.open)}`,
      );
    }
    if (frozen !== null && lastCandle !== null) {
      const decided = (pick: "ce" | "pe"): string =>
        String(rows.filter((row) => byPrint(row[pick].outcome)).length);
      line(
        "close",
        `the ${String(frozen.bars)} candles from ${frozen.from} did not move (high = low), and the ${lastCandle} one went ${frozen.lastMove >= 0 ? "+" : ""}${frozen.lastMove.toFixed(2)} points in one stroke, as a closing price set in one print would: the plans set on the frozen candles stand on a price that did not move, ${decided("ce")} CE and ${decided("pe")} PE outcomes (marked *) were decided by the ${lastCandle} bar alone, and every "neither" is measured from its close`,
      );
    }
    line(
      "limits",
      "each resampled bar is drawn on its own, so a replayed day has no momentum or volatility clustering: the odds read none of this day's trend, only the pool's average move at each time of day, which can set a CE and a PE plan with mirror-image levels several points apart; a candle's CE and PE plans are scored on the same replayed days; expiry days are not separated; replays are not independent observations; one day's plans share one path, so what happened is one day, not that many independent trials, and no test of the odds",
    );
    line("fingerprint", walk.fingerprint);
    line("kept", "nothing (reads only)");
  }
} finally {
  await client.close();
}
