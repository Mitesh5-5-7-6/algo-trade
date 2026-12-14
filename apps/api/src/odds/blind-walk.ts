import { createHash } from "node:crypto";
import {
  canonicalJson,
  istDateKey,
  istDayStart,
  intervalMs,
  NSE_DEFAULT_SESSION,
  parseHHMM,
  type Candle,
  type CandleInterval,
  type RiskLimits,
} from "@neelkanth/core";
import { atr } from "@neelkanth/indicators";
import { recentHigh, recentLow } from "@neelkanth/strategies";
import type { MarketHours } from "../replay/sessions.js";
import { OddsRefusal } from "./refusal.js";
import {
  runSetupOdds,
  type SetupOddsManifest,
  type SetupOddsRun,
} from "./run.js";
import type { ResampledVerdict } from "./verdict.js";

/** Bumped whenever the same bars and settings would give a different walk. */
export const BLIND_WALK_VERSION = "1";

/**
 * How a candle's two plans are set, from the bars known when it closed
 * (operator request 2026-12-07: "you generate an entry, stop and target").
 */
export interface BlindWalkRule {
  /** The day's own candles whose low (CE) or high (PE) the stop goes beyond. */
  swingBars: number;
  /** The ATR's period, Wilder's, on 5-minute bars. */
  atrPeriod: number;
  /** The stop is never nearer the entry than this many ATRs. */
  minStopAtr: number;
  /** The target, in multiples of the stop's distance. */
  targetR: number;
}

/**
 * The stop beyond the last three candles' swing, as the project's own rules
 * place theirs beyond a swing (`recentLow` / `recentHigh`), but at least one
 * ATR(14) away; the target at 2R, EMA_CROSSOVER's default.
 */
export const DEFAULT_BLIND_WALK_RULE: BlindWalkRule = {
  swingBars: 3,
  atrPeriod: 14,
  minStopAtr: 1,
  targetR: 2,
};

/**
 * Bars before the day the ATR is folded over, in periods: 70 at 14, about a
 * session. Enough that it is ready at the first candle, and fixed, so the
 * walk does not depend on how much history happened to be loaded.
 */
const WARMUP_PERIODS = 5;

