/**
 * PLAN.md 14.35 — the levels, lines, areas and chart patterns professional
 * intraday traders draw, tested on the stored 5m index bars (operator request
 * 2026-12-01). Every definition comes from `@neelkanth/core` chart-levels —
 * the same code the live chart draws with.
 *
 *   node --env-file=../../.env.local scripts/chart-lab.mts --dns=1.1.1.1 [--placebo=100] [--write]
 *
 * Two questions per item, asked on the first 60% of sessions (learn) and
 * again on the last 40% it never saw (test):
 *
 * 1. Reaction (Osler 2000): when price comes to the level, does it turn back
 *    more often than at made-up levels near it? An approach is a bar that
 *    reaches within 0.03% of the level from a close beyond it; it BOUNCES if
 *    price then moves 0.15% back before going 0.15% through, BREAKS if the
 *    other way round, within an hour. The placebo moves every level by a
 *    random 0.25–1.0% up or down, 100 times; p is the share of placebo runs
 *    whose bounce rate reaches the real one.
 * 2. Trade: an option bought on it, after costs — a bounce (the touch bar
 *    closes back on its side) or a break (a close through it), stop 0.15%
 *    beyond the level, target twice the risk, out by 15:05, one a day per
 *    item and direction. Costs as every lab: 0.02% a round trip and
 *    0.005% an hour of decay (1-step ITM, 5+ days).
 *
 * Holm across every test-period p-value of each kind. --write regenerates
 * `packages/core/src/chart-verdicts.ts`, what the live chart labels each item
 * with. Research only: nothing in the order path reads it.
 */
import dns from "node:dns";
import fs from "node:fs";
import { MongoClient } from "mongodb";
import {
  candlePatternAt,
  dailyLevels,
  doublePatternAt,
  istMinuteOfDay,
  lineValueAt,
  noiseBounds,
  noiseSigma,
  roundLevelsNear,
  roundStepFor,
  sessionLevels,
  swingPoints,
  trendlinesAsOf,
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
const PLACEBO_RUNS = Number(args.get("placebo") ?? "100");
const WRITE = args.has("write");

const BAND = 0.0003; // within 0.03% counts as reaching the level
const MOVE = 0.0015; // 0.15% away or through decides it
const HORIZON = 12; // bars: one hour
const IST = 19_800_000;
const minuteOf = (ts: number): number =>
  Math.floor(((ts + IST) % 86_400_000) / 60_000);
const LAST_ENTRY = 14 * 60 + 30;
const TIME_EXIT = 15 * 60 + 5;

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
  prevClose: number | null;
}

/** A level on one session: its value at each bar (static or moving), and from when it is known. */
interface LevelSeries {
  family: string;
  values: (number | null)[];
}

const EMA_PERIODS = [9, 20, 21] as const;

