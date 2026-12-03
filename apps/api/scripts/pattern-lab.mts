/**
 * PLAN.md 14.41 — the chart patterns of skill 1 (`research/
 * Chart_Patterns_Guide.pdf`), tested on the stored 5m index bars the way the
 * skill's "Tests before trusting it" asks. Every pattern comes from
 * `@neelkanth/core` chart-patterns — the same code the live chart draws with,
 * itself checked against the Python kit's counts (research/backtest_kit).
 *
 *   node --env-file=../../.env.local scripts/pattern-lab.mts --dns=1.1.1.1 [--random=20] [--write]
 *
 * Each pattern is run on the continuous 5m series (a pattern may start the
 * day before) and traded as an option bought: in at the next bar's open, the
 * pattern's own stop and target, out by 15:05, no entry after 14:30, one
 * trade of a kind at a time; skipped when the fill leaves the stop under
 * 0.5 ATR away (the kit's rule) or is already past the stop or the target.
 * Costs as every lab: 0.02% a round trip and 0.005% an hour of decay
 * (1-step ITM, 5+ days). Learn = first 60% of sessions, test = the rest.
 *
 * Variants, each one claim of the skill:
 *   V0  the spec as written
 *   V1  + the higher timeframe agrees (yesterday's close against the daily EMA 20)
 *   V2  + a planned reward:risk of at least 2
 *   V3  V1 and V2
 *   V4  flags: target 0.8 of the pole (the video) instead of 1.0 (the guide)
 *   V5  the "trap": a break that closes back inside within 6 bars, traded the
 *       other way, stop past the failed extreme, 2R
 * Also: how many of each pattern random walks built from the same bars
 * produce (the false-positive baseline); ±30% on k, the buffer and the
 * double-top tolerance. Holm across every test-period row.
 *
 * Research only: nothing in the order path reads it. --write regenerates
 * `packages/core/src/chart-pattern-verdicts.ts`, the live chart's labels.
 */
import dns from "node:dns";
import fs from "node:fs";
import { MongoClient } from "mongodb";
import {
  averageTrueRange,
  CHART_PATTERN_KINDS,
  detectChartPatterns,
  failedBreakout,
  type ChartPatternSettings,
  type ChartPatternSignal,
  type LevelBar,
} from "@neelkanth/core";
import {
  HISTORY_COST_PCT,
  HISTORY_DECAY_PCT_PER_HOUR,
  sessionsOf,
} from "../dist/learning/history-signals.js";
import {
  holmAdjust,
  meanPValue,
  sampleStdDev,
} from "../dist/validation/stats.js";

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
const RANDOM_RUNS = Number(args.get("random") ?? "20");
const WRITE = args.has("write");

const IST = 19_800_000;
const minuteOf = (ts: number): number =>
  Math.floor(((ts + IST) % 86_400_000) / 60_000);
const LAST_ENTRY = 14 * 60 + 30;
const TIME_EXIT = 15 * 60 + 5;
/** Fewer trades than this are not tested: p is 1 (two lucky trades are not evidence). */
const MIN_TESTED = 10;

/** Deterministic: the same report on every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Session {
  date: string;
  bars: LevelBar[];
}

/** A series of sessions laid end to end, with where each bar sits. */
interface Series {
  bars: LevelBar[];
  /** Session of each bar, and its index inside the session. */
  day: number[];
  pos: number[];
  sessions: Session[];
  cut: number;
}

function seriesOf(sessions: Session[]): Series {
  const bars: LevelBar[] = [];
  const day: number[] = [];
  const pos: number[] = [];
  sessions.forEach((s, d) =>
    s.bars.forEach((b, j) => {
      bars.push(b);
      day.push(d);
      pos.push(j);
    }),
  );
  return {
    bars,
    day,
    pos,
    sessions,
    cut: Math.floor(sessions.length * 0.6),
  };
}

/**
 * A drift-free random walk with the real bars' shapes: each bar's gap from
 * the previous close and its high, low and close relative to its open are
 * shuffled (session opens among session opens, so the overnight gaps stay
 * at the open), the closes' drift removed. Same timestamps as the real bars.
 */
