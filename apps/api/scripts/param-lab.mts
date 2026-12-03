/**
 * PLAN.md 14.39 — parameters and candle patterns, tested on the stored 5m
 * index bars (operator request 2026-12-02: "test with different parameters,
 * EMA 9/20 or 5/15 or 6/15 … and find which of hammer, shooting star … are
 * more accurate").
 *
 *   node --env-file=../../.env.local scripts/param-lab.mts --dns=1.1.1.1
 *
 * Every grid is judged the honest way: a setting is CHOSEN on the first 60%
 * of sessions (learn) and REPORTED on the last 40% it never saw (test), with
 * the whole grid's spread shown beside it — the best of many settings on one
 * sample is mostly that sample's noise. Costs as every lab: 0.02% a round
 * trip and 0.005% an hour of decay (1-step ITM, 5+ days).
 *
 * 1. The live Momentum rule's two parameters: breakout bars × EMA period.
 * 2. EMA crosses (fast × slow), alone and only with the day's direction;
 *    stop 1 ATR(14), target 2 ATR, out on the opposite cross or at 15:05,
 *    three a day at most.
 * 3. Candle patterns: how often price went the pattern's way 15, 30 and 60
 *    minutes later, against how often it went that way after ANY bar
 *    (binomial test), and the average move against the ~0.025% an option
 *    buyer pays. Holm over the 30-minute test-period rows.
 *
 * Research only: nothing in the order path reads it.
 */
import dns from "node:dns";
import { MongoClient } from "mongodb";
import {
  dailyLevels,
  roundLevelsNear,
  roundStepFor,
  swingPoints,
  type LevelBar,
} from "@neelkanth/core";
import {
  HISTORY_COST_PCT,
  HISTORY_DECAY_PCT_PER_HOUR,
  MOMENTUM_SETTINGS,
  sessionsOf,
} from "../dist/learning/history-signals.js";
import { binomialUpperTail, holmAdjust } from "../dist/validation/stats.js";

const servers = process.argv.find((a) => a.startsWith("--dns="));
if (servers !== undefined) dns.setServers(servers.slice(6).split(","));

const IST = 19_800_000;
const minuteOf = (ts: number): number =>
  Math.floor(((ts + IST) % 86_400_000) / 60_000);
const hm = (h: number, m: number): number => h * 60 + m;
const COST_PCT = HISTORY_COST_PCT + HISTORY_DECAY_PCT_PER_HOUR / 2; // a ~30-minute hold

interface Session {
  date: string;
  bars: LevelBar[];
  prevClose: number | null;
}

function emaOf(values: readonly number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  let e: number | null = null;
  for (const v of values) {
    e = e === null ? v : v * k + e * (1 - k);
    out.push(e);
  }
  return out;
}

/** Wilder's ATR(14) over every bar, sessions joined. */
function atrOf(bars: readonly LevelBar[], period = 14): number[] {
  const out: number[] = [];
  let atr: number | null = null;
  bars.forEach((b, i) => {
    const prev = bars[i - 1];
    const tr =
      prev === undefined
        ? b.high - b.low
        : Math.max(
            b.high - b.low,
            Math.abs(b.high - prev.close),
            Math.abs(b.low - prev.close),
          );
    atr = atr === null ? tr : (atr * (period - 1) + tr) / period;
    out.push(atr);
  });
  return out;
}

/** One option trade on the index, net of costs, in percent of the index. */
function trade(
  bars: readonly LevelBar[],
  j: number,
  dir: 1 | -1,
  stop: number,
  target: number,
  exitAt?: (k: number) => boolean,
): number | null {
  const first = bars[j + 1];
  if (first === undefined) return null;
  const entry = first.open;
  if (
    dir === 1
      ? entry <= stop || entry >= target
      : entry >= stop || entry <= target
  )
    return null;
  for (let k = j + 1; k < bars.length; k += 1) {
    const b = bars[k];
    if (b === undefined) break;
    const held = minuteOf(b.ts) + 5 - minuteOf(first.ts);
    const net = (exit: number) =>
      ((dir * (exit - entry)) / entry) * 100 -
      HISTORY_COST_PCT -
      (HISTORY_DECAY_PCT_PER_HOUR * held) / 60;
    if (dir === 1 ? b.low <= stop : b.high >= stop) return net(stop);
    if (dir === 1 ? b.high >= target : b.low <= target) return net(target);
    if (minuteOf(b.ts) >= hm(15, 5) || exitAt?.(k) === true)
      return net(b.close);
  }
  return null;
}

