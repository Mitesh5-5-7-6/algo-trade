import {
  rightShare,
  type LivePredictions,
  type PredictedCandle,
  type PredictionDay,
  type PredictionHorizon,
  type PredictionReport,
  type PredictionResult,
  type PredictionTally,
  type PredictionTotal,
} from "@neelkanth/core";
import { formatPct, formatTimeIST } from "./format";

export type {
  LivePredictions,
  PredictedCandle,
  PredictionDay,
  PredictionHorizon,
  PredictionReport,
  PredictionTotal,
};

/**
 * Predicted candles on the Charts page (PLAN.md 17.20): the colours and the
 * words. Grey means the direction was not proven on the months before.
 */

const GREY = "#9aa1c0";
const GREEN = "#3ecf8e";
const RED = "#f16f7b";

/** A prediction's colour: green or red only where the direction was proven. */
export const predictionColor = (
  proven: boolean,
  side: PredictedCandle["side"],
): string => (!proven ? GREY : side === "UP" ? GREEN : RED);

export const horizonLabel = (horizon: PredictionHorizon): string =>
  horizon === 1
    ? "Next candle"
    : `${String(horizon)} candles ahead (${String(horizon * 5)} min)`;

/** What stands beside a predicted candle's arrow. */
export const RESULT_MARK: Record<PredictionResult, string> = {
  RIGHT: "✓",
  WRONG: "✗",
  FLAT: "–",
  NOT_GRADED: "",
  WAITING: "…",
};

const RESULT_WORDS: Record<PredictionResult, string> = {
  RIGHT: "right",
  WRONG: "wrong",
  FLAT: "barely moved, so neither right nor wrong",
  NOT_GRADED: "not graded: the day's last candles did not trade",
  WAITING: "waiting: that candle has not closed yet",
};

const signed = (points: number): string =>
  `${points < 0 ? "−" : "+"}${Math.abs(points).toFixed(1)}`;

/** One prediction in words, for the candle pointed at. */
export function candleWords(candle: PredictedCandle): string {
  // A candle is stamped at its open; the prediction was made at its close.
  const made = formatTimeIST(candle.madeTs + 300_000, false);
  const chance =
    candle.chance === null
      ? "unproven"
      : `proven: ${formatPct(candle.chance)} chance, the rest being the other side or barely moving`;
  const went =
    candle.points === null ? "" : ` The index went ${signed(candle.points)}:`;
  return `${formatTimeIST(candle.ts, false)} candle. Predicted ${candle.side} at ${made}, from ${candle.from.toFixed(2)} (${chance}).${went} ${RESULT_WORDS[candle.result]}.`;
}

/**
 * "35 right, 24 wrong, 14 barely moved": every prediction counted once. A day
 * still running also has predictions about candles to come, counted apart.
 */
export function tallyWords(tally: PredictionTally, waiting = 0): string {
  const parts = [
    `${String(tally.right)} right`,
    `${String(tally.wrong)} wrong`,
    `${String(tally.flat)} barely moved`,
  ];
  if (tally.notGraded > 0) parts.push(`${String(tally.notGraded)} not graded`);
  const done = `${String(tally.predicted)} candles predicted: ${parts.join(", ")}`;
  return waiting > 0 ? `${done}; ${String(waiting)} still waiting` : done;
}

export function rightWords(tally: PredictionTally): string {
  const share = rightShare(tally);
  return share === null ? "—" : formatPct(share);
}

/**
 * What guessing gets on one day, in words. For the next candle, the range
 * nineteen days in twenty fall in; further ahead the predictions overlap, so
 * a day swings wider by an amount not worked out here.
 */
export function guessWords(
  horizon: PredictionHorizon,
  { right, wrong }: PredictionTally,
): string {
  const tries = right + wrong;
  if (horizon !== 1 || tries === 0)
    return "guessing gets about 50%, and on one day can land far from it";
  const swing = Math.min(0.5, 0.98 / Math.sqrt(tries));
  return `on one day guessing lands anywhere from ${formatPct(0.5 - swing)} to ${formatPct(0.5 + swing)}`;
}

/** How often guessing would do as well; null where it cannot be said. */
export function coinWords(coin: number | null): string {
  if (coin === null) return "—";
  if (coin >= 0.5) return "more often than not";
  if (coin < 0.001) return "less than 1 time in 1,000";
  return `1 time in ${Math.round(1 / coin).toLocaleString("en-IN")}`;
}

/** The day asked for if it is kept, the newest kept day otherwise. */
export const dayToShow = (
  report: PredictionReport | undefined,
  asked: string | null,
): string | null =>
  report?.days.find((d) => d.date === asked)?.date ??
  report?.days[0]?.date ??
  null;

/** The day picker's value for today as it runs (PLAN.md 17.22). */
export const LIVE = "live";

/** Where today stands, in a line. */
export function liveWords(live: LivePredictions): string {
  if (live.status === "PREPARING")
    return `Fitting today's models on the stored sessions since ${formatTimeIST(live.since, false)}: about a minute.`;
  return live.asOf === null
    ? "No candle has closed yet today."
    : `Today as of the ${formatTimeIST(live.asOf, false)} close. Models learned to ${live.day.learnedTo}.`;
}

/**
 * How often today is asked again: soon while the models are fitted, at a
 * candle's pace once they are, and rarely when it was refused.
 */
export const liveRefresh = (
  live: LivePredictions | undefined,
  failed: boolean,
): number =>
  failed ? 120_000 : live?.status === "PREPARING" ? 10_000 : 30_000;

/**
 * The chart's slots: each candle, then an empty one for each later candle a
 * prediction is about, so a prediction about one not closed has a place.
 */
export function chartSlots(
  bars: readonly { ts: number }[],
  candles: readonly { ts: number }[],
): Array<{ ts: number; bar: boolean }> {
  const last = bars.at(-1)?.ts ?? -Infinity;
  const ahead = [...new Set(candles.map((c) => c.ts))]
    .filter((ts) => ts > last)
    .sort((a, b) => a - b);
  return [
    ...bars.map((b) => ({ ts: b.ts, bar: true })),
    ...ahead.map((ts) => ({ ts, bar: false })),
  ];
}

/**
 * The predictions about a candle not closed yet, in time order, each with the
 * price its arrow hangs at. The chart pins an arrow to a real candle, so one
 * in an empty slot hangs on its box instead: under it when the side is up,
 * over it when down, as the other arrows stand under or over their candle.
 */
export function hangingArrows(
  bars: readonly { ts: number }[],
  candles: readonly PredictedCandle[],
): Array<{ candle: PredictedCandle; price: number }> {
  const closed = new Set(bars.map((b) => b.ts));
  return candles
    .filter((c) => !closed.has(c.ts))
    .sort((a, b) => a.ts - b.ts)
    .map((c) => ({
      candle: c,
      price: c.side === "UP" ? Math.min(c.from, c.to) : Math.max(c.from, c.to),
    }));
}