function randomWalk(s: Series, rand: () => number): Series {
  type Shape = { gap: number; hi: number; lo: number; cl: number };
  const shapes: Shape[] = s.bars.map((b, i) => {
    const prev = s.bars[i - 1];
    return {
      gap: prev === undefined ? 0 : Math.log(b.open / prev.close),
      hi: Math.log(b.high / b.open),
      lo: Math.log(b.low / b.open),
      cl: Math.log(b.close / b.open),
    };
  });
  const shuffle = (xs: Shape[]) => {
    for (let i = xs.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rand() * (i + 1));
      [xs[i], xs[j]] = [xs[j] as Shape, xs[i] as Shape];
    }
    return xs;
  };
  const opens = shuffle(shapes.filter((_, i) => s.pos[i] === 0));
  const rest = shuffle(shapes.filter((_, i) => s.pos[i] !== 0));
  const drift =
    shapes.reduce((a, x) => a + x.gap + x.cl, 0) / Math.max(1, shapes.length);
  let oi = 0;
  let ri = 0;
  let close = s.bars[0]?.open ?? 1;
  const bars = s.bars.map((b, i) => {
    const x =
      (s.pos[i] === 0 ? opens[oi++] : rest[ri++]) ??
      ({ gap: 0, hi: 0, lo: 0, cl: 0 } as Shape);
    const open = close * Math.exp(x.gap - drift / 2);
    const c = open * Math.exp(x.cl - drift / 2);
    const bar = {
      ts: b.ts,
      open,
      high: open * Math.exp(Math.max(x.hi, x.cl, 0)),
      low: open * Math.exp(Math.min(x.lo, x.cl, 0)),
      close: c,
    };
    close = c;
    return bar;
  });
  const sessions: Session[] = s.sessions.map((x) => ({
    date: x.date,
    bars: [],
  }));
  bars.forEach((b, i) => sessions[s.day[i] ?? 0]?.bars.push(b));
  return { ...s, bars, sessions };
}

interface Trade {
  net: number;
  exit: number;
}

/** An option bought at the next bar's open; the pattern's stop and target; out by 15:05. */
function trade(
  s: Series,
  i: number,
  dir: 1 | -1,
  stop: number,
  target: number,
  atr: number,
): Trade | null {
  const first = s.bars[i + 1];
  if (first === undefined || s.day[i + 1] !== s.day[i]) return null;
  if (minuteOf(first.ts) > LAST_ENTRY) return null;
  const entry = first.open;
  if (
    dir === 1
      ? entry <= stop || entry >= target
      : entry >= stop || entry <= target
  )
    return null;
  if (Math.abs(entry - stop) < 0.5 * atr) return null;
  for (let k = i + 1; k < s.bars.length && s.day[k] === s.day[i]; k += 1) {
    const b = s.bars[k];
    if (b === undefined) break;
    const held = minuteOf(b.ts) + 5 - minuteOf(first.ts);
    const net = (exit: number) =>
      ((dir * (exit - entry)) / entry) * 100 -
      HISTORY_COST_PCT -
      (HISTORY_DECAY_PCT_PER_HOUR * held) / 60;
    if (dir === 1 ? b.low <= stop : b.high >= stop)
      return { net: net(stop), exit: k };
    if (dir === 1 ? b.high >= target : b.low <= target)
      return { net: net(target), exit: k };
    if (minuteOf(b.ts) >= TIME_EXIT) return { net: net(b.close), exit: k };
  }
  return null;
}

/** Yesterday's close against the EMA 20 of daily closes: +1 above, −1 below. */
function dailyBias(s: Series): number[] {
  const closes = s.sessions.map((x) => x.bars.at(-1)?.close ?? 0);
  const k = 2 / 21;
  /** The EMA of closes up to the day before the one being judged. */
  let e: number | null = null;
  const bias: number[] = [];
  closes.forEach((c, d) => {
    const prev = closes[d - 1];
    bias.push(e === null || prev === undefined ? 0 : Math.sign(prev - e));
    e = e === null ? c : c * k + e * (1 - k);
  });
  return bias;
}

