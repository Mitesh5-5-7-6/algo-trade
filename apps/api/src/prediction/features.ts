import { averageTrueRange, istMinuteOfDay, type Candle } from "@neelkanth/core";
import {
  bollinger,
  ema,
  macd,
  rsi,
  supertrend,
  type Indicator,
} from "@neelkanth/indicators";
import { candleLayers } from "@neelkanth/strategies";
import type { PoolSession } from "../odds/pool.js";

/** Bumped whenever the same bars would give different features. */
export const FEATURES_VERSION = "1";

/**
 * CONTEXT says how much the market is likely to move and nothing of which
 * way, so every arm has it; the other three are what is compared (D2, D9).
 */
export type FeatureGroup = "CONTEXT" | "CANDLE" | "CHART" | "INDICATORS";

export interface FeatureDefinition {
  name: string;
  group: FeatureGroup;
  /** In the operator's words, for a prediction's evidence. */
  words: string;
}

const define = <const T extends readonly FeatureDefinition[]>(list: T): T =>
  list;

/** Every feature, in the order a row holds them. Positive leans up (D2). */
export const FEATURES = define([
  { name: "minute", group: "CONTEXT", words: "the time of day" },
  {
    name: "minuteSquared",
    group: "CONTEXT",
    words: "how near the open or close it is",
  },
  {
    name: "atrRatio",
    group: "CONTEXT",
    words: "how lively the market is against its last day",
  },
  { name: "rangeAtr", group: "CONTEXT", words: "the size of this candle" },
  { name: "candlePattern", group: "CANDLE", words: "the candle pattern" },
  { name: "bodyAtr", group: "CANDLE", words: "the candle's body" },
  {
    name: "closeInRange",
    group: "CANDLE",
    words: "where the candle closed in its range",
  },
  { name: "insideBar", group: "CANDLE", words: "an inside bar" },
  {
    name: "structure",
    group: "CHART",
    words: "the trend of the last highs and lows",
  },
  {
    name: "chartPattern",
    group: "CHART",
    words: "a chart pattern just broken",
  },
  {
    name: "placeInDay",
    group: "CHART",
    words: "where price is in the day's range",
  },
  {
    name: "fromPreviousClose",
    group: "CHART",
    words: "the distance from yesterday's close",
  },
  {
    name: "beyondPreviousDay",
    group: "CHART",
    words: "being outside yesterday's range",
  },
  { name: "rsi", group: "INDICATORS", words: "RSI(14)" },
  { name: "emaGap", group: "INDICATORS", words: "EMA 9 against EMA 21" },
  { name: "macdHistogram", group: "INDICATORS", words: "the MACD histogram" },
  {
    name: "bollingerPlace",
    group: "INDICATORS",
    words: "the place in the Bollinger band",
  },
  { name: "supertrend", group: "INDICATORS", words: "Supertrend" },
  { name: "move3", group: "INDICATORS", words: "the last 3 candles' move" },
  { name: "move6", group: "INDICATORS", words: "the last 6 candles' move" },
]);

export type FeatureName = (typeof FEATURES)[number]["name"];

/** One candle as the model sees it: known in full when the candle closed. */
export interface FeatureRow {
  /** The bar's place in its session: 0 is 09:15. */
  bar: number;
  close: number;
  /** ATR(14) at the close: the unit the outcome is measured in. */
  atr: number;
  /** In `FEATURES` order. */
  values: number[];
}

export interface SessionFeatures {
  date: string;
  /** One for every bar; null where an indicator is still warming up. */
  rows: (FeatureRow | null)[];
}

/** An indicator's reading after each bar, folded once from the first. */
function readings<S>(
  indicator: Indicator<S>,
  bars: readonly Candle[],
): (Readonly<Record<string, number>> | null)[] {
  let state = indicator.init();
  return bars.map((bar) => {
    state = indicator.fold(state, bar);
    return indicator.ready(state) ? indicator.read(state) : null;
  });
}

/**
 * Every session's features, oldest first. Each row is made from the bars up
 * to and including its own, and nothing later: the indicators fold forward
 * over all the bars, and the patterns are read from the session before and
 * the day so far, as the confluence reads them (17.17). The first session has
 * no session before it, so no rows.
 *
 * `rowsFrom` skips the rows of the sessions before it, which come back empty:
 * the indicators still fold over every bar, so the rows that are made are the
 * ones the whole run makes. Reading the patterns is most of the time a year
 * takes; a live day needs only its own (17.22 D3).
 */