/** Every family's level series for one session. */
function levelsOf(
  sessions: readonly Session[],
  d: number,
  ema: Map<number, number[]>,
  dayStart: number,
): LevelSeries[] {
  const day = sessions[d];
  const prev = sessions[d - 1];
  if (day === undefined || prev === undefined) return [];
  const n = day.bars.length;
  const flat = (v: number, from = 0): (number | null)[] =>
    Array.from({ length: n }, (_, j) => (j >= from ? v : null));
  const out: LevelSeries[] = [];
  const add = (family: string, values: (number | null)[]) =>
    out.push({ family, values });
  const p = {
    high: Math.max(...prev.bars.map((b) => b.high)),
    low: Math.min(...prev.bars.map((b) => b.low)),
    close: prev.bars.at(-1)?.close ?? 0,
  };
  const L = dailyLevels(p);
  for (const v of [L.pdh, L.pdl, L.pdc]) add("PREV_DAY", flat(v));
  for (const v of [L.pivot, L.r1, L.s1, L.r2, L.s2])
    add("FLOOR_PIVOTS", flat(v));
  for (const v of [L.bc, L.tc]) add("CPR", flat(v));
  for (const v of [L.camH3, L.camL3, L.camH4, L.camL4])
    add("CAMARILLA", flat(v));
  const open = day.bars[0]?.open ?? 0;
  add("TODAY_OPEN", flat(open, 1));
  for (const v of roundLevelsNear(open, roundStepFor(open), 3))
    add("ROUND_NUMBERS", flat(v));
  const or = sessionLevels(day.bars.slice(0, 3));
  if (or?.orHigh != null && or.orLow !== null) {
    add("OPENING_RANGE_15", flat(or.orHigh, 3));
    add("OPENING_RANGE_15", flat(or.orLow, 3));
  }
  const ib = sessionLevels(day.bars.slice(0, 12));
  if (ib?.ibHigh != null && ib.ibLow !== null) {
    add("INITIAL_BALANCE", flat(ib.ibHigh, 12));
    add("INITIAL_BALANCE", flat(ib.ibLow, 12));
  }
  // The previous week's high and low: sessions of the last completed ISO week.
  const week = (date: string) => {
    const t = new Date(`${date}T00:00:00Z`);
    const monday = new Date(t);
    monday.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
    return monday.toISOString().slice(0, 10);
  };
  const thisWeek = week(day.date);
  const lastWeek = sessions
    .slice(Math.max(0, d - 10), d)
    .filter((s) => week(s.date) !== thisWeek);
  const lastWeekKey =
    lastWeek.length > 0 ? week(lastWeek.at(-1)?.date ?? "") : null;
  const pw = lastWeek.filter((s) => week(s.date) === lastWeekKey);
  if (pw.length > 0) {
    add(
      "PREV_WEEK",
      flat(Math.max(...pw.flatMap((s) => s.bars.map((b) => b.high)))),
    );
    add(
      "PREV_WEEK",
      flat(Math.min(...pw.flatMap((s) => s.bars.map((b) => b.low)))),
    );
  }
  // Intraday swing structure: the last confirmed swing high and low.
  const swings = swingPoints(day.bars, 2);
  const lastSwing = (kind: "HIGH" | "LOW") =>
    Array.from({ length: n }, (_, j) => {
      const s = swings
        .filter((x) => x.kind === kind && x.confirmedAt <= j - 1)
        .at(-1);
      return s?.price ?? null;
    });
  add("SWING_LEVELS", lastSwing("HIGH"));
  add("SWING_LEVELS", lastSwing("LOW"));
  // Trendlines through the last two rising lows / falling highs known at each bar.
  for (const kind of ["SUPPORT", "RESISTANCE"] as const)
    add(
      "TRENDLINES",
      Array.from({ length: n }, (_, j) => {
        const line = trendlinesAsOf(swings, j - 1).find((l) => l.kind === kind);
        return line === undefined ? null : lineValueAt(line, j);
      }),
    );
  // Moving averages as dynamic support/resistance: the value at the PREVIOUS close.
  for (const period of [20] as const) {
    const series = ema.get(period);
    if (series !== undefined)
      add(
        "EMA20",
        Array.from({ length: n }, (_, j) =>
          j >= 1 ? (series[dayStart + j - 1] ?? null) : null,
        ),
      );
  }
  // The noise area's bounds (Zarattini, Aziz & Barbon 2024).
  const history = sessions.slice(0, d).map((s) => s.bars);
  const prevClose = p.close;
  const upper: (number | null)[] = [];
  const lower: (number | null)[] = [];
  for (let j = 0; j < n; j += 1) {
    const prevBar = day.bars[j - 1];
    const sigma =
      prevBar === undefined
        ? null
        : noiseSigma(history, istMinuteOfDay(prevBar.ts));
    if (sigma === null) {
      upper.push(null);
      lower.push(null);
      continue;
    }
    const b = noiseBounds(open, prevClose, sigma);
    upper.push(b.upper);
    lower.push(b.lower);
  }
  add("NOISE_AREA", upper);
  add("NOISE_AREA", lower);
  return out;
}