interface Stats {
  n: number;
  win: number;
  avgWin: number;
  avgLoss: number;
  mean: number;
  pf: number;
  maxDD: number;
  p: number;
}
function stats(xs: readonly number[]): Stats {
  const w = xs.filter((x) => x > 0);
  const lo = xs.filter((x) => x <= 0);
  const gw = w.reduce((a, b) => a + b, 0);
  const gl = -lo.reduce((a, b) => a + b, 0);
  const mean = xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
  let eq = 0;
  let peak = 0;
  let maxDD = 0;
  for (const x of xs) {
    eq += x;
    peak = Math.max(peak, eq);
    maxDD = Math.max(maxDD, peak - eq);
  }
  return {
    n: xs.length,
    win: xs.length > 0 ? (100 * w.length) / xs.length : 0,
    avgWin: w.length > 0 ? gw / w.length : 0,
    avgLoss: lo.length > 0 ? -gl / lo.length : 0,
    mean,
    pf: gl > 0 ? gw / gl : gw > 0 ? Infinity : 0,
    maxDD,
    p:
      xs.length >= MIN_TESTED
        ? meanPValue(mean, sampleStdDev(xs), xs.length, 0, "greater")
        : 1,
  };
}

type Variant = "V0" | "V1" | "V2" | "V3" | "V4" | "V5";
const VARIANTS: Record<Variant, string> = {
  V0: "the spec",
  V1: "+ daily trend agrees",
  V2: "+ reward:risk ≥ 2",
  V3: "+ both",
  V4: "flags: target 0.8 × pole",
  V5: "trap: failed break, other way",
};

/** Every variant's trades for one series, by variant and kind, learn and test. */
function run(
  s: Series,
  settings: Partial<ChartPatternSettings> = {},
  variants: readonly Variant[] = ["V0", "V1", "V2", "V3", "V4", "V5"],
): {
  signals: ChartPatternSignal[];
  trades: Map<string, { learn: number[]; test: number[] }>;
} {
  const atr = averageTrueRange(s.bars);
  const signals = detectChartPatterns(s.bars, settings);
  const bias = dailyBias(s);
  const trades = new Map<string, { learn: number[]; test: number[] }>();
  const push = (key: string, i: number, t: Trade | null) => {
    if (t === null) return;
    const row = trades.get(key) ?? { learn: [], test: [] };
    row[(s.day[i] ?? 0) < s.cut ? "learn" : "test"].push(t.net);
    trades.set(key, row);
  };
  const book = (
    variant: Variant,
    list: Array<{
      kind: string;
      index: number;
      direction: 1 | -1;
      stop: number;
      target: number;
    }>,
  ) => {
    const busy = new Map<string, number>();
    for (const x of list) {
      if (x.index <= (busy.get(x.kind) ?? -1)) continue;
      const t = trade(
        s,
        x.index,
        x.direction,
        x.stop,
        x.target,
        atr[x.index] ?? 0,
      );
      if (t === null) continue;
      busy.set(x.kind, t.exit);
      push(`${variant}|${x.kind}`, x.index, t);
      push(`${variant}|ALL`, x.index, t);
    }
  };
  const agrees = (x: ChartPatternSignal) =>
    bias[s.day[x.index] ?? 0] === x.direction;
  for (const v of variants) {
    if (v === "V0") book(v, signals);
    if (v === "V1") book(v, signals.filter(agrees));
    if (v === "V2")
      book(
        v,
        signals.filter((x) => x.rr >= 2),
      );
    if (v === "V3")
      book(
        v,
        signals.filter((x) => agrees(x) && x.rr >= 2),
      );
    if (v === "V4")
      book(
        v,
        detectChartPatterns(s.bars, {
          ...settings,
          flagTargetRatio: 0.8,
        }).filter((x) => x.kind === "BULL_FLAG" || x.kind === "BEAR_FLAG"),
      );
    if (v === "V5")
      book(
        v,
        signals
          .map((x) => failedBreakout(s.bars, atr, x))
          .filter((x): x is NonNullable<typeof x> => x !== null)
          .sort((a, b) => a.index - b.index),
      );
  }
  return { signals, trades };
}

const client = new MongoClient(process.env["MONGO_URI"] ?? "");
await client.connect();
const db = client.db("neelkanth_research");

interface Row {
  underlying: string;
  variant: Variant;
  kind: string;
  learn: Stats;
  test: Stats;
}
const rows: Row[] = [];
const counts: Array<{
  underlying: string;
  kind: string;
  real: number;
  random: number;
  bars: number;
}> = [];
const randomRows: Array<{
  underlying: string;
  kind: string;
  test: Stats;
  learn: Stats;
}> = [];
const sensitivity: string[] = [];