/** One plan's levels, in the underlying's points. */
export interface PlanLevels {
  entry: number;
  stop: number;
  target: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * A candle's CE plan (long the index) and PE plan (short it), from what was
 * known when it closed: `earlier`, bars before the day, oldest first, and
 * `today`, the day's bars up to and including that candle. Nothing else.
 *
 * The entry is the candle's close. The stop goes beyond the lowest low (CE)
 * or highest high (PE) of the day's last `swingBars` candles — the day's
 * own, not the session before's — but never nearer than `minStopAtr` ATRs.
 * The target is `targetR` times the stop's distance. Levels are to the paisa,
 * so the printed numbers are the plan's own.
 */
export function plansAt(
  earlier: readonly Candle[],
  today: readonly Candle[],
  rule: BlindWalkRule,
): { atr: number; ce: PlanLevels; pe: PlanLevels } {
  const candle = today.at(-1);
  if (candle === undefined)
    throw new OddsRefusal("no candle of the day has closed: nothing to plan");

  const indicator = atr(rule.atrPeriod);
  let state = indicator.init();
  for (const bar of earlier.slice(-rule.atrPeriod * WARMUP_PERIODS))
    state = indicator.fold(state, bar);
  for (const bar of today) state = indicator.fold(state, bar);
  const range = indicator.read(state)?.[indicator.key];
  if (range === undefined)
    throw new OddsRefusal(
      `fewer than ${String(rule.atrPeriod)} bars by ${clock(candle.ts)}: no ATR to size a stop by`,
    );

  const entry = candle.close;
  const floor = rule.minStopAtr * range;
  const ceStop = round2(
    Math.min(recentLow(today, rule.swingBars) ?? entry, entry - floor),
  );
  const peStop = round2(
    Math.max(recentHigh(today, rule.swingBars) ?? entry, entry + floor),
  );
  if (!(ceStop < entry) || !(peStop > entry))
    throw new OddsRefusal(
      `the bars to ${clock(candle.ts)} did not move: no room for a stop`,
    );
  return {
    atr: range,
    ce: {
      entry,
      stop: ceStop,
      target: round2(entry + rule.targetR * (entry - ceStop)),
    },
    pe: {
      entry,
      stop: peStop,
      target: round2(entry - rule.targetR * (peStop - entry)),
    },
  };
}

export interface BlindWalkRequest {
  /** The underlying, e.g. `NSE:NIFTY50-INDEX`. */
  symbol: string;
  /** The IST date walked, "YYYY-MM-DD". */
  date: string;
  /**
   * The symbol's bars before `date`: the Time Machine's pool and the ATR's
   * warm-up. Any bar on or after `date` is dropped, never read.
   */
  earlier: readonly Candle[];
  /**
   * The walked day's bars from the bell, as far as they go: a session still
   * running stops short of the close.
   */
  day: readonly Candle[];
  /**
   * The candle size walked (17.15); `earlier` and `day` are bars of it. An
   * hour's grid from 09:15 ends on the 15:15 quarter-hour. Absent: 5m.
   */
  interval?: CandleInterval;
  rule: BlindWalkRule;
  resampling: { replays: number; seed: number; window: number };
  /** Draw only from the most recent N full sessions. Absent: every one held. */
  lookbackSessions?: number;
  hours: MarketHours;
  allocatedCapital: number;
  limits: RiskLimits;
  /**
   * A candle's plans and odds from an earlier walk of the same day, reused
   * rather than worked out again, and the new ones added (17.15). Safe
   * because a candle's plans read only the bars up to it and the sessions
   * before the day, and those do not change; a live run walking every
   * minute would otherwise ask the Time Machine again for every candle.
   */
  memo?: BlindWalkMemo;
}

/** One walked candle's blind half, as `memo` keeps it. */
export interface BlindWalkMemoEntry {
  row: Omit<BlindWalkRow, "ce" | "pe">;
  ce: Omit<BlindWalkSide, "outcome">;
  pe: Omit<BlindWalkSide, "outcome">;
  pool: SetupOddsManifest["pool"];
}

export type BlindWalkMemo = Map<string, BlindWalkMemoEntry>;

/** The Time Machine's resampled answer for one plan, as it printed it. */
export interface BlindWalkOdds {
  replays: number;
  targetFirst: number;
  stopFirst: number;
  neither: number;
  /** `1 / (1 + R)`: the share of decided replays the target needs to pay. */
  breakEven: number;
  /**
   * The target's share of the decided replays over `breakEven`, in points:
   * within ±5 the Time Machine calls it near break-even.
   */
  edgePoints: ResampledVerdict["edgePoints"];
  verdict: ResampledVerdict["verdict"];
  /** The Time Machine's fingerprint: `odds.mts` given this plan prints it. */
  fingerprint: string;
}

/**
 * What the day did with a plan, read only after every plan was set. A
 * candle that reaches both levels counts as the stop, as in a replay.
 */
export type BlindWalkOutcome =
  | { kind: "TARGET"; bar: number; at: string }
  | {
      kind: "STOP";
      bar: number;
      at: string;
      /** It opened at or beyond the stop. */
      gap: boolean;
      /**
       * It reached the target too: five-minute bars cannot say which came
       * first, and like the Time Machine the walk counts the stop.
       */
      both: boolean;
    }
  | { kind: "NEITHER"; closeR: number }
  | { kind: "OPEN"; after: string };

export interface BlindWalkSide extends PlanLevels {
  /** CE is the long plan, PE the short one. */
  side: "LONG" | "SHORT";
  odds: BlindWalkOdds;
  outcome: BlindWalkOutcome;
}

export interface BlindWalkRow {
  /** The candle's bar of the session, 0 at the bell. */
  bar: number;
  /** When the candle opened, "09:15" for the first. */
  candle: string;
  /** When it closed and the plans were set: the Time Machine's `--time`. */
  time: string;
  close: number;
  atr: number;
  ce: BlindWalkSide;
  pe: BlindWalkSide;
}

export interface BlindWalkSideSummary {
  plans: number;
  /** The per-candle odds averaged, as shares of each plan's replays. */
  meanOdds: { target: number; stop: number; neither: number };
  happened: { target: number; stop: number; neither: number; open: number };
}

export interface BlindWalkManifest {
  version: string;
  symbol: string;
  date: string;
  /** The candle size, when not 5m: a 5-minute walk's fingerprint is as before 17.15. */
  interval?: CandleInterval;
  rule: BlindWalkRule;
  resampling: { replays: number; seed: number; window: number };
  lookbackSessions: number | null;
  /** The Time Machine's pool — the same for every plan of the walk. */
  pool: SetupOddsManifest["pool"];
  /** Bars of the walked day held, and whether they reach the close. */
  dayBars: number;
  complete: boolean;
  /** How the session ended, when the bars before its last did not move. */
  frozenClose: FrozenClose | null;
  /** The pool's sessions that end so too: their last bars are drawn as moves. */
  poolFrozenCloses: number;
}

export interface BlindWalkResult {
  manifest: BlindWalkManifest;
  rows: BlindWalkRow[];
  summary: { ce: BlindWalkSideSummary; pe: BlindWalkSideSummary };
  /** sha256 of the canonical manifest, rows and summary. */
  fingerprint: string;
}

/** How long after a bar's close the broker may still be finishing it. */
const STORE_GRACE_MS = 60_000;

/**
 * The day's bars that had closed by `now`, and the rest (17.10). A bar has
 * closed when its five minutes are over and, if it says when it was stored,
 * it was stored a minute after them or later: a backfill that fetched a bar
 * part way through kept only its first minutes. The closed bars are the run
 * of them from the first, so the walk stays on the grid; the first bar that
 * has not closed and every bar after it are `forming`.
 */
export function closedBars(
  bars: readonly Candle[],
  now: number,
): { closed: Candle[]; forming: Candle[] } {
  const sorted = [...bars].sort((a, b) => a.ts - b.ts);
  const first = sorted.findIndex((bar) => {
    const over = bar.ts + intervalMs(bar.interval);
    return (
      over > now ||
      (bar.ingestedAt !== undefined && bar.ingestedAt < over + STORE_GRACE_MS)
    );
  });
  const cut = first === -1 ? sorted.length : first;
  return { closed: sorted.slice(0, cut), forming: sorted.slice(cut) };
}

/**
 * A session that ends frozen: its bars before the last did not move, and the
 * last went to the close in one stroke, as a closing price set in one print
 * would. Every stored NIFTY session from August 2026 ends so: 15:15 and 15:20
 * flat, 15:25 the jump.
 */
export interface FrozenClose {
  /** The first of the bars, before the last, that did not move. */
  from: string;
  /** How many: counted back from the bar before the last. */
  bars: number;
  /** The last bar's move, open to close, in points. */
  lastMove: number;
}

/**
 * The run of bars before a full session's last whose high is their low, and
 * how far the last one moved; null when the bar before the last moved, or
 * the session is not over (17.10). Plans set on those bars stand on a price
 * that did not move, and a plan graded by the last bar alone was decided by
 * the jump.
 */
export function frozenClose(
  day: readonly Candle[],
  barsPerSession: number,
): FrozenClose | null {
  const bars = [...day].sort((a, b) => a.ts - b.ts);
  const last = bars[barsPerSession - 1];
  if (bars.length !== barsPerSession || last === undefined) return null;
  let first = barsPerSession - 1;
  while (first > 0 && bars[first - 1]?.high === bars[first - 1]?.low)
    first -= 1;
  const from = bars[first];
  if (first === barsPerSession - 1 || from === undefined) return null;
  return {
    from: clock(from.ts),
    bars: barsPerSession - 1 - first,
    lastMove: Math.round((last.close - last.open) * 100) / 100,
  };
}

/**
 * One session through the Time Machine, candle by candle, blind
 * (PLAN.md 17.10).
 *
 * In two passes. The first sets each candle's plans from the bars up to it
 * and asks the Time Machine for their odds, from the sessions before the
 * day alone (D8). The second, only once every plan is set, reads the bars
 * after each candle to say what really happened to it. A candle is walked
 * when a bar follows it in a full session: 09:15 to 15:20.
 */
export async function blindWalk(
  request: BlindWalkRequest,
): Promise<BlindWalkResult> {
  const { symbol, date, rule } = request;
  // "Before the day" is a comparison of date keys as text, so only a key
  // that istDateKey would give itself keeps the walked day out of it.
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    istDateKey(istDayStart(date)) !== date
  )
    throw new OddsRefusal(`"${date}" is not an IST date, YYYY-MM-DD`);
  const whole = (name: string, value: number | undefined): void => {
    if (value !== undefined && !(Number.isInteger(value) && value >= 1))
      throw new OddsRefusal(
        `${name} must be a whole number, 1 or more; got ${String(value)}`,
      );
  };
  const above = (name: string, value: number): void => {
    if (!(value > 0))
      throw new OddsRefusal(
        `${name} must be more than 0; got ${String(value)}`,
      );
  };
  whole("swingBars", rule.swingBars);
  whole("atrPeriod", rule.atrPeriod);
  above("minStopAtr", rule.minStopAtr);
  above("targetR", rule.targetR);
  whole("lookbackSessions", request.lookbackSessions);
  const session = NSE_DEFAULT_SESSION;
  const open = parseHHMM(session.open);
  const interval = request.interval ?? "5m";
  const width = intervalMs(interval);
  const minutes = width / 60_000;
  // An hour's grid ends on the 15:15 quarter-hour, its seventh bar.
  const barsPerSession = Math.ceil((parseHHMM(session.close) - open) / minutes);
  const firstTs = istDayStart(date) + open * 60_000;

