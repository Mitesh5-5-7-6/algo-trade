import { swingPoints, type LevelBar } from "@neelkanth/core";
import { holmAdjust, meanPValue, sampleStdDev } from "../validation/stats.js";
import {
  HISTORY_COST_PCT,
  HISTORY_DECAY_PCT_PER_HOUR,
  type Session,
} from "./history-signals.js";

/**
 * Support and resistance as zones (PLAN.md 17.21): does a zone price has
 * tested three times or more, and been thrown back from hard, hold better
 * than a single swing and than a made-up zone — and does it pay an option
 * buyer after costs? Every number below was fixed before a stored candle was
 * read: docs/superpowers/specs/2026-12-17-zone-test-design.md.
 *
 * A zone at bar j is made only of turns known by the close of bar j - 1. The
 * one exception, SAVGOL_PEEK, is the video's own filter as it looks on a
 * finished chart, kept to measure what looking ahead fakes.
 *
 * Research only: nothing in the order path reads it.
 */
export const ZONE_LAB = {
  /**
   * A turn beats the half hour on each side. With 14.35's two bars, zones
   * tested three times covered most of the week's range, so marked nothing.
   */
  swingBars: 6,
  /** Turns of this many sessions before today make zones, with today's. */
  lookbackSessions: 5,
  /** Turns whose prices span no more than this share of price are one zone. */
  widthPct: 0.001,
  /** Two turns closer than this many bars are one test. */
  testGapBars: 6,
  /** How far price left a turn is measured over this many bars; then it is known. */
  rejectionBars: 6,
  minTests: 3,
  /**
   * Average bars' ranges price left the zone's turns by, for STRONG: the
   * middle value of tested zones on simulated random prices.
   */
  strongRejection: 3.1,
  /** The video's filter: its window is not shown, so a common one. */
  savgolWindow: 11,
  /** 14.35's: reaching a level, and what decides it, within an hour. */
  reachPct: 0.0003,
  movePct: 0.0015,
  horizonBars: 12,
  /** A break that closes back within this many bars has failed. */
  failBars: 6,
  warmupSessions: 15,
  learnShare: 0.6,
  placeboRuns: 200,
  bootstrapRuns: 2_000,
  minTrades: 30,
  alpha: 0.05,
} as const;

const IST = 19_800_000;
const minuteOf = (ts: number): number =>
  Math.floor(((ts + IST) % 86_400_000) / 60_000);
const LAST_ENTRY = 14 * 60 + 30;
const TIME_EXIT = 15 * 60 + 5;

export type Detector = "SWINGS" | "SAVGOL" | "SAVGOL_PEEK";
export type ZoneGroup = "SINGLE" | "TESTED" | "STRONG";
export type Rule = "bounce" | "break" | "failed break";
export const RULES: readonly Rule[] = ["bounce", "break", "failed break"];

/** Where price turned, and how hard. */
export interface Turn {
  kind: "HIGH" | "LOW";
  bar: number;
  price: number;
  /** How far price went from it in the next bars, in average bar ranges. */
  rejection: number;
  /** The bar whose close made it, and its rejection, known. */
  knownAt: number;
}

/** A zone as it stood before one bar. */
export interface Zone {
  id: number;
  low: number;
  high: number;
  tests: number;
  rejection: number;
}

/** Least-squares weights of a centred Savitzky-Golay window (quadratic or cubic). */
export function savgolWeights(window: number): number[] {
  const m = (window - 1) / 2;
  const xs = Array.from({ length: window }, (_, i) => i - m);
  const s2 = xs.reduce((s, x) => s + x ** 2, 0);
  const s4 = xs.reduce((s, x) => s + x ** 4, 0);
  const d = window * s4 - s2 ** 2;
  return xs.map((x) => (s4 - s2 * x ** 2) / d);
}