type Outcome = "BOUNCE" | "BREAK" | null;

/** Approaches to one level series and how each resolved. */
function reactions(
  bars: readonly LevelBar[],
  values: readonly (number | null)[],
  shift: number,
) {
  let bounce = 0;
  let brk = 0;
  let j = 1;
  while (j < bars.length) {
    const v0 = values[j];
    const prev = bars[j - 1];
    const bar = bars[j];
    if (
      v0 === null ||
      v0 === undefined ||
      prev === undefined ||
      bar === undefined
    ) {
      j += 1;
      continue;
    }
    const v = v0 * (1 + shift);
    let side = 0;
    if (prev.close > v * (1 + BAND) && bar.low <= v * (1 + BAND)) side = 1;
    else if (prev.close < v * (1 - BAND) && bar.high >= v * (1 - BAND))
      side = -1;
    if (side === 0) {
      j += 1;
      continue;
    }
    let outcome: Outcome = null;
    const through =
      side === 1 ? bar.low <= v * (1 - MOVE) : bar.high >= v * (1 + MOVE);
    let k = j;
    if (through) outcome = "BREAK";
    else
      for (k = j + 1; k < Math.min(bars.length, j + 1 + HORIZON); k += 1) {
        const b = bars[k];
        if (b === undefined) break;
        const away =
          side === 1 ? b.high >= v * (1 + MOVE) : b.low <= v * (1 - MOVE);
        const thru =
          side === 1 ? b.low <= v * (1 - MOVE) : b.high >= v * (1 + MOVE);
        if (away && thru) break; // the order inside one bar is unknown
        if (away) {
          outcome = "BOUNCE";
          break;
        }
        if (thru) {
          outcome = "BREAK";
          break;
        }
      }
    if (outcome === "BOUNCE") bounce += 1;
    else if (outcome === "BREAK") brk += 1;
    j = Math.max(j + 1, k + 1);
  }
  return { bounce, brk };
}

/** One option trade on the index, net of costs, in percent of the index. */
function trade(
  bars: readonly LevelBar[],
  j: number,
  dir: 1 | -1,
  stop: number,
  target: number | null,
): number | null {
  const first = bars[j + 1];
  if (first === undefined || minuteOf(first.ts) > LAST_ENTRY) return null;
  const entry = first.open;
  if (dir === 1 ? entry <= stop : entry >= stop) return null;
  const tgt = target ?? entry + 2 * (entry - stop);
  for (let k = j + 1; k < bars.length; k += 1) {
    const b = bars[k];
    if (b === undefined) break;
    const held = minuteOf(b.ts) + 5 - minuteOf(first.ts);
    const net = (exit: number) =>
      ((dir * (exit - entry)) / entry) * 100 -
      HISTORY_COST_PCT -
      (HISTORY_DECAY_PCT_PER_HOUR * held) / 60;
    if (dir === 1 ? b.low <= stop : b.high >= stop) return net(stop);
    if (dir === 1 ? b.high >= tgt : b.low <= tgt) return net(tgt);
    if (minuteOf(b.ts) >= TIME_EXIT) return net(b.close);
  }
  return null;
}

interface TradeStats {
  n: number;
  win: number;
  pf: number;
  mean: number;
  p: number;
}
function stats(xs: readonly number[]): TradeStats {
  const w = xs.filter((x) => x > 0);
  const gw = w.reduce((a, b) => a + b, 0);
  const gl = -xs.filter((x) => x <= 0).reduce((a, b) => a + b, 0);
  const mean = xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
  return {
    n: xs.length,
    win: xs.length > 0 ? (100 * w.length) / xs.length : 0,
    pf: gl > 0 ? gw / gl : gw > 0 ? Infinity : 0,
    mean,
    p:
      xs.length > 1
        ? meanPValue(mean, sampleStdDev(xs), xs.length, 0, "greater")
        : 1,
  };
}

