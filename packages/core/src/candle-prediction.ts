/**
 * Predicted candles as the Charts page reads them (PLAN.md 17.20): what the
 * candle-only engine (17.19) said at each 5-minute close of a finished day,
 * and what happened. Research shown to the operator; never a signal.
 */

/** How many candles ahead a prediction looks. */
export type PredictionHorizon = 1 | 3 | 5;

/**
 * RIGHT and WRONG: the index left the band, on the predicted side or the
 * other. FLAT: it barely moved. NOT_GRADED: the session ended frozen there.
 * WAITING: the candle it is about has not closed yet (17.22); only a day
 * still running has one.
 */
export type PredictionResult =
  "RIGHT" | "WRONG" | "FLAT" | "NOT_GRADED" | "WAITING";

export interface PredictedCandle {
  /** The candle at whose close it was made, by the time it opened. */
  madeTs: number;
  /** The candle it is about. */
  ts: number;
  side: "UP" | "DOWN";
  /**
   * Drawn from the close it was made at to where the index usually goes when
   * it goes that way. A side was predicted, not a high, a low or this price.
   */
  from: number;
  to: number;
  /** The chance of that side; null while the direction is unproven. */
  chance: number | null;
  result: PredictionResult;
  /** What the index did, close to close, in points. */
  points: number | null;
}

export interface PredictionTally {
  /** Every prediction: the four below together. */
  predicted: number;
  right: number;
  wrong: number;
  flat: number;
  notGraded: number;
}

/** One day at one horizon, and whether its direction was proven by then. */
export interface PredictionStanding {
  horizon: PredictionHorizon;
  /** The 17.19 rule passed on the months before this day's. */
  proven: boolean;
  /** Why not; null when proven. */
  why: string | null;
  tally: PredictionTally;
}

export interface PredictionDay {
  symbol: string;
  date: string;
  /** The last day its models learned from. */
  learnedTo: string;
  bars: Array<{
    ts: number;
    open: number;
    high: number;
    low: number;
    close: number;
  }>;
  horizons: Array<PredictionStanding & { candles: PredictedCandle[] }>;
}

/**
 * Today as it runs (PLAN.md 17.22): its models are fitted once a day, apart,
 * and until then it is PREPARING. A READY day counts only what can be graded:
 * a WAITING prediction is in its candles and in none of its tallies.
 */
export type LivePredictions =
  | {
      status: "PREPARING";
      symbol: string;
      date: string;
      /** When the day's models began to be fitted. */
      since: number;
    }
  | {
      status: "READY";
      /** When the last candle read closed; null before the first has. */
      asOf: number | null;
      day: PredictionDay;
    };

export interface PredictionTotal extends PredictionStanding {
  /**
   * How often a coin would be right at least this often, from 0 to 1. Null
   * past one candle ahead: those predictions overlap, so they are not
   * separate tries.
   */
  coin: number | null;
}

export interface PredictionReport {
  symbol: string;
  /** Newest first. */
  days: Array<{ date: string; horizons: PredictionStanding[] }>;
  /** Over every day above; `proven` and `why` are the newest day's. */
  totals: PredictionTotal[];
}

export const EMPTY_TALLY: PredictionTally = {
  predicted: 0,
  right: 0,
  wrong: 0,
  flat: 0,
  notGraded: 0,
};

export function tallyOf(
  results: ReadonlyArray<{ result: PredictionResult }>,
): PredictionTally {
  const count = (kind: PredictionResult): number =>
    results.filter((r) => r.result === kind).length;
  return {
    predicted: results.length,
    right: count("RIGHT"),
    wrong: count("WRONG"),
    flat: count("FLAT"),
    notGraded: count("NOT_GRADED"),
  };
}

export const addTallies = (
  a: PredictionTally,
  b: PredictionTally,
): PredictionTally => ({
  predicted: a.predicted + b.predicted,
  right: a.right + b.right,
  wrong: a.wrong + b.wrong,
  flat: a.flat + b.flat,
  notGraded: a.notGraded + b.notGraded,
});

/** Right as a share of right and wrong; null when neither happened. */
export const rightShare = (t: PredictionTally): number | null =>
  t.right + t.wrong === 0 ? null : t.right / (t.right + t.wrong);