/** One session's turns, oldest first. `before` is the bars that led into it. */
export function turnsOf(
  bars: readonly LevelBar[],
  before: readonly LevelBar[],
  detector: Detector,
): Turn[] {
  const found: Array<Pick<Turn, "kind" | "bar">> = [];
  if (detector === "SWINGS")
    for (const s of swingPoints(bars, ZONE_LAB.swingBars))
      found.push({ kind: s.kind, bar: s.index });
  else {
    const w = savgolWeights(ZONE_LAB.savgolWindow);
    const m = (ZONE_LAB.savgolWindow - 1) / 2;
    const smooth = (i: number): number =>
      w.reduce((s, c, j) => s + c * (bars[i - m + j]?.close ?? 0), 0);
    for (let i = m + 1; i + 1 + m < bars.length; i += 1) {
      const into = smooth(i) - smooth(i - 1);
      const out = smooth(i + 1) - smooth(i);
      if (into * out < 0)
        found.push({ kind: into > 0 ? "HIGH" : "LOW", bar: i });
    }
  }
  const all = [...before, ...bars];
  return found.flatMap(({ kind, bar }) => {
    const b = bars[bar];
    if (b === undefined) return [];
    const at = before.length + bar;
    const led = all.slice(Math.max(0, at - 13), at + 1);
    const range = led.reduce((s, x) => s + x.high - x.low, 0) / led.length;
    const next = bars.slice(bar + 1, bar + 1 + ZONE_LAB.rejectionBars);
    if (range <= 0 || next.length === 0) return [];
    const price = kind === "HIGH" ? b.high : b.low;
    const away =
      kind === "HIGH"
        ? price - Math.min(...next.map((x) => x.low))
        : Math.max(...next.map((x) => x.high)) - price;
    return [
      {
        kind,
        bar,
        price,
        rejection: Math.max(0, away) / range,
        // Peeking: used at the very bar it turned on, as a finished chart shows it.
        knownAt:
          detector === "SAVGOL_PEEK"
            ? bar - 1
            : Math.min(bars.length - 1, bar + ZONE_LAB.rejectionBars),
      },
    ];
  });
}

interface Building extends Zone {
  rejections: number[];
  last: { session: number; bar: number };
}

/** Adds a turn to the nearest zone it fits, or starts one. */
function place(
  zones: Building[],
  turn: Turn,
  session: number,
  nextId: () => number,
): Building[] {
  const width = turn.price * ZONE_LAB.widthPct;
  const fits = zones
    .filter(
      (z) =>
        Math.max(z.high, turn.price) - Math.min(z.low, turn.price) <= width,
    )
    .sort(
      (a, b) =>
        Math.abs((a.low + a.high) / 2 - turn.price) -
        Math.abs((b.low + b.high) / 2 - turn.price),
    )[0];
  const last = { session, bar: turn.bar };
  if (fits === undefined)
    return [
      ...zones,
      {
        id: nextId(),
        low: turn.price,
        high: turn.price,
        tests: 1,
        rejection: turn.rejection,
        rejections: [turn.rejection],
        last,
      },
    ];
  const apart =
    fits.last.session !== session ||
    turn.bar - fits.last.bar >= ZONE_LAB.testGapBars;
  const rejections = [...fits.rejections, turn.rejection];
  const grown: Building = {
    id: fits.id,
    low: Math.min(fits.low, turn.price),
    high: Math.max(fits.high, turn.price),
    tests: fits.tests + (apart ? 1 : 0),
    rejection: rejections.reduce((a, b) => a + b, 0) / rejections.length,
    rejections,
    last,
  };
  return zones.map((z) => (z.id === fits.id ? grown : z));
}

/** Turns, oldest first, as the zones they make. */
export const joined = (
  turns: ReadonlyArray<{ turn: Turn; session: number }>,
): Zone[] => {
  let id = 0;
  return turns.reduce<Building[]>(
    (zones, { turn, session }) => place(zones, turn, session, () => (id += 1)),
    [],
  );
};

/** Each bar's zones, as they stood before it, for every session. */
export function zonesBySession(
  sessions: readonly Session[],
  detector: Detector,
): Zone[][][] {
  const turns = sessions.map((s, d) =>
    turnsOf(s.bars, sessions[d - 1]?.bars.slice(-13) ?? [], detector),
  );
  return sessions.map((s, d) => {
    let id = 0;
    const nextId = () => (id += 1);
    let zones: Building[] = [];
    const from = Math.max(0, d - ZONE_LAB.lookbackSessions);
    for (let p = from; p < d; p += 1)
      for (const t of turns[p] ?? []) zones = place(zones, t, p, nextId);
    const today = [...(turns[d] ?? [])].sort((a, b) => a.knownAt - b.knownAt);
    let used = 0;
    return s.bars.map((_, j) => {
      for (let t = today[used]; t !== undefined; t = today[used]) {
        if (t.knownAt > j - 1) break;
        zones = place(zones, t, d, nextId);
        used += 1;
      }
      return zones;
    });
  });
}