  const day = [...request.day].sort((a, b) => a.ts - b.ts);
  if (day.length === 0)
    throw new OddsRefusal(`no bars of ${symbol} on ${date}: nothing to walk`);
  day.forEach((bar, i) => {
    if (
      i >= barsPerSession ||
      bar.symbol !== symbol ||
      bar.interval !== interval ||
      bar.ts !== firstTs + i * width
    )
      throw new OddsRefusal(
        `the ${date} bars of ${symbol} are not the regular ${String(minutes)}-minute grid from ${session.open}: bar ${String(i)} is ${bar.symbol} ${bar.interval} at ${clock(bar.ts)}`,
      );
  });
  const earlier = request.earlier
    .filter((c) => c.symbol === symbol && istDateKey(c.ts) < date)
    .sort((a, b) => a.ts - b.ts);
  // What a candle's blind half depends on besides its own bars, so a memo
  // entry is only read back by a walk that would work out the same.
  // The day's bars to a candle are chained, so any change to one of them
  // misses the memo for that candle and every one after it.
  const memoBase = canonicalJson({
    symbol,
    date,
    interval,
    rule,
    resampling: request.resampling,
    lookbackSessions: request.lookbackSessions ?? null,
    earlier: [earlier.length, earlier[0]?.ts ?? null, earlier.at(-1)?.ts ?? null],
  });
  let chain = createHash("sha256").update(memoBase).digest("hex");