interface Stats {
  n: number;
  win: number;
  pf: number;
  mean: number;
}
function stats(xs: readonly number[]): Stats {
  const gw = xs.filter((x) => x > 0).reduce((a, b) => a + b, 0);
  const gl = -xs.filter((x) => x <= 0).reduce((a, b) => a + b, 0);
  return {
    n: xs.length,
    win: xs.length > 0 ? (100 * xs.filter((x) => x > 0).length) / xs.length : 0,
    pf: gl > 0 ? gw / gl : gw > 0 ? 99 : 0,
    mean: xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : 0,
  };
}
const fmt = (s: Stats) =>
  `${String(s.n).padStart(4)} ${s.win.toFixed(0).padStart(3)}% PF ${s.pf.toFixed(2)}`;
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0
    ? 0
    : (s[Math.floor((s.length - 1) / 2)]! + s[Math.ceil((s.length - 1) / 2)]!) /
        2;
};

const client = new MongoClient(process.env["MONGO_URI"] ?? "");
await client.connect();
const db = client.db("neelkanth_research");

interface CandleRow {
  underlying: string;
  pattern: string;
  learn: { n: number; hits: number; base: number; move: number }[];
  test: { n: number; hits: number; base: number; move: number }[];
}
const candleRows: CandleRow[] = [];
const HORIZONS = [3, 6, 12] as const;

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
  const all = sessions.flatMap((s) => s.bars);
  const starts: number[] = [];
  {
    let at = 0;
    for (const s of sessions) {
      starts.push(at);
      at += s.bars.length;
    }
  }
  const closes = all.map((b) => b.close);
  const emaCache = new Map<number, number[]>();
  const ema = (p: number) => {
    let e = emaCache.get(p);
    if (e === undefined) {
      e = emaOf(closes, p);
      emaCache.set(p, e);
    }
    return e;
  };
  const atr = atrOf(all);
  console.log(
    `\n=== ${underlying}: ${String(sessions.length)} sessions ${sessions[0]?.date ?? ""} → ${sessions.at(-1)?.date ?? ""}; test from ${sessions[cut]?.date ?? ""} ===`,
  );

  // --- 1. The Momentum rule's parameters ---
  const live = MOMENTUM_SETTINGS[underlying];
  const grid: Array<{ n: number; e: number; learn: Stats; test: Stats }> = [];
  for (const n of [5, 8, 10, 12, 15, 20])
    for (const e of [5, 9, 13, 15, 20, 21, 34, 50]) {
      const series = ema(e);
      const r = { learn: [] as number[], test: [] as number[] };
      sessions.forEach((day, d) => {
        if (day.prevClose === null) return;
        let long = false;
        let short = false;
        day.bars.forEach((b, i) => {
          const m = minuteOf(b.ts) + 5;
          if (m < hm(9, 35) || m > hm(14, 15) || i < n) return;
          const w = day.bars.slice(i - n, i);
          const hi = Math.max(...w.map((x) => x.high));
          const lo = Math.min(...w.map((x) => x.low));
          const level = series[(starts[d] ?? 0) + i] ?? b.close;
          for (const dir of [1, -1] as const) {
            const fires =
              dir === 1
                ? !long && b.close > hi && b.close > level
                : !short && b.close < lo && b.close < level;
            if (!fires) continue;
            if (dir === 1) long = true;
            else short = true;
            const entry = day.bars[i + 1]?.open ?? b.close;
            const net = trade(
              day.bars,
              i,
              dir,
              entry * (1 - dir * live.stopPct),
              entry * (1 + dir * live.targetPct),
            );
            if (net !== null) r[periodOf(d)].push(net);
          }
        });
      });
      grid.push({ n, e, learn: stats(r.learn), test: stats(r.test) });
    }
  const byLearn = [...grid].sort((a, b) => b.learn.pf - a.learn.pf);
  const current = grid.find(
    (g) => g.n === live.breakoutBars && g.e === live.emaPeriod,
  );
  console.log(
    `\n1. MOMENTUM: breakout bars × EMA (stop ${String(live.stopPct * 100)}%, target ${String(live.targetPct * 100)}%) — 48 settings`,
  );
  console.log("   setting          learn: n  win  PF    | test: n  win  PF");
  for (const g of byLearn.slice(0, 6))
    console.log(
      `   N=${String(g.n).padEnd(2)} EMA ${String(g.e).padEnd(3)}      ${fmt(g.learn)}  | ${fmt(g.test)}`,
    );
  if (current !== undefined)
    console.log(
      `   LIVE N=${String(current.n)} EMA ${String(current.e)}     ${fmt(current.learn)}  | ${fmt(current.test)}`,
    );
  const testPfs = grid.map((g) => g.test.pf);
  console.log(
    `   all 48 on test: median PF ${median(testPfs).toFixed(2)}, ${String(testPfs.filter((p) => p > 1).length)} of 48 above 1; the best on learn (N=${String(byLearn[0]?.n)} EMA ${String(byLearn[0]?.e)}) scored PF ${byLearn[0]?.test.pf.toFixed(2)} on test`,
  );

  // --- 2. EMA crosses ---
  const pairs = [
    [5, 13],
    [5, 15],
    [5, 20],
    [6, 15],
    [8, 21],
    [9, 20],
    [9, 21],
    [12, 26],
    [13, 34],
    [20, 50],
  ] as const;
  const crossGrid: Array<{ label: string; learn: Stats; test: Stats }> = [];
  for (const [f, s] of pairs)
    for (const withDay of [false, true]) {
      const fast = ema(f);
      const slow = ema(s);
      const r = { learn: [] as number[], test: [] as number[] };
      sessions.forEach((day, d) => {
        const base = starts[d] ?? 0;
        const open = day.bars[0]?.open ?? 0;
        let taken = 0;
        let busyUntil = -1;
        day.bars.forEach((b, i) => {
          if (i < 1 || i <= busyUntil || taken >= 3) return;
          const m = minuteOf(b.ts) + 5;
          if (m < hm(9, 30) || m > hm(14, 30)) return;
          const now = (fast[base + i] ?? 0) - (slow[base + i] ?? 0);
          const before = (fast[base + i - 1] ?? 0) - (slow[base + i - 1] ?? 0);
          const dir =
            now > 0 && before <= 0 ? 1 : now < 0 && before >= 0 ? -1 : 0;
          if (dir === 0) return;
          if (withDay && dir * (b.close - open) <= 0) return;
          const entry = day.bars[i + 1]?.open ?? b.close;
          const a = atr[base + i] ?? 0;
          const exitAt = (k: number) =>
            dir * ((fast[base + k] ?? 0) - (slow[base + k] ?? 0)) < 0;
          const net = trade(
            day.bars,
            i,
            dir,
            entry - dir * a,
            entry + dir * 2 * a,
            exitAt,
          );
          if (net === null) return;
          r[periodOf(d)].push(net);
          taken += 1;
          let k = i + 1;
          while (k < day.bars.length && !exitAt(k)) k += 1;
          busyUntil = k;
        });
      });
      crossGrid.push({
        label: `EMA ${String(f)}/${String(s)}${withDay ? " with the day" : ""}`,
        learn: stats(r.learn),
        test: stats(r.test),
      });
    }
  console.log(
    "\n2. EMA CROSSES (stop 1 ATR, target 2 ATR, out on the opposite cross) — 20 settings",
  );
  console.log(
    "   setting                    learn: n  win  PF    | test: n  win  PF",
  );
  for (const g of [...crossGrid].sort((a, b) => b.learn.pf - a.learn.pf))
    console.log(`   ${g.label.padEnd(26)} ${fmt(g.learn)}  | ${fmt(g.test)}`);

  // --- 3. Candle patterns ---
  const levelsByDay = sessions.map((day, d) => {
    const prev = sessions[d - 1];
    if (prev === undefined) return [] as number[];
    const L = dailyLevels({
      high: Math.max(...prev.bars.map((b) => b.high)),
      low: Math.min(...prev.bars.map((b) => b.low)),
      close: prev.bars.at(-1)?.close ?? 0,
    });
    const open = day.bars[0]?.open ?? 0;
    return [
      L.pdh,
      L.pdl,
      L.pdc,
      L.pivot,
      L.r1,
      L.s1,
      L.bc,
      L.tc,
      ...roundLevelsNear(open, roundStepFor(open), 3),
    ];
  });
  const counts = new Map<
    string,
    Record<"learn" | "test", { n: number[]; hits: number[]; move: number[] }>
  >();
  const baseUp: Record<"learn" | "test", { n: number[]; up: number[] }> = {
    learn: { n: [0, 0, 0], up: [0, 0, 0] },
    test: { n: [0, 0, 0], up: [0, 0, 0] },
  };
  const note = (
    name: string,
    period: "learn" | "test",
    dir: 1 | -1,
    fwd: number[],
  ) => {
    let row = counts.get(name);
    if (row === undefined) {
      row = {
        learn: { n: [0, 0, 0], hits: [0, 0, 0], move: [0, 0, 0] },
        test: { n: [0, 0, 0], hits: [0, 0, 0], move: [0, 0, 0] },
      };
      counts.set(name, row);
    }
    fwd.forEach((r, h) => {
      const cell = row[period];
      cell.n[h] = (cell.n[h] ?? 0) + 1;
      if (dir * r > 0) cell.hits[h] = (cell.hits[h] ?? 0) + 1;
      cell.move[h] = (cell.move[h] ?? 0) + dir * r;
    });
  };
  sessions.forEach((day, d) => {
    if (d < 1) return;
    const period = periodOf(d);
    const bars = day.bars;
    const base = starts[d] ?? 0;
    const swings = swingPoints(bars, 2);
    const e20 = ema(20);
    for (let j = 6; j < bars.length; j += 1) {
      const b = bars[j]!;
      const p1 = bars[j - 1]!;
      const p2 = bars[j - 2]!;
      const m = minuteOf(b.ts) + 5;
      if (m < hm(9, 30) || j + 12 >= bars.length) continue;
      const fwd = HORIZONS.map(
        (h) => ((bars[j + h]!.close - b.close) / b.close) * 100,
      );
      HORIZONS.forEach((_, h) => {
        baseUp[period].n[h]! += 1;
        if (fwd[h]! > 0) baseUp[period].up[h]! += 1;
      });
      const a = atr[base + j] ?? 0;
      const r = b.high - b.low;
      if (!(r > 0) || r < 0.5 * a) continue; // a bar too small to mean anything
      const body = Math.abs(b.close - b.open);
      const top = Math.max(b.open, b.close);
      const bottom = Math.min(b.open, b.close);
      const upper = b.high - top;
      const lower = bottom - b.low;
      const green = b.close > b.open;
      const fell =
        p1.close < bars[j - 6]!.close * (1 - 0.0015) &&
        p1.close < (e20[base + j - 1] ?? Infinity);
      const rose =
        p1.close > bars[j - 6]!.close * (1 + 0.0015) &&
        p1.close > (e20[base + j - 1] ?? -Infinity);
      const supports = [
        ...(levelsByDay[d] ?? []),
        ...swings
          .filter((s) => s.kind === "LOW" && s.confirmedAt <= j - 1)
          .map((s) => s.price),
      ];
      const resistances = [
        ...(levelsByDay[d] ?? []),
        ...swings
          .filter((s) => s.kind === "HIGH" && s.confirmedAt <= j - 1)
          .map((s) => s.price),
      ];
      const atSupport = supports.some((v) => Math.abs(b.low - v) / v <= 0.0005);
      const atResistance = resistances.some(
        (v) => Math.abs(b.high - v) / v <= 0.0005,
      );
      const hammerShape = lower >= 2 * body && upper <= 0.25 * r;
      const invertedShape = upper >= 2 * body && lower <= 0.25 * r;
      const emit = (name: string, dir: 1 | -1, levelOk: boolean | null) => {
        note(name, period, dir, fwd);
        if (levelOk === true) note(`${name} at a level`, period, dir, fwd);
      };
      if (hammerShape && fell)
        emit(
          green ? "Hammer, green (after a fall)" : "Hammer, red (after a fall)",
          1,
          atSupport,
        );
      if (hammerShape && fell)
        note("Hammer, any colour (after a fall)", period, 1, fwd);
      if (hammerShape && !fell && !rose)
        note("Hammer shape, no prior trend", period, 1, fwd);
      if (hammerShape && rose)
        emit("Hanging man (after a rise)", -1, atResistance);
      if (invertedShape && fell)
        emit("Inverted hammer (after a fall)", 1, atSupport);
      if (invertedShape && rose)
        emit("Shooting star (after a rise)", -1, atResistance);
      if (invertedShape && !fell && !rose)
        note("Shooting-star shape, no prior trend", period, -1, fwd);
      const p1Top = Math.max(p1.open, p1.close);
      const p1Bottom = Math.min(p1.open, p1.close);
      const p1Body = p1Top - p1Bottom;
      if (
        p1.close < p1.open &&
        green &&
        top >= p1Top &&
        bottom <= p1Bottom &&
        body >= r / 3
      ) {
        note("Bullish engulfing", period, 1, fwd);
        if (fell) emit("Bullish engulfing (after a fall)", 1, atSupport);
      }
      if (
        p1.close > p1.open &&
        !green &&
        top >= p1Top &&
        bottom <= p1Bottom &&
        body >= r / 3
      ) {
        note("Bearish engulfing", period, -1, fwd);
        if (rose) emit("Bearish engulfing (after a rise)", -1, atResistance);
      }
      if (body <= 0.1 * r) {
        if (fell) note("Doji (after a fall)", period, 1, fwd);
        if (rose) note("Doji (after a rise)", period, -1, fwd);
      }
      const p2Range = p2.high - p2.low;
      const p2Body = Math.abs(p2.close - p2.open);
      const p1Range = p1.high - p1.low;
      if (p2Range > 0 && p1Range > 0) {
        const p2Mid = (p2.open + p2.close) / 2;
        if (
          p2.close < p2.open &&
          p2Body >= 0.6 * p2Range &&
          p1Body <= 0.3 * p1Range &&
          green &&
          b.close > p2Mid
        )
          note("Morning star", period, 1, fwd);
        if (
          p2.close > p2.open &&
          p2Body >= 0.6 * p2Range &&
          p1Body <= 0.3 * p1Range &&
          !green &&
          b.close < p2Mid
        )
          note("Evening star", period, -1, fwd);
      }
      const p1Mid = (p1.open + p1.close) / 2;
      if (
        p1.close < p1.open &&
        p1Body >= 0.6 * p1Range &&
        green &&
        b.open <= p1.close &&
        b.close > p1Mid &&
        b.close < p1.open
      )
        note("Piercing line", period, 1, fwd);
      if (
        p1.close > p1.open &&
        p1Body >= 0.6 * p1Range &&
        !green &&
        b.open >= p1.close &&
        b.close < p1Mid &&
        b.close > p1.open
      )
        note("Dark cloud cover", period, -1, fwd);
      const strong = (x: LevelBar) =>
        Math.abs(x.close - x.open) >= 0.6 * (x.high - x.low) && x.high > x.low;
      if (
        [p2, p1, b].every((x) => x.close > x.open && strong(x)) &&
        b.close > p1.close &&
        p1.close > p2.close
      )
        note("Three white soldiers", period, 1, fwd);
      if (
        [p2, p1, b].every((x) => x.close < x.open && strong(x)) &&
        b.close < p1.close &&
        p1.close < p2.close
      )
        note("Three black crows", period, -1, fwd);
      if (body >= 0.9 * r && r >= a)
        note(
          green ? "Marubozu, green" : "Marubozu, red",
          period,
          green ? 1 : -1,
          fwd,
        );
      if (p1.high < p2.high && p1.low > p2.low) {
        if (b.close > p2.high) note("Inside bar, broken up", period, 1, fwd);
        if (b.close < p2.low) note("Inside bar, broken down", period, -1, fwd);
      }
      if (Math.abs(b.low - p1.low) / b.low <= 0.0002 && fell && green)
        note("Tweezer bottom", period, 1, fwd);
      if (Math.abs(b.high - p1.high) / b.high <= 0.0002 && rose && !green)
        note("Tweezer top", period, -1, fwd);
    }
  });
  for (const [pattern, row] of counts) {
    const cell = (period: "learn" | "test", dirUp: boolean) =>
      HORIZONS.map((_, h) => {
        const n = row[period].n[h] ?? 0;
        const up =
          (baseUp[period].up[h] ?? 0) / Math.max(1, baseUp[period].n[h] ?? 1);
        return {
          n,
          hits: row[period].hits[h] ?? 0,
          base: dirUp ? up : 1 - up,
          move: n > 0 ? (row[period].move[h] ?? 0) / n : 0,
        };
      });
    const bullish =
      /Hammer|Inverted|Bullish|after a fall|Morning|Piercing|soldiers|green|broken up|bottom/.test(
        pattern,
      ) && !/Hanging|after a rise/.test(pattern);
    candleRows.push({
      underlying,
      pattern,
      learn: cell("learn", bullish),
      test: cell("test", bullish),
    });
  }

  // --- 4. Candles WITH the trend vs AGAINST it (2026-12-02: "the chart is
  // bearish, why a green hammer?"). Trend: the close on the EMA 20's side and
  // the EMA 20 sloping that way over three bars. A rejection candle is a
  // pin bar, an engulfing bar, or a bar closing in its far third. ---
  const e20 = ema(20);
  const setups = new Map<
    string,
    {
      learn: { hits: number; n: number; nets: number[] };
      test: { hits: number; n: number; nets: number[] };
    }
  >();
  const record = (
    name: string,
    period: "learn" | "test",
    hit: boolean,
    net: number | null,
  ) => {
    let s = setups.get(name);
    if (s === undefined) {
      s = {
        learn: { hits: 0, n: 0, nets: [] },
        test: { hits: 0, n: 0, nets: [] },
      };
      setups.set(name, s);
    }
    s[period].n += 1;
    if (hit) s[period].hits += 1;
    if (net !== null) s[period].nets.push(net);
  };
  sessions.forEach((day, d) => {
    if (d < 1) return;
    const period = periodOf(d);
    const bars = day.bars;
    const base = starts[d] ?? 0;
    const taken = new Map<string, number>();
    for (let j = 4; j < bars.length - 6; j += 1) {
      const b = bars[j]!;
      const p1 = bars[j - 1]!;
      const m = minuteOf(b.ts) + 5;
      if (m < hm(9, 30) || m > hm(14, 30)) continue;
      const a = atr[base + j] ?? 0;
      const r = b.high - b.low;
      if (!(r > 0) || r < 0.5 * a) continue;
      const ema20 = e20[base + j] ?? b.close;
      const slope = ema20 - (e20[base + j - 3] ?? ema20);
      const down = b.close < ema20 && slope < 0;
      const up = b.close > ema20 && slope > 0;
      if (!down && !up) continue;
      const body = Math.abs(b.close - b.open);
      const top = Math.max(b.open, b.close);
      const bottom = Math.min(b.open, b.close);
      const p1Top = Math.max(p1.open, p1.close);
      const p1Bottom = Math.min(p1.open, p1.close);
      const bearReject =
        (b.high - top >= 2 * body && bottom - b.low <= 0.25 * r) ||
        (p1.close > p1.open &&
          b.close < b.open &&
          top >= p1Top &&
          bottom <= p1Bottom &&
          body >= r / 3) ||
        (b.close < b.open && b.close <= b.low + r / 3);
      const bullReject =
        (bottom - b.low >= 2 * body && b.high - top <= 0.25 * r) ||
        (p1.close < p1.open &&
          b.close > b.open &&
          top >= p1Top &&
          bottom <= p1Bottom &&
          body >= r / 3) ||
        (b.close > b.open && b.close >= b.high - r / 3);
      const fwd = ((bars[j + 6]!.close - b.close) / b.close) * 100;
      const go = (name: string, dir: 1 | -1) => {
        if ((taken.get(name) ?? 0) >= 2) return;
        taken.set(name, (taken.get(name) ?? 0) + 1);
        const entry = bars[j + 1]?.open ?? b.close;
        const stop = dir === 1 ? b.low * (1 - 0.0003) : b.high * (1 + 0.0003);
        const net = trade(bars, j, dir, stop, entry + 2 * (entry - stop));
        record(name, period, dir * fwd > 0, net);
      };
      if (down && bearReject && b.high >= ema20)
        go("WITH trend: bearish rejection at the EMA 20 (sell the rally)", -1);
      if (up && bullReject && b.low <= ema20)
        go("WITH trend: bullish rejection at the EMA 20 (buy the dip)", 1);
      if (down && bearReject) go("WITH trend: bearish rejection, anywhere", -1);
      if (up && bullReject) go("WITH trend: bullish rejection, anywhere", 1);
      if (down && bullReject)
        go("AGAINST trend: bullish candle in a downtrend (today's hammers)", 1);
      if (up && bearReject)
        go("AGAINST trend: bearish candle in an uptrend", -1);
    }
  });
  console.log(
    "\n4. CANDLES WITH THE TREND vs AGAINST IT — right after 30 min, and as an option trade after costs (stop beyond the candle, target 2×, two a day at most)",
  );
  console.log(
    "   setup                                                          learn: n  right  PF    | test: n  right  PF",
  );
  for (const [name, s] of setups) {
    const rate = (x: { hits: number; n: number }) =>
      x.n > 0 ? (100 * x.hits) / x.n : 0;
    console.log(
      `   ${name.padEnd(62)} ${String(s.learn.n).padStart(4)}  ${rate(s.learn).toFixed(0).padStart(3)}%  ${stats(s.learn.nets).pf.toFixed(2)}  | ${String(s.test.n).padStart(4)}  ${rate(s.test).toFixed(0).padStart(3)}%  ${stats(s.test.nets).pf.toFixed(2)}`,
    );
  }
}
await client.close();