/** STRONG zones are TESTED ones too; a zone tested twice is in no group. */
export const isIn = (zone: Zone, group: ZoneGroup): boolean =>
  group === "SINGLE"
    ? zone.tests === 1
    : zone.tests >= ZONE_LAB.minTests &&
      (group === "TESTED" || zone.rejection >= ZONE_LAB.strongRejection);

export interface Count {
  bounce: number;
  broke: number;
}

/**
 * Every time price came to a zone of the group, and whether it then went
 * 0.15% back or 0.15% through first, both from the edge it came to. A zone is
 * never wider than 0.10%, so through it is out the other side. `shift` moves
 * a zone, for the made-up ones.
 */
export function reactionsOf(
  bars: readonly LevelBar[],
  zonesAt: readonly (readonly Zone[])[],
  group: ZoneGroup,
  shift: (id: number) => number = () => 0,
): Count {
  const { reachPct, movePct, horizonBars } = ZONE_LAB;
  const out: Count = { bounce: 0, broke: 0 };
  const busyUntil = new Map<number, number>();
  for (let j = 1; j < bars.length; j += 1) {
    const prev = bars[j - 1];
    const bar = bars[j];
    if (prev === undefined || bar === undefined) continue;
    for (const zone of zonesAt[j] ?? []) {
      if (!isIn(zone, group)) continue;
      const by = 1 + shift(zone.id);
      const top = zone.high * by;
      const bottom = zone.low * by;
      const side =
        prev.close > top * (1 + reachPct) && bar.low <= top * (1 + reachPct)
          ? 1
          : prev.close < bottom * (1 - reachPct) &&
              bar.high >= bottom * (1 - reachPct)
            ? -1
            : 0;
      if (side === 0 || (busyUntil.get(zone.id) ?? 0) >= j) continue;
      const edge = side === 1 ? top : bottom;
      const up = edge * (1 + movePct);
      const down = edge * (1 - movePct);
      let k = j;
      if (side === 1 ? bar.low <= down : bar.high >= up) out.broke += 1;
      else
        for (
          k = j + 1;
          k < Math.min(bars.length, j + 1 + horizonBars);
          k += 1
        ) {
          const b = bars[k];
          if (b === undefined) break;
          const isUp = b.high >= up;
          const isDown = b.low <= down;
          if (isUp && isDown) break; // the order inside one bar is unknown
          if (isUp || isDown) {
            if (isUp === (side === 1)) out.bounce += 1;
            else out.broke += 1;
            break;
          }
        }
      busyUntil.set(zone.id, k);
    }
  }
  return out;
}

export interface LabTrade {
  session: number;
  rule: Rule;
  direction: 1 | -1;
  exit: "TARGET" | "STOP" | "TIME";
  /** Net of costs, in percent of the index. */
  net: number;
}

/** An option bought at the next open, on the index net of costs; stop first. */
function trade(
  bars: readonly LevelBar[],
  j: number,
  direction: 1 | -1,
  stop: number,
): Pick<LabTrade, "exit" | "net"> | null {
  const first = bars[j + 1];
  if (first === undefined || minuteOf(first.ts) > LAST_ENTRY) return null;
  const entry = first.open;
  if (direction * (entry - stop) <= 0) return null;
  const target = entry + 2 * (entry - stop);
  for (const b of bars.slice(j + 1)) {
    const held = minuteOf(b.ts) + 5 - minuteOf(first.ts);
    const done = (exit: LabTrade["exit"], price: number) => ({
      exit,
      net:
        ((direction * (price - entry)) / entry) * 100 -
        HISTORY_COST_PCT -
        (HISTORY_DECAY_PCT_PER_HOUR * held) / 60,
    });
    if (direction === 1 ? b.low <= stop : b.high >= stop)
      return done("STOP", stop);
    if (direction === 1 ? b.high >= target : b.low <= target)
      return done("TARGET", target);
    if (minuteOf(b.ts) >= TIME_EXIT) return done("TIME", b.close);
  }
  return null;
}

/**
 * One session's trades at the group's zones, at most one a day for each rule
 * and direction, and how many of its breaks closed back within half an hour.
 */