  // Pass 1, blind: what each candle's plans were, and their odds.
  const blind: Omit<BlindWalkRow, "ce" | "pe">[] = [];
  const sides: {
    ce: Omit<BlindWalkSide, "outcome">;
    pe: Omit<BlindWalkSide, "outcome">;
  }[] = [];
  let pool: SetupOddsManifest["pool"] | null = null;
  const walked = Math.min(day.length, barsPerSession - 1);
  for (let k = 0; k < walked; k += 1) {
    const latest = day[k];
    if (latest === undefined) throw new Error("a walked candle lost its bar");
    chain = createHash("sha256")
      .update(
        `${chain}|${canonicalJson([latest.ts, latest.open, latest.high, latest.low, latest.close])}`,
      )
      .digest("hex");
    const kept = request.memo?.get(chain);
    if (kept !== undefined) {
      pool ??= kept.pool;
      blind.push(kept.row);
      sides.push({ ce: kept.ce, pe: kept.pe });
      continue;
    }
    const known = day.slice(0, k + 1);
    const { atr: range, ce, pe } = plansAt(earlier, known, rule);
    const time = clock(firstTs + (k + 1) * width);
    const ask = (side: "LONG" | "SHORT", levels: PlanLevels) =>
      runSetupOdds({
        plan: { symbol, side, ...levels, date, time },
        candles: earlier,
        resampling: request.resampling,
        ...(request.lookbackSessions === undefined
          ? {}
          : { lookbackSessions: request.lookbackSessions }),
        hours: request.hours,
        allocatedCapital: request.allocatedCapital,
        limits: request.limits,
      });
    const ceRun = await ask("LONG", ce);
    const peRun = await ask("SHORT", pe);
    pool ??= ceRun.manifest.pool;
    const row = {
      bar: k,
      candle: clock(firstTs + k * width),
      time,
      close: known[k]?.close ?? Number.NaN,
      atr: range,
    };
    const both = {
      ce: { side: "LONG" as const, ...ce, odds: oddsOf(ceRun) },
      pe: { side: "SHORT" as const, ...pe, odds: oddsOf(peRun) },
    };
    blind.push(row);
    sides.push(both);
    request.memo?.set(chain, { row, ...both, pool: ceRun.manifest.pool });
  }
  if (pool === null)
    throw new OddsRefusal(`no candle of ${date} has a bar after it to walk`);