function emaSeries(closes: readonly number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  let e: number | null = null;
  for (const c of closes) {
    e = e === null ? c : c * k + e * (1 - k);
    out.push(e);
  }
  return out;
}

const client = new MongoClient(process.env["MONGO_URI"] ?? "");
await client.connect();
const db = client.db("neelkanth_research");

interface ReactionRow {
  underlying: string;
  family: string;
  period: "learn" | "test";
  events: number;
  rate: number;
  placebo: number;
  p: number;
}
interface TradeRow {
  underlying: string;
  item: string;
  learn: TradeStats;
  test: TradeStats;
}
const reactionRows: ReactionRow[] = [];
const tradeRows: TradeRow[] = [];
const notes: string[] = [];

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
  const sessions = sessionsOf(candles as unknown as LevelBar[]) as Session[];
  const cut = Math.floor(sessions.length * 0.6);
  const periodOf = (d: number): "learn" | "test" =>
    d < cut ? "learn" : "test";
  console.log(
    `\n${underlying}: ${String(sessions.length)} sessions ${sessions[0]?.date ?? ""} → ${sessions.at(-1)?.date ?? ""}; test from ${sessions[cut]?.date ?? ""}`,
  );
  const allBars = sessions.flatMap((s) => s.bars);
  const ema = new Map<number, number[]>(
    EMA_PERIODS.map((p) => [
      p,
      emaSeries(
        allBars.map((b) => b.close),
        p,
      ),
    ]),
  );
  const dayStarts: number[] = [];
  {
    let at = 0;
    for (const s of sessions) {
      dayStarts.push(at);
      at += s.bars.length;
    }
  }

  // Levels per session, once.
  const levels = sessions.map((_, d) =>
    levelsOf(sessions, d, ema, dayStarts[d] ?? 0),
  );
  const families = [...new Set(levels.flat().map((l) => l.family))];

  // --- 1. Reaction against placebo levels ---
  for (const family of families) {
    for (const period of ["learn", "test"] as const) {
      const days = sessions
        .map((s, d) => ({ s, d }))
        .filter(({ d }) => d >= 15 && periodOf(d) === period);
      const realCounts = { bounce: 0, brk: 0 };
      for (const { s, d } of days)
        for (const l of levels[d] ?? [])
          if (l.family === family) {
            const r = reactions(s.bars, l.values, 0);
            realCounts.bounce += r.bounce;
            realCounts.brk += r.brk;
          }
      const events = realCounts.bounce + realCounts.brk;
      const rate = events > 0 ? realCounts.bounce / events : 0;
      const rand = rng(
        family.length * 7919 + (period === "learn" ? 1 : 2) + underlying.length,
      );
      let atLeast = 0;
      let placeboSum = 0;
      for (let run = 0; run < PLACEBO_RUNS; run += 1) {
        let b = 0;
        let k = 0;
        for (const { s, d } of days)
          for (const l of levels[d] ?? [])
            if (l.family === family) {
              const shift =
                (rand() < 0.5 ? -1 : 1) * (0.0025 + rand() * 0.0075);
              const r = reactions(s.bars, l.values, shift);
              b += r.bounce;
              k += r.brk;
            }
        const pr = b + k > 0 ? b / (b + k) : 0;
        placeboSum += pr;
        if (pr >= rate) atLeast += 1;
      }
      reactionRows.push({
        underlying,
        family,
        period,
        events,
        rate,
        placebo: placeboSum / PLACEBO_RUNS,
        p: (atLeast + 1) / (PLACEBO_RUNS + 1),
      });
    }
  }

  // --- 2. Trades on each family: bounce and break ---
  const results = new Map<string, { learn: number[]; test: number[] }>();
  const push = (item: string, d: number, net: number | null) => {
    if (net === null) return;
    const row = results.get(item) ?? { learn: [], test: [] };
    row[periodOf(d)].push(net);
    results.set(item, row);
  };
  for (let d = 15; d < sessions.length; d += 1) {
    const s = sessions[d];
    if (s === undefined) continue;
    const bars = s.bars;
    for (const family of families) {
      const taken = new Set<string>();
      for (const l of (levels[d] ?? []).filter((x) => x.family === family)) {
        for (let j = 1; j < bars.length - 1; j += 1) {
          const v = l.values[j];
          const prev = bars[j - 1];
          const bar = bars[j];
          if (
            v === null ||
            v === undefined ||
            prev === undefined ||
            bar === undefined
          )
            continue;
          if (minuteOf(bar.ts) + 5 > LAST_ENTRY) break;
          // Bounce: touched from above and closed back above (support), or mirrored.
          if (
            prev.close > v * (1 + BAND) &&
            bar.low <= v * (1 + BAND) &&
            bar.close > v &&
            !taken.has("B+")
          ) {
            taken.add("B+");
            push(
              `${family} bounce`,
              d,
              trade(bars, j, 1, v * (1 - MOVE), null),
            );
          }
          if (
            prev.close < v * (1 - BAND) &&
            bar.high >= v * (1 - BAND) &&
            bar.close < v &&
            !taken.has("B-")
          ) {
            taken.add("B-");
            push(
              `${family} bounce`,
              d,
              trade(bars, j, -1, v * (1 + MOVE), null),
            );
          }
          // Break: a close through it from the other side.
          if (
            prev.close <= v &&
            bar.close > v * (1 + BAND) &&
            !taken.has("K+")
          ) {
            taken.add("K+");
            push(`${family} break`, d, trade(bars, j, 1, v * (1 - MOVE), null));
          }
          if (
            prev.close >= v &&
            bar.close < v * (1 - BAND) &&
            !taken.has("K-")
          ) {
            taken.add("K-");
            push(
              `${family} break`,
              d,
              trade(bars, j, -1, v * (1 + MOVE), null),
            );
          }
        }
      }
    }

    // Candle patterns: alone, and at a daily level (within 0.05%).
    const daily = (levels[d] ?? [])
      .filter((l) =>
        [
          "PREV_DAY",
          "FLOOR_PIVOTS",
          "CPR",
          "CAMARILLA",
          "ROUND_NUMBERS",
          "PREV_WEEK",
        ].includes(l.family),
      )
      .map((l) => l.values[0])
      .filter((v): v is number => v !== null && v !== undefined);
    const takenP = new Set<string>();
    for (let j = 1; j < bars.length - 1; j += 1) {
      const bar = bars[j];
      if (bar === undefined || minuteOf(bar.ts) + 5 > LAST_ENTRY) break;
      if (minuteOf(bar.ts) < 9 * 60 + 30) continue;
      const c = candlePatternAt(bars, j);
      if (c === null || c.direction === 0) continue;
      const dir = c.direction;
      const stop = dir === 1 ? bar.low * (1 - BAND) : bar.high * (1 + BAND);
      const key = `${c.kind}${String(dir)}`;
      if (!takenP.has(key)) {
        takenP.add(key);
        push(`${c.kind} candle`, d, trade(bars, j, dir, stop, null));
      }
      const touch = dir === 1 ? bar.low : bar.high;
      if (
        daily.some((v) => Math.abs(touch - v) / v <= 0.0005) &&
        !takenP.has(`${key}@`)
      ) {
        takenP.add(`${key}@`);
        push(`${c.kind} candle at a level`, d, trade(bars, j, dir, stop, null));
      }
    }
    // Double tops and bottoms: in at confirmation, stop beyond the second
    // peak, target the measured move.
    const swings = swingPoints(bars, 2);
    const takenD = new Set<string>();
    for (let j = 1; j < bars.length - 1; j += 1) {
      const pattern = doublePatternAt(bars, swings, j);
      if (pattern === null || takenD.has(pattern.kind)) continue;
      takenD.add(pattern.kind);
      const dir = pattern.direction;
      const stop =
        dir === -1
          ? pattern.second.price * (1 + BAND)
          : pattern.second.price * (1 - BAND);
      push(
        `${pattern.kind}`,
        d,
        trade(bars, j, dir, stop, pattern.neckline + dir * pattern.height),
      );
    }
    // Crosses: the close through EMA20, and EMA9 through EMA21.
    const e9 = ema.get(9) ?? [];
    const e20 = ema.get(20) ?? [];
    const e21 = ema.get(21) ?? [];
    const start = dayStarts[d] ?? 0;
    const takenC = new Set<string>();
    for (let j = 1; j < bars.length - 1; j += 1) {
      const bar = bars[j];
      const prev = bars[j - 1];
      if (
        bar === undefined ||
        prev === undefined ||
        minuteOf(bar.ts) + 5 > LAST_ENTRY
      )
        break;
      if (minuteOf(bar.ts) + 5 < 9 * 60 + 35) continue;
      const a = e20[start + j] ?? 0;
      const a0 = e20[start + j - 1] ?? 0;
      for (const dir of [1, -1] as const) {
        if (
          dir * (bar.close - a) > 0 &&
          dir * (prev.close - a0) <= 0 &&
          !takenC.has(`E${String(dir)}`)
        ) {
          takenC.add(`E${String(dir)}`);
          push(
            "PRICE x EMA20 cross",
            d,
            trade(bars, j, dir, bar.close * (1 - dir * MOVE), null),
          );
        }
        const f = (e9[start + j] ?? 0) - (e21[start + j] ?? 0);
        const f0 = (e9[start + j - 1] ?? 0) - (e21[start + j - 1] ?? 0);
        if (dir * f > 0 && dir * f0 <= 0 && !takenC.has(`X${String(dir)}`)) {
          takenC.add(`X${String(dir)}`);
          push(
            "EMA9 x EMA21 cross",
            d,
            trade(bars, j, dir, bar.close * (1 - dir * MOVE), null),
          );
        }
      }
    }
    // The opening-range box: the first close out of it, stop at its middle.
    const or = sessionLevels(bars.slice(0, 3));
    if (or?.orHigh != null && or.orLow !== null) {
      const mid = (or.orHigh + or.orLow) / 2;
      const takenO = new Set<number>();
      for (let j = 3; j < bars.length - 1; j += 1) {
        const bar = bars[j];
        if (bar === undefined || minuteOf(bar.ts) + 5 > LAST_ENTRY) break;
        for (const dir of [1, -1] as const) {
          const beyond =
            dir === 1 ? bar.close > or.orHigh : bar.close < or.orLow;
          if (beyond && !takenO.has(dir)) {
            takenO.add(dir);
            push(
              "OPENING_RANGE_15 box breakout",
              d,
              trade(bars, j, dir, mid, null),
            );
          }
        }
      }
    }
    // The noise area (Zarattini, Aziz & Barbon 2024): checked every half
    // hour; in when a close is outside it; out when a close is back inside,
    // or at 15:05. Several a day allowed, one at a time.
    const history = sessions.slice(0, d).map((x) => x.bars);
    const open = bars[0]?.open ?? 0;
    const prevClose = sessions[d - 1]?.bars.at(-1)?.close ?? open;
    let j = 1;
    while (j < bars.length - 1) {
      const bar = bars[j];
      if (bar === undefined) break;
      const m = minuteOf(bar.ts) + 5;
      if (m > LAST_ENTRY) break;
      const sigma = noiseSigma(history, minuteOf(bar.ts));
      if (m % 30 !== 0 || sigma === null) {
        j += 1;
        continue;
      }
      const bound = noiseBounds(open, prevClose, sigma);
      const dir =
        bar.close > bound.upper ? 1 : bar.close < bound.lower ? -1 : 0;
      if (dir === 0) {
        j += 1;
        continue;
      }
      const first = bars[j + 1];
      if (first === undefined) break;
      const entry = first.open;
      let k = j + 1;
      let exit = entry;
      for (; k < bars.length; k += 1) {
        const b = bars[k];
        if (b === undefined) break;
        exit = b.close;
        const sk = noiseSigma(history, minuteOf(b.ts));
        const bk = sk === null ? null : noiseBounds(open, prevClose, sk);
        const inside =
          bk !== null && (dir === 1 ? b.close < bk.upper : b.close > bk.lower);
        if (inside || minuteOf(b.ts) >= TIME_EXIT) break;
      }
      const lastBar = bars[Math.min(k, bars.length - 1)];
      const held =
        (lastBar === undefined ? 0 : minuteOf(lastBar.ts) + 5) -
        minuteOf(first.ts);
      push(
        "NOISE_AREA breakout (Zarattini 2024)",
        d,
        ((dir * (exit - entry)) / entry) * 100 -
          HISTORY_COST_PCT -
          (HISTORY_DECAY_PCT_PER_HOUR * held) / 60,
      );
      j = k + 1;
    }
  }
  for (const [item, r] of results)
    tradeRows.push({
      underlying,
      item,
      learn: stats(r.learn),
      test: stats(r.test),
    });

  // --- 3. CPR width and the day's range ---
  const pairs = sessions
    .map((s, d) => {
      const prev = sessions[d - 1];
      if (prev === undefined || d < 1) return null;
      const L = dailyLevels({
        high: Math.max(...prev.bars.map((b) => b.high)),
        low: Math.min(...prev.bars.map((b) => b.low)),
        close: prev.bars.at(-1)?.close ?? 0,
      });
      const open = s.bars[0]?.open ?? 1;
      const range =
        ((Math.max(...s.bars.map((b) => b.high)) -
          Math.min(...s.bars.map((b) => b.low))) /
          open) *
        100;
      return { d, width: L.cprWidthPct, range };
    })
    .filter(
      (x): x is { d: number; width: number; range: number } => x !== null,
    );
  for (const period of ["learn", "test"] as const) {
    const xs = pairs
      .filter((x) => periodOf(x.d) === period)
      .sort((a, b) => a.width - b.width);
    const third = Math.floor(xs.length / 3);
    const avg = (a: typeof xs) =>
      a.reduce((s, x) => s + x.range, 0) / Math.max(1, a.length);
    notes.push(
      `${underlying} ${period}: day range on the narrowest-CPR third ${avg(xs.slice(0, third)).toFixed(2)}% vs the widest third ${avg(xs.slice(-third)).toFixed(2)}% (${String(xs.length)} days)`,
    );
  }
}
await client.close();