export function tradesOf(
  bars: readonly LevelBar[],
  zonesAt: readonly (readonly Zone[])[],
  group: ZoneGroup,
  session: number,
): { trades: LabTrade[]; breaks: number; failed: number } {
  const { reachPct, movePct, failBars } = ZONE_LAB;
  const signals: Array<{
    rule: Rule;
    direction: 1 | -1;
    j: number;
    stop: number;
  }> = [];
  const take = (rule: Rule, direction: 1 | -1, j: number, stop: number) =>
    signals.push({ rule, direction, j, stop });
  let breaks = 0;
  let failed = 0;
  for (let j = 1; j < bars.length; j += 1) {
    const prev = bars[j - 1];
    const bar = bars[j];
    if (prev === undefined || bar === undefined) continue;
    for (const zone of zonesAt[j] ?? []) {
      if (!isIn(zone, group)) continue;
      const { low, high } = zone;
      // Came down to it and closed above: bought. Came up, closed below: the other.
      if (
        prev.close > high * (1 + reachPct) &&
        bar.low <= high * (1 + reachPct) &&
        bar.close > high
      )
        take("bounce", 1, j, high * (1 - movePct));
      if (
        prev.close < low * (1 - reachPct) &&
        bar.high >= low * (1 - reachPct) &&
        bar.close < low
      )
        take("bounce", -1, j, low * (1 + movePct));
      // Closed out of the far side.
      for (const direction of [1, -1] as const) {
        const edge = direction === 1 ? high : low;
        if (
          direction * (prev.close - edge) > 0 ||
          direction * (bar.close - edge * (1 + direction * reachPct)) <= 0
        )
          continue;
        breaks += 1;
        take("break", direction, j, edge * (1 - direction * movePct));
        let extreme = direction === 1 ? bar.high : bar.low;
        for (let k = j + 1; k <= j + failBars; k += 1) {
          const b = bars[k];
          if (b === undefined) break;
          extreme =
            direction === 1
              ? Math.max(extreme, b.high)
              : Math.min(extreme, b.low);
          if (direction * (b.close - edge * (1 - direction * reachPct)) < 0) {
            failed += 1;
            take(
              "failed break",
              direction === 1 ? -1 : 1,
              k,
              extreme * (1 + direction * reachPct),
            );
            break;
          }
        }
      }
    }
  }
  // The day's one trade is the first signal seen: a break that began earlier
  // can fail later, and no one could know at the first failure that it would.
  const trades: LabTrade[] = [];
  const taken = new Set<string>();
  for (const { rule, direction, j, stop } of signals.sort(
    (a, b) => a.j - b.j,
  )) {
    const key = `${rule}${String(direction)}`;
    if (taken.has(key)) continue;
    const result = trade(bars, j, direction, stop);
    if (result === null) continue;
    taken.add(key);
    trades.push({ session, rule, direction, ...result });
  }
  return { trades, breaks, failed };
}

/** Deterministic: the same report on every run. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
const totalOf = (counts: readonly Count[]): Count => ({
  bounce: sum(counts.map((c) => c.bounce)),
  broke: sum(counts.map((c) => c.broke)),
});
export const rateOf = (c: Count): number | null =>
  c.bounce + c.broke === 0 ? null : c.bounce / (c.bounce + c.broke);

export interface ReactionResult {
  group: ZoneGroup;
  events: number;
  rate: number | null;
  /** The average rate of the made-up zones, and how often they did as well. */
  madeUp: number | null;
  pMadeUp: number;
  /** STRONG less SINGLE, and how often resampled sessions say none. */
  overSingle: number | null;
  pSingle: number;
}

export interface TradeResult {
  rule: Rule;
  trades: number;
  won: number;
  targetFirst: number;
  stopFirst: number;
  profitFactor: number | null;
  /** Percent of the index a trade, net. */
  expectancy: number;
  /** The deepest fall of the running total, in percent of the index. */
  drawdown: number;
  p: number;
}

