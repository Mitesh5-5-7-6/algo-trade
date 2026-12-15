import {
  dailyLevels,
  istDateKey,
  roundLevelsNear,
  roundStepFor,
  sessionLevels,
  type Candle,
  type LevelBar,
  type PriorSession,
} from "@neelkanth/core";
import { atr } from "@neelkanth/indicators";
import { recentHigh, recentLow } from "./shared.js";

/**
 * The virtual book's rule (PLAN.md 17.10, 17.11, 14.48): a candle's CE and PE
 * plans, the CPR and room readings, and the three conditions with the two
 * filters. Pure, and the one implementation: the research run on the PC
 * (`apps/api/src/virtual-book/`, `apps/api/src/odds/blind-walk.ts`) and the
 * paper strategy in the trading process both decide by it.
 */

/** CE is the long plan on the index, bought as a call; PE the short one, as a put. */
export type BookSide = "CE" | "PE";

/** How a candle's two plans are set, from the bars known when it closed. */
export interface PlanRule {
  /** The day's own candles whose low (CE) or high (PE) the stop goes beyond. */
  swingBars: number;
  /** The ATR's period, Wilder's. */
  atrPeriod: number;
  /** The stop is never nearer the entry than this many ATRs. */
  minStopAtr: number;
  /** The target, in multiples of the stop's distance. */
  targetR: number;
}

/**
 * The stop beyond the last three candles' swing (`recentLow` / `recentHigh`),
 * but at least one ATR(14) away; the target at 2R.
 */
export const DEFAULT_PLAN_RULE: PlanRule = {
  swingBars: 3,
  atrPeriod: 14,
  minStopAtr: 1,
  targetR: 2,
};

/**
 * Bars before the day the ATR is folded over, in periods: 70 at 14, about a
 * session. Enough that it is ready at the first candle, and fixed, so a plan
 * does not depend on how much history happened to be loaded.
 */
const WARMUP_PERIODS = 5;

/** One plan's levels, in the underlying's points. */
export interface PlanLevels {
  entry: number;
  stop: number;
  target: number;
}

export type PlanResult =
  | { ok: true; atr: number; ce: PlanLevels; pe: PlanLevels }
  | { ok: false; reason: string };

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** IST "HH:MM" of a timestamp. */
const clock = (ts: number): string =>
  new Date(ts + 19_800_000).toISOString().slice(11, 16);

/**
 * A candle's CE plan (long the index) and PE plan (short it), from what was
 * known when it closed: `earlier`, bars before the day, oldest first, and
 * `today`, the day's bars up to and including that candle. Nothing else.
 *
 * The entry is the candle's close. The stop goes beyond the lowest low (CE)
 * or highest high (PE) of the day's last `swingBars` candles — the day's
 * own, not the session before's — but never nearer than `minStopAtr` ATRs.
 * The target is `targetR` times the stop's distance. Levels are to the paisa.
 * A candle no plan can be set on is refused with its reason.
 */