// --- Candle report: Holm over the 30-minute test rows ---
const pOf = (c: { n: number; hits: number; base: number }) =>
  c.n === 0 ? 1 : binomialUpperTail(c.hits, c.n, c.base);
const ps = candleRows.map((r) => pOf(r.test[1]!));
const holm = holmAdjust(ps);
console.log(
  "\n3. CANDLE PATTERNS — how often price went the pattern's way, against any bar (base); average move in % (an option buyer pays ~" +
    COST_PCT.toFixed(3) +
    "%)",
);
console.log(
  "   underlying  pattern                                   | 30 min learn: n  right  base  move   | 30 min test: n  right  base  move   Holm | 15 min test | 60 min test",
);
const pct = (x: number) => `${(100 * x).toFixed(0)}%`;
const order = candleRows
  .map((r, i) => ({ r, i }))
  .filter(({ r }) => (r.test[1]?.n ?? 0) >= 20)
  .sort(
    (a, b) =>
      b.r.test[1]!.hits / b.r.test[1]!.n -
      b.r.test[1]!.base -
      (a.r.test[1]!.hits / a.r.test[1]!.n - a.r.test[1]!.base),
  );
for (const { r, i } of order) {
  const L = r.learn[1]!;
  const T = r.test[1]!;
  const rate = (c: { n: number; hits: number }) => (c.n > 0 ? c.hits / c.n : 0);
  console.log(
    `   ${r.underlying.padEnd(10)}  ${r.pattern.padEnd(41)} | ${String(L.n).padStart(5)}  ${pct(rate(L)).padStart(4)}  ${pct(L.base).padStart(4)}  ${L.move.toFixed(3).padStart(6)} | ${String(T.n).padStart(5)}  ${pct(rate(T)).padStart(4)}  ${pct(T.base).padStart(4)}  ${T.move.toFixed(3).padStart(6)}  ${(holm[i] ?? 1).toFixed(2)} | ${pct(rate(r.test[0]!)).padStart(4)} ${r.test[0]!.move.toFixed(3).padStart(6)} | ${pct(rate(r.test[2]!)).padStart(4)} ${r.test[2]!.move.toFixed(3).padStart(6)}`,
  );
}