export function tradeResult(rule: Rule, all: readonly LabTrade[]): TradeResult {
  const trades = all.filter((t) => t.rule === rule);
  const nets = trades.map((t) => t.net);
  const lost = -sum(nets.filter((x) => x <= 0));
  const mean = nets.length === 0 ? 0 : sum(nets) / nets.length;
  let total = 0;
  let peak = 0;
  let drawdown = 0;
  for (const x of nets) {
    total += x;
    peak = Math.max(peak, total);
    drawdown = Math.max(drawdown, peak - total);
  }
  return {
    rule,
    trades: nets.length,
    won: nets.filter((x) => x > 0).length,
    targetFirst: trades.filter((t) => t.exit === "TARGET").length,
    stopFirst: trades.filter((t) => t.exit === "STOP").length,
    profitFactor: lost === 0 ? null : sum(nets.filter((x) => x > 0)) / lost,
    expectancy: mean,
    drawdown,
    p:
      nets.length > 1 && sampleStdDev(nets) > 0
        ? meanPValue(mean, sampleStdDev(nets), nets.length, 0, "greater")
        : 1,
  };
}

export type DayKind = "UP" | "DOWN" | "SIDEWAYS";
/** What the day turned out to be: a description, known only at its close. */
export function dayKind(bars: readonly LevelBar[]): DayKind {
  const open = bars[0]?.open ?? 1;
  const move = ((bars.at(-1)?.close ?? open) - open) / open;
  return move > 0.003 ? "UP" : move < -0.003 ? "DOWN" : "SIDEWAYS";
}

export interface PeriodResult {
  period: "learn" | "test";
  from: string;
  to: string;
  sessions: number;
  reactions: ReactionResult[];
  trades: TradeResult[];
  /** Breaks of STRONG zones, and those that closed back within half an hour. */
  breaks: number;
  failedBreaks: number;
  byDay: Array<{ kind: DayKind; sessions: number; rate: number | null }>;
}

/** One index, one way of finding turns. */
export function runZoneLab(
  sessions: readonly Session[],
  detector: Detector,
  seed = 17_21,
): PeriodResult[] {
  const { warmupSessions, learnShare, placeboRuns, bootstrapRuns } = ZONE_LAB;
  const zones = zonesBySession(sessions, detector);
  const cut = Math.floor(sessions.length * learnShare);
  return (["learn", "test"] as const).map((period) => {
    const days = sessions
      .map((s, d) => ({ bars: s.bars, d, date: s.date }))
      .filter(
        ({ d }) => d >= warmupSessions && d < cut === (period === "learn"),
      );
    const random = seededRandom(seed + (period === "learn" ? 1 : 2));
    const countsOf = (group: ZoneGroup, madeUp = false): Count[] =>
      days.map(({ bars, d }) => {
        if (!madeUp) return reactionsOf(bars, zones[d] ?? [], group);
        const shifts = new Map<number, number>();
        return reactionsOf(bars, zones[d] ?? [], group, (id) => {
          const known = shifts.get(id);
          if (known !== undefined) return known;
          const by = (random() < 0.5 ? -1 : 1) * (0.0025 + random() * 0.0075);
          shifts.set(id, by);
          return by;
        });
      });
    const single = countsOf("SINGLE");
    const strong = countsOf("STRONG");
    const reactions = (["SINGLE", "TESTED", "STRONG"] as const).map(
      (group): ReactionResult => {
        const counts =
          group === "SINGLE"
            ? single
            : group === "STRONG"
              ? strong
              : countsOf(group);
        const total = totalOf(counts);
        const rate = rateOf(total);
        const made = Array.from({ length: placeboRuns }, () =>
          rateOf(totalOf(countsOf(group, true))),
        ).filter((r): r is number => r !== null);
        const base = rateOf(totalOf(single));
        let noBetter = 0;
        if (group !== "SINGLE" && rate !== null && base !== null)
          for (let run = 0; run < bootstrapRuns; run += 1) {
            const picks = days.map(() => Math.floor(random() * days.length));
            const of = (xs: readonly Count[]) =>
              rateOf(
                totalOf(picks.map((i) => xs[i] ?? { bounce: 0, broke: 0 })),
              );
            const a = of(counts);
            const b = of(single);
            if (a === null || b === null || a <= b) noBetter += 1;
          }
        return {
          group,
          events: total.bounce + total.broke,
          rate,
          madeUp: made.length === 0 ? null : sum(made) / made.length,
          pMadeUp:
            rate === null
              ? 1
              : (made.filter((r) => r >= rate).length + 1) / (made.length + 1),
          overSingle:
            group === "SINGLE" || rate === null || base === null
              ? null
              : rate - base,
          pSingle:
            group === "SINGLE" || rate === null || base === null
              ? 1
              : (noBetter + 1) / (bootstrapRuns + 1),
        };
      },
    );
    const traded = days.map(({ bars, d }) =>
      tradesOf(bars, zones[d] ?? [], "STRONG", d),
    );
    const all = traded.flatMap((t) => t.trades);
    return {
      period,
      from: days[0]?.date ?? "",
      to: days.at(-1)?.date ?? "",
      sessions: days.length,
      reactions,
      trades: RULES.map((rule) => tradeResult(rule, all)),
      breaks: sum(traded.map((t) => t.breaks)),
      failedBreaks: sum(traded.map((t) => t.failed)),
      byDay: (["UP", "DOWN", "SIDEWAYS"] as const).map((kind) => {
        const held = strong.filter(
          (_, i) => dayKind(days[i]?.bars ?? []) === kind,
        );
        return { kind, sessions: held.length, rate: rateOf(totalOf(held)) };
      }),
    };
  });
}

