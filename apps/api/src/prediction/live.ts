import {
  istDayStart,
  tallyOf,
  type Candle,
  type LivePredictions,
  type PredictedCandle,
  type PredictionDay,
} from "@neelkanth/core";
import { closedBars } from "../odds/blind-walk.js";
import type { SessionPool } from "../odds/pool.js";
import { shownFor } from "./day.js";
import { sessionFeatures } from "./features.js";
import { predict, type FittedModel } from "./model.js";
import { moveAfter, tradedBars, type Horizon } from "./outcome.js";
import {
  hashOfCandles,
  outcomesFor,
  predictWalk,
  standingBefore,
  trainModel,
} from "./walk.js";

/**
 * Today's predictions as the day runs (PLAN.md 17.22): the ones
 * `predict.mts record` keeps for the same candles once the day is stored
 * (D1). Research only: nothing in the order path reads it.
 */

/**
 * One index's models for one day, fitted once and apart (D3). Plain data, so
 * a worker thread can send it back.
 */
export interface LiveModels {
  symbol: string;
  date: string;
  /** The stored sessions they were fitted on, as `hashOfCandles`. */
  candles: string;
  /** The last day the models learned from. */
  learnedTo: string;
  horizons: Array<{
    horizon: Horizon;
    /** The 17.19 rule passed on the months before this one (17.20 D2). */
    proven: boolean;
    why: string | null;
    model: FittedModel;
  }>;
}

const DAY_MS = 86_400_000;
const paisa = (price: number): number => Math.round(price * 100) / 100;

/**
 * The day's models and what the months before say of them: the walk through
 * the day, as `record` makes it. Half a minute on a year of candles, so it is
 * run once a day, in a worker (D3). `pool` holds the sessions before `date`.
 */
export function prepareLive(
  pool: SessionPool,
  symbol: string,
  date: string,
): LiveModels {
  const last = pool.sessions.at(-1);
  if (last === undefined)
    throw new Error(`no full session of ${symbol} is stored before ${date}`);
  if (last.date >= date)
    throw new Error(
      `the pool holds ${last.date}, not only days before ${date}`,
    );
  const features = sessionFeatures(pool.sessions);
  const walk = predictWalk(pool, {
    symbol,
    arms: ["ALL"],
    through: date,
    features,
  });
  const { folds } = walk.manifest;
  const train = folds.at(-1)?.train;
  if (
    train === undefined ||
    folds.at(-1)?.test.toDate.slice(0, 7) !== date.slice(0, 7)
  )
    throw new Error(`the walk does not reach the month of ${date}`);
  const standing = standingBefore(walk, outcomesFor(walk, pool), folds.length);
  return {
    symbol,
    date,
    candles: walk.manifest.candles,
    learnedTo: train.toDate,
    horizons: standing.map((s) => {
      // As `record` decides it: proven when nothing would be withheld.
      const { withheld } = shownFor(
        { up: 0.5, down: 0.5, sideways: 0 },
        0,
        s.probabilities,
        s.direction,
      );
      return {
        horizon: s.horizon,
        proven: withheld === null,
        why: withheld,
        model: trainModel(
          pool,
          features,
          "ALL",
          s.horizon,
          train.fromDate,
          train.toDate,
        ),
      };
    }),
  };
}

/**
 * The day so far: a prediction at each closed candle, each about a candle
 * 1, 3 or 5 ahead, graded where that candle has closed and WAITING where it
 * has not (D5). Today's patterns alone are read, so it takes a moment.
 * `stored` is what the trading side holds of today; which bars have closed
 * is decided here (D2).
 */
export function predictLive(
  models: LiveModels,
  pool: SessionPool,
  stored: readonly Candle[],
  now: number,
): Extract<LivePredictions, { status: "READY" }> {
  const { symbol, date } = models;
  if (hashOfCandles(pool) !== models.candles)
    throw new Error(
      "the stored sessions are not the ones the day's models were fitted on",
    );
  const last = pool.sessions.at(-1);
  const opening = last?.bars[0];
  const second = last?.bars[1];
  if (last === undefined || opening === undefined || second === undefined)
    throw new Error(`no full session of ${symbol} is stored before ${date}`);
  const dayStart = istDayStart(date);
  const bell = dayStart + (opening.ts - istDayStart(last.date));
  const step = second.ts - opening.ts;
  const { closed } = closedBars(
    stored.filter((b) => b.ts >= dayStart && b.ts < dayStart + DAY_MS),
    now,
  );
  // Only the run of candles from the bell: after a missing one, none.
  const gap = closed.findIndex((bar, i) => bar.ts !== bell + i * step);
  const bars = gap === -1 ? closed : closed.slice(0, gap);

  const rows =
    sessionFeatures([...pool.sessions, { date, bars }], {
      rowsFrom: pool.sessions.length,
    }).at(-1)?.rows ?? [];
  const traded = tradedBars({ date, bars }, pool.barsPerSession);

  const horizons: PredictionDay["horizons"] = models.horizons.map(
    ({ horizon, proven, why, model }) => {
      const candles = rows.flatMap((row): PredictedCandle[] => {
        const made = row === null ? undefined : bars[row.bar];
        if (
          row === null ||
          made === undefined ||
          row.bar + horizon >= pool.barsPerSession
        )
          return [];
        const p = predict(model, row.values);
        const side = p.up >= p.down ? "UP" : "DOWN";
        const usual =
          (side === "UP" ? model.meanMove.up : model.meanMove.down) *
          row.atr *
          Math.sqrt(horizon);
        const waiting = row.bar + horizon >= bars.length;
        const move = waiting
          ? null
          : moveAfter(bars, row.bar, horizon, row.atr, traded);
        return [
          {
            madeTs: made.ts,
            ts: made.ts + horizon * step,
            side,
            from: paisa(made.close),
            to: paisa(made.close + usual),
            chance: proven ? (side === "UP" ? p.up : p.down) : null,
            result: waiting
              ? "WAITING"
              : move === null
                ? "NOT_GRADED"
                : move.outcome === "SIDEWAYS"
                  ? "FLAT"
                  : move.outcome === side
                    ? "RIGHT"
                    : "WRONG",
            points: move === null ? null : paisa(move.points),
          },
        ];
      });
      return {
        horizon,
        proven,
        why,
        tally: tallyOf(candles.filter((c) => c.result !== "WAITING")),
        candles,
      };
    },
  );

  const newest = bars.at(-1);
  return {
    status: "READY",
    asOf: newest === undefined ? null : newest.ts + step,
    day: {
      symbol,
      date,
      learnedTo: models.learnedTo,
      bars: bars.map(({ ts, open, high, low, close }) => ({
        ts,
        open,
        high,
        low,
        close,
      })),
      horizons,
    },
  };
}