export function planLevelsAt(
  earlier: readonly Candle[],
  today: readonly Candle[],
  rule: PlanRule,
): PlanResult {
  const candle = today.at(-1);
  if (candle === undefined)
    return { ok: false, reason: "no candle of the day has closed: nothing to plan" };

  const indicator = atr(rule.atrPeriod);
  let state = indicator.init();
  for (const bar of earlier.slice(-rule.atrPeriod * WARMUP_PERIODS))
    state = indicator.fold(state, bar);
  for (const bar of today) state = indicator.fold(state, bar);
  const range = indicator.read(state)?.[indicator.key];
  if (range === undefined)
    return {
      ok: false,
      reason: `fewer than ${String(rule.atrPeriod)} bars by ${clock(candle.ts)}: no ATR to size a stop by`,
    };

  const entry = candle.close;
  const floor = rule.minStopAtr * range;
  const ceStop = round2(
    Math.min(recentLow(today, rule.swingBars) ?? entry, entry - floor),
  );
  const peStop = round2(
    Math.max(recentHigh(today, rule.swingBars) ?? entry, entry + floor),
  );
  if (!(ceStop < entry) || !(peStop > entry))
    return {
      ok: false,
      reason: `the bars to ${clock(candle.ts)} did not move: no room for a stop`,
    };
  return {
    ok: true,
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

/** A level this near counts as the same price: floating error, not room. */
const EPSILON = 1e-9;

/**
 * The previous session's high, low and close: the last IST date in
 * `earlier` before `date`, never `date` itself. Null when there is none.
 */
export function priorSession(
  earlier: readonly LevelBar[],
  date: string,
): PriorSession | null {
  let last: string | null = null;
  for (const bar of earlier) {
    const key = istDateKey(bar.ts);
    if (key < date && (last === null || key > last)) last = key;
  }
  if (last === null) return null;
  const bars = earlier
    .filter((bar) => istDateKey(bar.ts) === last)
    .sort((a, b) => a.ts - b.ts);
  const final = bars.at(-1);
  if (final === undefined) return null;
  return {
    high: Math.max(...bars.map((b) => b.high)),
    low: Math.min(...bars.map((b) => b.low)),
    close: final.close,
  };
}

/** Where the plan's entry sits against the day's CPR, and the room ahead of it. */
export interface ChartReading {
  /** BEYOND: on the trade's side of the CPR; WRONG_SIDE: on the other. */
  cpr: "BEYOND" | "INSIDE" | "WRONG_SIDE";
  /** The nearest level toward the target, in R; Infinity when there is none. */
  roomR: number;
  /**
   * The same without today's own extreme — on a falling day the day's low
   * sits just under a PE entry, so this is kept to test that variant forward.
   */
  roomRWithoutDayExtreme: number;
}

/**
 * The two chart filters, from what was known at the plan's candle: the
 * previous session's levels, round 100s, the first hour once it is over, and
 * today's extreme toward the target (`today` is the day's bars up to and
 * including the plan's candle).
 */
export function chartReading(
  prev: PriorSession,
  today: readonly LevelBar[],
  side: BookSide,
  plan: PlanLevels,
): ChartReading {
  const levels = dailyLevels(prev);
  const dir = side === "CE" ? 1 : -1;
  const risk = Math.abs(plan.entry - plan.stop);
  const known = [
    levels.pdh,
    levels.pdl,
    levels.pdc,
    levels.pivot,
    levels.r1,
    levels.s1,
    levels.bc,
    levels.tc,
    ...roundLevelsNear(plan.entry, roundStepFor(plan.entry), 3),
  ];
  const session = sessionLevels(today, {
    intervalMinutes: 5,
    orMinutes: 15,
    ibMinutes: 60,
  });
  if (session?.ibHigh != null && session.ibLow != null)
    known.push(session.ibHigh, session.ibLow);
  const extreme =
    dir === 1
      ? Math.max(...today.map((b) => b.high))
      : Math.min(...today.map((b) => b.low));

  const nearest = (candidates: readonly number[]): number => {
    let best = Infinity;
    for (const level of candidates) {
      const ahead = (level - plan.entry) * dir;
      if (ahead > EPSILON && ahead < best) best = ahead;
    }
    return best / risk;
  };

  const cpr =
    dir === 1
      ? plan.entry > levels.tc
        ? "BEYOND"
        : plan.entry >= levels.bc
          ? "INSIDE"
          : "WRONG_SIDE"
      : plan.entry < levels.bc
        ? "BEYOND"
        : plan.entry <= levels.tc
          ? "INSIDE"
          : "WRONG_SIDE";

  return {
    cpr,
    roomR: nearest([...known, extreme]),
    roomRWithoutDayExtreme: nearest(known),
  };
}

/** The rule's settings: the three conditions and the two filters. */
export interface SignalRule {
  /** A plan's candle must start before this, "HH:MM" IST. */
  lastCandle: string;
  /** The stop no further from the entry than this many ATR(14). */
  maxStopAtr: number;
  /** The Time Machine's target-first share of all replays, at least. */
  minTargetOdds: number;
  /** Not on the wrong side of the day's CPR (PE: above it; CE: below it). */
  cprFilter: boolean;
  /** No level nearer than `minRoomR` toward the target. */
  roomFilter: boolean;
  minRoomR: number;
}

/** As the operator decided 2026-12-08. */
export const DEFAULT_SIGNAL_RULE: SignalRule = {
  lastCandle: "14:30",
  maxStopAtr: 1.5,
  minTargetOdds: 0.3,
  cprFilter: true,
  roomFilter: true,
  minRoomR: 1,
};

/** Each condition and filter, kept on the record whether it passed or not. */
export interface SignalCheck {
  early: boolean;
  tightStop: boolean;
  oddsOk: boolean;
  cprOk: boolean;
  roomOk: boolean;
  /** The three conditions: the shadow record keeps every one. */
  three: boolean;
  /** The three and both filters (each when on): the money book's rule. */
  all: boolean;
}

export function checkSignal(
  input: {
    candle: string;
    atr: number;
    plan: PlanLevels;
    odds: { targetFirst: number; replays: number };
    reading: ChartReading;
  },
  rule: SignalRule,
): SignalCheck {
  const early = input.candle < rule.lastCandle;
  const tightStop =
    Math.abs(input.plan.entry - input.plan.stop) / input.atr <=
    rule.maxStopAtr + EPSILON;
  const oddsOk =
    input.odds.targetFirst / input.odds.replays >= rule.minTargetOdds;
  const cprOk = !rule.cprFilter || input.reading.cpr !== "WRONG_SIDE";
  const roomOk =
    !rule.roomFilter || input.reading.roomR >= rule.minRoomR - EPSILON;
  const three = early && tightStop && oddsOk;
  return {
    early,
    tightStop,
    oddsOk,
    cprOk,
    roomOk,
    three,
    all: three && cprOk && roomOk,
  };
}