export interface ZoneVerdict {
  /** Strong zones turn price more often than made-up ones. */
  holds: boolean;
  /**
   * More often than a single swing too: counting the tests adds something.
   * Not needed to pass, since a swing at a real level holds as well.
   */
  adds: boolean;
  /** One of the rules makes money after costs. */
  pays: boolean;
  /** Holds and pays. */
  pass: boolean;
  failures: string[];
}

/** The rule fixed beforehand (design §3), over every index together. */
export function zoneVerdict(
  results: ReadonlyMap<string, readonly PeriodResult[]>,
): ZoneVerdict {
  const failures: string[] = [];
  const names = [...results.keys()];
  const of = (name: string, period: "learn" | "test") =>
    results.get(name)?.find((r) => r.period === period);

  /** Better in both periods on every index, and beyond luck in the test months. */
  const better = (
    than: string,
    by: (r: ReactionResult) => number | null,
    chance: (r: ReactionResult) => number,
  ): boolean => {
    const strong = (name: string, period: "learn" | "test") =>
      of(name, period)?.reactions.find((r) => r.group === "STRONG");
    const p = holmAdjust(
      names.map((name) => {
        const r = strong(name, "test");
        return r === undefined ? 1 : chance(r);
      }),
    );
    const problems = names.flatMap((name, n) => {
      const ahead = (["learn", "test"] as const).every((period) => {
        const r = strong(name, period);
        return r !== undefined && (by(r) ?? 0) > 0;
      });
      if (!ahead) return [`${name}: not above ${than} in both periods`];
      const luck = p[n] ?? 1;
      return luck < ZONE_LAB.alpha
        ? []
        : [
            `${name}: above ${than} by no more than luck allows (p ${luck.toFixed(3)})`,
          ];
    });
    failures.push(...problems);
    return names.length > 0 && problems.length === 0;
  };
  const holds = better(
    "made-up zones",
    (r) => (r.rate === null || r.madeUp === null ? null : r.rate - r.madeUp),
    (r) => r.pMadeUp,
  );
  const adds = better(
    "single swings",
    (r) => r.overSingle,
    (r) => r.pSingle,
  );

  const tests = RULES.flatMap((rule) => names.map((name) => ({ rule, name })));
  const tradeOf = (name: string, period: "learn" | "test", rule: Rule) =>
    of(name, period)?.trades.find((t) => t.rule === rule);
  const p = holmAdjust(
    tests.map(({ rule, name }) => tradeOf(name, "test", rule)?.p ?? 1),
  );
  const paying = RULES.filter((rule) =>
    names.every((name) => {
      const i = tests.findIndex((t) => t.rule === rule && t.name === name);
      return (
        (p[i] ?? 1) < ZONE_LAB.alpha &&
        (["learn", "test"] as const).every((period) => {
          const t = tradeOf(name, period, rule);
          return (
            t !== undefined &&
            t.trades >= ZONE_LAB.minTrades &&
            t.expectancy > 0
          );
        })
      );
    }),
  );
  const pays = names.length > 0 && paying.length > 0;
  if (!pays)
    failures.push(
      "no rule made money after costs in both periods on every index, beyond luck",
    );
  return { holds, adds, pays, pass: holds && pays, failures };
}
