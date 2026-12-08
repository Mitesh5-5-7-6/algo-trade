import {
  dailyLevels,
  istDateKey,
  roundLevelsNear,
  roundStepFor,
  sessionLevels,
  type Candle,
  type PriorSession,
} from "@neelkanth/core";
import type { PlanLevels } from "../odds/blind-walk.js";
import type { BookSettings, Side } from "./settings.js";

/** A level this near counts as the same price: floating error, not room. */
const EPSILON = 1e-9;

/**
 * The previous session's high, low and close: the last IST date in
 * `earlier` before `date`, never `date` itself. Null when there is none —
 * the research data has not been backfilled up to the day.
 */
export function priorSession(
  earlier: readonly Candle[],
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
 * The two chart filters of the 2026-12-08 check, from what was known at the
 * plan's candle: the previous session's levels, round 100s, the first hour
 * once it is over, and today's extreme toward the target (`today` is the
 * day's bars up to and including the plan's candle).
 */
export function chartReading(
  prev: PriorSession,
  today: readonly Candle[],
  side: Side,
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
  settings: BookSettings,
): SignalCheck {
  const early = input.candle < settings.lastCandle;
  const tightStop =
    Math.abs(input.plan.entry - input.plan.stop) / input.atr <=
    settings.maxStopAtr + EPSILON;
  const oddsOk =
    input.odds.targetFirst / input.odds.replays >= settings.minTargetOdds;
  const cprOk = !settings.cprFilter || input.reading.cpr !== "WRONG_SIDE";
  const roomOk =
    !settings.roomFilter || input.reading.roomR >= settings.minRoomR - EPSILON;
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