// --- Report ---
const pct = (x: number) => `${(100 * x).toFixed(0)}%`;
const holmReaction = holmAdjust(
  reactionRows.filter((r) => r.period === "test").map((r) => r.p),
);
const testRows = reactionRows.filter((r) => r.period === "test");
console.log(
  "\n1. DOES PRICE TURN THERE? bounce rate at the level vs at made-up levels nearby",
);
console.log(
  "underlying  family              learn: n   bounce  placebo  p      | test: n   bounce  placebo  p     Holm",
);
for (const row of testRows) {
  const learn = reactionRows.find(
    (r) =>
      r.underlying === row.underlying &&
      r.family === row.family &&
      r.period === "learn",
  );
  const h = holmReaction[testRows.indexOf(row)] ?? 1;
  console.log(
    `${row.underlying.padEnd(10)}  ${row.family.padEnd(18)}  ${String(learn?.events ?? 0).padStart(6)}  ${pct(learn?.rate ?? 0).padStart(6)}  ${pct(learn?.placebo ?? 0).padStart(7)}  ${(learn?.p ?? 1).toFixed(3)}  | ${String(row.events).padStart(6)}  ${pct(row.rate).padStart(6)}  ${pct(row.placebo).padStart(7)}  ${row.p.toFixed(3)}  ${h.toFixed(3)}`,
  );
}
const holmTrade = holmAdjust(tradeRows.map((r) => r.test.p));
console.log(
  "\n2. CAN AN OPTION BUYER MAKE MONEY ON IT? after costs (1-step ITM, 5+ days)",
);
console.log(
  "underlying  item                                     learn: n   win   PF   | test: n   win   PF    mean%    Holm p",
);
for (const [i, r] of tradeRows.entries()) {
  console.log(
    `${r.underlying.padEnd(10)}  ${r.item.padEnd(40)} ${String(r.learn.n).padStart(6)}  ${r.learn.win.toFixed(0).padStart(3)}%  ${r.learn.pf.toFixed(2)}  | ${String(r.test.n).padStart(6)}  ${r.test.win.toFixed(0).padStart(3)}%  ${r.test.pf.toFixed(2)}  ${r.test.mean.toFixed(3).padStart(7)}  ${(holmTrade[i] ?? 1).toFixed(3)}`,
  );
}
console.log(
  '\n3. CPR WIDTH AND THE DAY\'S RANGE ("a narrow CPR is a trend day")',
);
for (const n of notes) console.log("  " + n);