for (const [underlying, symbol] of [
  ["NIFTY", "NSE:NIFTY50-INDEX"],
  ["BANKNIFTY", "NSE:NIFTYBANK-INDEX"],
] as const) {
  const candles = await db
    .collection("candles")
    .find(
      { symbol, interval: "5m" },
      { projection: { _id: 0, ts: 1, open: 1, high: 1, low: 1, close: 1 } },
    )
    .toArray();
  const series = seriesOf(
    sessionsOf(candles as unknown as LevelBar[]) as Session[],
  );
  console.log(
    `\n${underlying}: ${String(series.sessions.length)} sessions ${series.sessions[0]?.date ?? ""} → ${series.sessions.at(-1)?.date ?? ""}, ${String(series.bars.length)} bars; test from ${series.sessions[series.cut]?.date ?? ""}`,
  );

  const real = run(series);
  for (const [key, r] of real.trades) {
    const [variant, kind] = key.split("|") as [Variant, string];
    rows.push({
      underlying,
      variant,
      kind,
      learn: stats(r.learn),
      test: stats(r.test),
    });
  }

  // The false-positive baseline: the same detector on random walks.
  const rand = rng(underlying === "NIFTY" ? 101 : 202);
  const rCount = new Map<string, number>();
  const rTrades = new Map<string, { learn: number[]; test: number[] }>();
  for (let r = 0; r < RANDOM_RUNS; r += 1) {
    const walk = randomWalk(series, rand);
    const out = run(walk, {}, ["V0"]);
    for (const x of out.signals)
      rCount.set(x.kind, (rCount.get(x.kind) ?? 0) + 1);
    for (const [key, t] of out.trades) {
      const acc = rTrades.get(key) ?? { learn: [], test: [] };
      acc.learn.push(...t.learn);
      acc.test.push(...t.test);
      rTrades.set(key, acc);
    }
  }
  for (const kind of CHART_PATTERN_KINDS)
    counts.push({
      underlying,
      kind,
      real: real.signals.filter((x) => x.kind === kind).length,
      random: (rCount.get(kind) ?? 0) / Math.max(1, RANDOM_RUNS),
      bars: series.bars.length,
    });
  for (const [key, t] of rTrades)
    randomRows.push({
      underlying,
      kind: key.split("|")[1] ?? key,
      learn: stats(t.learn),
      test: stats(t.test),
    });

  // ±30% on k, the buffer and the double-top tolerance: V0, all patterns.
  for (const [name, base] of [
    ["k", 2],
    ["buffer", 0.1],
    ["tolerance", 0.5],
  ] as const)
    for (const f of [0.7, 1.3]) {
      const out = run(series, { [name]: base * f }, ["V0"]);
      const all = out.trades.get("V0|ALL") ?? { learn: [], test: [] };
      const L = stats(all.learn);
      const T = stats(all.test);
      sensitivity.push(
        `${underlying.padEnd(10)} ${`${name} ×${String(f)}`.padEnd(16)} ${String(out.signals.length).padStart(5)} found  learn n ${String(L.n).padStart(4)} PF ${L.pf.toFixed(2)} mean ${L.mean.toFixed(3)}%  | test n ${String(T.n).padStart(4)} PF ${T.pf.toFixed(2)} mean ${T.mean.toFixed(3)}%`,
      );
    }
}
await client.close();

// --- Report ---
const holm = holmAdjust(rows.map((r) => r.test.p));
const order = (k: string) =>
  k === "ALL"
    ? -1
    : CHART_PATTERN_KINDS.indexOf(k as (typeof CHART_PATTERN_KINDS)[number]);
const fmt = (s: Stats) =>
  `${String(s.n).padStart(4)} ${s.win.toFixed(0).padStart(3)}% ${s.avgWin.toFixed(3).padStart(6)} ${s.avgLoss.toFixed(3).padStart(7)} ${s.mean.toFixed(3).padStart(7)} ${(Number.isFinite(s.pf) ? s.pf.toFixed(2) : "inf").padStart(5)} ${s.maxDD.toFixed(2).padStart(6)}`;

console.log(
  "\n1. HOW OFTEN EACH PATTERN APPEARS — per 1000 bars, real bars vs random walks built from them (the false-positive baseline)",
);
console.log(
  "underlying  pattern                     real   random   real/random",
);
for (const c of counts) {
  const per = (x: number) => (1000 * x) / c.bars;
  console.log(
    `${c.underlying.padEnd(10)}  ${c.kind.padEnd(24)} ${per(c.real).toFixed(2).padStart(6)}  ${per(c.random).toFixed(2).padStart(7)}   ${(c.random > 0 ? c.real / c.random : 0).toFixed(2).padStart(6)}  (${String(c.real)} found)`,
  );
}