export function sessionFeatures(
  sessions: readonly PoolSession[],
  options: { rowsFrom?: number } = {},
): SessionFeatures[] {
  const rowsFrom = options.rowsFrom ?? 0;
  const flat = sessions.flatMap((s) => s.bars);
  const atrs = averageTrueRange(flat);
  const rsi14 = readings(rsi(14), flat);
  const fast = readings(ema(9), flat);
  const slow = readings(ema(21), flat);
  const macdLine = readings(macd(12, 26, 9), flat);
  const bands = readings(bollinger(20, 2), flat);
  const trend = readings(supertrend(10, 3), flat);

  let offset = 0;
  return sessions.map((session, s) => {
    const first = offset;
    offset += session.bars.length;
    if (s < rowsFrom) return { date: session.date, rows: [] };
    const before = sessions[s - 1];
    if (before === undefined)
      return { date: session.date, rows: session.bars.map(() => null) };

    const previousClose = before.bars.at(-1)?.close ?? 0;
    const previousHigh = Math.max(...before.bars.map((b) => b.high));
    const previousLow = Math.min(...before.bars.map((b) => b.low));
    let dayHigh = -Infinity;
    let dayLow = Infinity;

    const rows = session.bars.map((bar, i): FeatureRow | null => {
      dayHigh = Math.max(dayHigh, bar.high);
      dayLow = Math.min(dayLow, bar.low);
      const t = first + i;
      const atr = atrs[t];
      const usual = meanOf(atrs, t - 74, t);
      const rsiNow = rsi14[t]?.["rsi14"];
      const fastNow = fast[t]?.["ema9"];
      const slowNow = slow[t]?.["ema21"];
      const histogram = macdLine[t]?.["macd12_26_9hist"];
      const middle = bands[t]?.["bb20x2"];
      const upper = bands[t]?.["bb20x2upper"];
      const direction = trend[t]?.["supertrend10x3dir"];
      const threeAgo = flat[t - 3]?.close;
      const sixAgo = flat[t - 6]?.close;
      if (
        atr === null ||
        atr === undefined ||
        !(atr > 0) ||
        usual === null ||
        rsiNow === undefined ||
        fastNow === undefined ||
        slowNow === undefined ||
        histogram === undefined ||
        middle === undefined ||
        upper === undefined ||
        direction === undefined ||
        threeAgo === undefined ||
        sixAgo === undefined
      )
        return null;

      const layers = candleLayers([
        ...before.bars,
        ...session.bars.slice(0, i + 1),
      ]);
      const range = bar.high - bar.low;
      const dayRange = dayHigh - dayLow;
      // −1 at the open, 1 at the close of a 375-minute day.
      const minute = (istMinuteOfDay(bar.ts) - 555 - 187.5) / 187.5;
      const value: Record<FeatureName, number> = {
        minute,
        minuteSquared: minute * minute,
        atrRatio: Math.log(atr / usual),
        rangeAtr: range / atr,
        candlePattern: layers.pattern?.direction ?? 0,
        bodyAtr: (bar.close - bar.open) / atr,
        closeInRange:
          range > 0 ? (2 * bar.close - bar.high - bar.low) / range : 0,
        insideBar: layers.pattern?.kind === "INSIDE_BAR" ? 1 : 0,
        structure: layers.trend === "UP" ? 1 : layers.trend === "DOWN" ? -1 : 0,
        chartPattern: layers.chartPattern?.direction ?? 0,
        placeInDay:
          dayRange > 0 ? (2 * bar.close - dayHigh - dayLow) / dayRange : 0,
        fromPreviousClose: (bar.close - previousClose) / atr,
        beyondPreviousDay:
          bar.close > previousHigh ? 1 : bar.close < previousLow ? -1 : 0,
        rsi: (rsiNow - 50) / 50,
        emaGap: (fastNow - slowNow) / atr,
        macdHistogram: histogram / atr,
        bollingerPlace:
          upper > middle ? (bar.close - middle) / (upper - middle) : 0,
        supertrend: direction,
        move3: (bar.close - threeAgo) / atr,
        move6: (bar.close - sixAgo) / atr,
      };
      return {
        bar: i,
        close: bar.close,
        atr,
        values: FEATURES.map((f) => value[f.name]),
      };
    });
    return { date: session.date, rows };
  });
}

/** The mean over `from..to`; null when any of it is not known yet. */
function meanOf(
  values: readonly (number | null)[],
  from: number,
  to: number,
): number | null {
  if (from < 0) return null;
  let sum = 0;
  for (let i = from; i <= to; i += 1) {
    const v = values[i];
    if (v === null || v === undefined) return null;
    sum += v;
  }
  return sum / (to - from + 1);
}