// --- Verdicts for the live chart ---
if (WRITE) {
  const families = [...new Set(reactionRows.map((r) => r.family))];
  const verdicts: Record<string, { reacts: boolean; summary: string }> = {};
  for (const family of families) {
    const parts: string[] = [];
    let reacts = true;
    for (const underlying of ["NIFTY", "BANKNIFTY"]) {
      const learn = reactionRows.find(
        (r) =>
          r.underlying === underlying &&
          r.family === family &&
          r.period === "learn",
      );
      const test = testRows.find(
        (r) => r.underlying === underlying && r.family === family,
      );
      if (learn === undefined || test === undefined) continue;
      const h = holmReaction[testRows.indexOf(test)] ?? 1;
      const ok =
        learn.p < 0.05 &&
        h < 0.05 &&
        test.rate > test.placebo &&
        learn.rate > learn.placebo;
      reacts = reacts && ok;
      parts.push(
        `${underlying} turned there ${pct(test.rate)} vs ${pct(test.placebo)} at made-up levels (test period, ${String(test.events)} touches${ok ? "" : ", not significant"})`,
      );
    }
    verdicts[family] = { reacts, summary: parts.join("; ") };
  }
  const trades: Record<string, { tradable: boolean; summary: string }> = {};
  for (const [i, r] of tradeRows.entries()) {
    const key = r.item;
    const ok = r.learn.pf > 1 && r.test.pf > 1 && (holmTrade[i] ?? 1) < 0.05;
    const prev = trades[key];
    const line = `${r.underlying} PF ${r.learn.pf.toFixed(2)} learn / ${r.test.pf.toFixed(2)} test after costs (${String(r.learn.n + r.test.n)} trades)`;
    trades[key] = {
      tradable: (prev?.tradable ?? true) && ok,
      summary: prev === undefined ? line : `${prev.summary}; ${line}`,
    };
  }
  const file = new URL(
    "../../../packages/core/src/chart-verdicts.ts",
    import.meta.url,
  );
  const body =
    `/**\n * What the 14.35 backtest found for each level family and trade — GENERATED by\n * \`apps/api/scripts/chart-lab.mts --write\` on ${new Date().toISOString().slice(0, 10)}; do not edit by hand,\n * rerun the lab. The live chart labels each item it draws with these words.\n */\n` +
    `export const CHART_LEVEL_VERDICTS: Readonly<Record<string, { reacts: boolean; summary: string }>> = ${JSON.stringify(verdicts, null, 2)};\n\n` +
    `export const CHART_TRADE_VERDICTS: Readonly<Record<string, { tradable: boolean; summary: string }>> = ${JSON.stringify(trades, null, 2)};\n\n` +
    `/** "A narrow CPR is a trend day", held against each period's day ranges. */\n` +
    `export const CHART_CPR_WIDTH_FINDINGS: readonly string[] = ${JSON.stringify(notes, null, 2)};\n`;
  fs.writeFileSync(file, body);
  console.log(`\nwrote ${file.pathname}`);
}