console.log(
  "\n2. AS OPTION TRADES AFTER COSTS — % of the index per trade; win, avg win, avg loss, mean, PF, max drawdown (sum of %); p is 1 under 10 trades",
);
for (const variant of Object.keys(VARIANTS) as Variant[]) {
  console.log(`\n  ${variant} ${VARIANTS[variant]}`);
  console.log(
    "  underlying  pattern                  learn:  n   win   avgW    avgL    mean    PF    maxDD | test:   n   win   avgW    avgL    mean    PF    maxDD   Holm p",
  );
  rows
    .map((r, i) => ({ r, h: holm[i] ?? 1 }))
    .filter(({ r }) => r.variant === variant)
    .sort(
      (a, b) =>
        a.r.underlying.localeCompare(b.r.underlying) ||
        order(a.r.kind) - order(b.r.kind),
    )
    .forEach(({ r, h }) =>
      console.log(
        `  ${r.underlying.padEnd(10)}  ${r.kind.padEnd(22)}  ${fmt(r.learn)} | ${fmt(r.test)}   ${h.toFixed(3)}`,
      ),
    );
}

console.log(
  "\n3. THE SAME TRADES ON RANDOM WALKS (V0) — what the rules make where there is nothing to find",
);
for (const r of randomRows
  .slice()
  .sort(
    (a, b) =>
      a.underlying.localeCompare(b.underlying) || order(a.kind) - order(b.kind),
  ))
  console.log(
    `  ${r.underlying.padEnd(10)}  ${r.kind.padEnd(22)}  ${fmt(r.learn)} | ${fmt(r.test)}`,
  );

console.log("\n4. SENSITIVITY — V0, all patterns, each setting ±30%");
for (const line of sensitivity) console.log("  " + line);

// --- Verdicts for the live chart ---
if (WRITE) {
  const verdicts: Record<string, { tradable: boolean; summary: string }> = {};
  const name = (u: string) => (u === "BANKNIFTY" ? "BANK NIFTY" : u);
  for (const kind of CHART_PATTERN_KINDS) {
    const parts: string[] = [];
    let tradable = true;
    for (const underlying of ["NIFTY", "BANKNIFTY"]) {
      const i = rows.findIndex(
        (r) =>
          r.underlying === underlying && r.variant === "V0" && r.kind === kind,
      );
      const r = rows[i];
      const c = counts.find(
        (x) => x.underlying === underlying && x.kind === kind,
      );
      const seen =
        c === undefined
          ? ""
          : `found ${String(c.real)} times (random walks: ${c.random.toFixed(0)})`;
      if (r === undefined) {
        tradable = false;
        parts.push(`${name(underlying)} ${seen}, no trade it could take`);
        continue;
      }
      const ok = r.learn.pf > 1 && r.test.pf > 1 && (holm[i] ?? 1) < 0.05;
      tradable = tradable && ok;
      parts.push(
        `${name(underlying)} ${seen}; as an option trade PF ${r.learn.pf.toFixed(2)} learn / ${r.test.pf.toFixed(2)} test after costs, ${r.test.win.toFixed(0)}% won on test (${String(r.learn.n + r.test.n)} trades${ok ? "" : ", no edge"})`,
      );
    }
    verdicts[kind] = {
      tradable,
      summary: `${parts.join("; ")}.`,
    };
  }
  const file = new URL(
    "../../../packages/core/src/chart-pattern-verdicts.ts",
    import.meta.url,
  );
  const body =
    `/**\n * What the 14.41 backtest found for each chart pattern of skill 1 — GENERATED\n * by \`apps/api/scripts/pattern-lab.mts --write\` on ${new Date().toISOString().slice(0, 10)}; do not edit by hand,\n * rerun the lab. The live chart labels each pattern it draws with these words.\n */\n` +
    `export const CHART_PATTERN_VERDICTS: Readonly<Record<string, { tradable: boolean; summary: string }>> = ${JSON.stringify(verdicts, null, 2)};\n`;
  fs.writeFileSync(file, body);
  console.log(`\nwrote ${file.pathname}`);
}