  // Pass 2: only now the bars after each candle are read.
  const complete = day.length === barsPerSession;
  const rows: BlindWalkRow[] = blind.map((row, i) => {
    const both = sides[i];
    if (both === undefined) throw new Error("a walked candle lost its plans");
    return {
      ...row,
      ce: { ...both.ce, outcome: outcomeOf(both.ce, day, row.bar, complete) },
      pe: { ...both.pe, outcome: outcomeOf(both.pe, day, row.bar, complete) },
    };
  });

  // Grouped once: a year of 1-minute bars read per pool date is slow.
  const byDate = new Map<string, Candle[]>();
  for (const c of earlier) {
    const key = istDateKey(c.ts);
    const bars = byDate.get(key);
    if (bars === undefined) byDate.set(key, [c]);
    else bars.push(c);
  }
  const manifest: BlindWalkManifest = {
    version: BLIND_WALK_VERSION,
    symbol,
    date,
    ...(interval === "5m" ? {} : { interval }),
    rule,
    resampling: request.resampling,
    lookbackSessions: request.lookbackSessions ?? null,
    pool,
    dayBars: day.length,
    complete,
    frozenClose: frozenClose(day, barsPerSession),
    poolFrozenCloses: pool.dates.filter(
      (d) => frozenClose(byDate.get(d) ?? [], barsPerSession) !== null,
    ).length,
  };
  const summary = {
    ce: summarise(rows.map((row) => row.ce)),
    pe: summarise(rows.map((row) => row.pe)),
  };
  const fingerprint = createHash("sha256")
    .update(canonicalJson({ manifest, rows, summary }))
    .digest("hex");
  return { manifest, rows, summary, fingerprint };
}

function oddsOf(run: SetupOddsRun): BlindWalkOdds {
  const { resampled, resampledVerdict } = run.result;
  return {
    replays: resampled.replays,
    targetFirst: resampled.targetFirst,
    stopFirst: resampled.stopFirst,
    neither: resampled.neither,
    breakEven: resampledVerdict.breakEven,
    edgePoints: resampledVerdict.edgePoints,
    verdict: resampledVerdict.verdict,
    fingerprint: run.fingerprint,
  };
}

/** The bars after the plan's candle, the stop checked first, as `resample`. */
function outcomeOf(
  plan: Omit<BlindWalkSide, "outcome">,
  day: readonly Candle[],
  from: number,
  complete: boolean,
): BlindWalkOutcome {
  const long = plan.side === "LONG";
  for (let j = from + 1; j < day.length; j += 1) {
    const bar = day[j];
    if (bar === undefined) break;
    if (long ? bar.low <= plan.stop : bar.high >= plan.stop)
      return {
        kind: "STOP",
        bar: j,
        at: clock(bar.ts),
        gap: long ? bar.open <= plan.stop : bar.open >= plan.stop,
        both: long ? bar.high >= plan.target : bar.low <= plan.target,
      };
    if (long ? bar.high >= plan.target : bar.low <= plan.target)
      return { kind: "TARGET", bar: j, at: clock(bar.ts) };
  }
  const last = day.at(-1);
  if (last === undefined) throw new Error("a walked day lost its bars");
  if (!complete) return { kind: "OPEN", after: clock(last.ts) };
  return {
    kind: "NEITHER",
    closeR:
      ((long ? 1 : -1) * (last.close - plan.entry)) /
      Math.abs(plan.entry - plan.stop),
  };
}

function summarise(sides: readonly BlindWalkSide[]): BlindWalkSideSummary {
  const plans = sides.length;
  const mean = (pick: (odds: BlindWalkOdds) => number): number =>
    plans === 0
      ? 0
      : sides.reduce((sum, s) => sum + pick(s.odds) / s.odds.replays, 0) /
        plans;
  const count = (kind: BlindWalkOutcome["kind"]): number =>
    sides.filter((s) => s.outcome.kind === kind).length;
  return {
    plans,
    meanOdds: {
      target: mean((o) => o.targetFirst),
      stop: mean((o) => o.stopFirst),
      neither: mean((o) => o.neither),
    },
    happened: {
      target: count("TARGET"),
      stop: count("STOP"),
      neither: count("NEITHER"),
      open: count("OPEN"),
    },
  };
}

/** IST "HH:MM" of a timestamp. */
function clock(ts: number): string {
  return new Date(ts + 19_800_000).toISOString().slice(11, 16);
}
