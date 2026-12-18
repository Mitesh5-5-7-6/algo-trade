import { createHash } from "node:crypto";
import { averageTrueRange, canonicalJson } from "@neelkanth/core";
import { completeMonths, planFolds } from "../backtest/walk-forward.js";
import type { PoolExclusion, SessionPool } from "../odds/pool.js";
import {
  FEATURES,
  FEATURES_VERSION,
  sessionFeatures,
  type FeatureGroup,
  type SessionFeatures,
} from "./features.js";
import {
  CLIP,
  fitModel,
  MODEL_VERSION,
  predict,
  PRIOR_SD,
  type FittedModel,
  type Probabilities,
  type TrainingRow,
} from "./model.js";
import {
  HORIZONS,
  moveAfter,
  SIDEWAYS_ATR,
  tradedBars,
  type GradedMove,
  type Horizon,
} from "./outcome.js";
import {
  judge,
  PASS_RULE,
  score,
  type Graded,
  type Score,
  type Verdict,
} from "./score.js";

/** Bumped whenever the walk, its folds or its judgement change. */
export const PREDICTION_WALK_VERSION = "1";

/**
 * What each model reads. ALL is the one that is judged and shown; the others
 * say where any skill comes from (D9). Every one has the context, so a group
 * is credited only with what it adds to the clock and the volatility.
 */
export const ARMS = {
  ALL: ["CONTEXT", "CANDLE", "CHART", "INDICATORS"],
  CONTEXT: ["CONTEXT"],
  CANDLE: ["CONTEXT", "CANDLE"],
  CHART: ["CONTEXT", "CHART"],
  INDICATORS: ["CONTEXT", "INDICATORS"],
} as const satisfies Record<string, readonly FeatureGroup[]>;
export type Arm = keyof typeof ARMS;
export const COMPONENT_ARMS = [
  "CONTEXT",
  "CANDLE",
  "CHART",
  "INDICATORS",
] as const satisfies readonly Arm[];

/** The columns of a feature row an arm reads. */
export const columnsOf = (arm: Arm): number[] => {
  const groups: readonly FeatureGroup[] = ARMS[arm];
  return FEATURES.flatMap((f, i) => (groups.includes(f.group) ? [i] : []));
};

export interface WalkFold {
  train: { fromDate: string; toDate: string };
  test: { fromDate: string; toDate: string };
}

/** One model's predictions for one month, made before any was graded. */
export interface SealedSeries {
  arm: Arm;
  horizon: Horizon;
  fold: number;
  trainedOn: number;
  /** The training shares: what its predictions must beat. */
  base: Probabilities;
  /** How far each outcome went in training, on average, in ATR × √horizon. */
  meanMove: Probabilities;
  /** `[date, bar, P(UP), P(DOWN)]`; SIDEWAYS is the rest. */
  rows: [string, number, number, number][];
}

export interface SealedWalk {
  manifest: {
    symbol: string;
    versions: { walk: string; features: string; model: string };
    config: {
      horizons: readonly Horizon[];
      sidewaysAtr: number;
      priorSd: number;
      clip: number;
      passRule: typeof PASS_RULE;
    };
    sessions: { count: number; from: string; to: string };
    excluded: PoolExclusion[];
    /** sha256 of the bars it was made from and must be graded on. */
    candles: string;
    folds: WalkFold[];
  };
  series: SealedSeries[];
  /** sha256 of the manifest and every prediction. */
  fingerprint: string;
}

export interface JudgedScore {
  arm: Arm;
  horizon: Horizon;
  score: Score;
  probabilities: Verdict;
  direction: Verdict;
}

/** What the rule (D7) says of one horizon. */
export interface Standing {
  horizon: Horizon;
  probabilities: Verdict;
  direction: Verdict;
}

export interface WalkReport {
  manifest: SealedWalk["manifest"];
  /** Of the sealed predictions this grades. */
  sealed: string;
  /** The model that is shown: one a horizon. */
  judged: JudgedScore[];
  /** The parts, corrected as a family of their own. */
  components: JudgedScore[];
  /** Predictions left ungraded: their outcome rests on frozen bars. */
  ungraded: number;
}

const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

/** The bars, as one hash: predictions are graded on the bars they came from. */
export const hashOfCandles = (pool: SessionPool): string => {
  const hash = createHash("sha256");
  for (const session of pool.sessions)
    for (const b of session.bars)
      hash.update(
        `${String(b.ts)},${String(b.open)},${String(b.high)},${String(b.low)},${String(b.close)};`,
      );
  return hash.digest("hex");
};

/**
 * The months the walk predicts (D4): Phase 13's test months, each trained on
 * every whole month before it rather than on the last three alone.
 *
 * `through` is a day being predicted: its month comes last, whole or not, so
 * a day is predicted by its month's models whenever it is asked about.
 */
export function walkFolds(pool: SessionPool, through?: string): WalkFold[] {
  const first = pool.sessions[0]?.date;
  const last = through ?? pool.sessions.at(-1)?.date;
  if (first === undefined || last === undefined) return [];
  const whole = completeMonths(first, last);
  const month = last.slice(0, 7);
  const folds = planFolds(
    through === undefined ? whole : [...whole.filter((m) => m < month), month],
  );
  const from = folds[0]?.train.fromDate;
  if (from === undefined) return [];
  return folds.map(({ train, test }) => ({
    train: { fromDate: from, toDate: train.toDate },
    test,
  }));
}

/** What a model learns from: the sessions between two dates, inclusive. */
export function trainingRows(
  pool: SessionPool,
  features: readonly SessionFeatures[],
  horizon: Horizon,
  fromDate: string,
  toDate: string,
): TrainingRow[] {
  const out: TrainingRow[] = [];
  for (const [s, session] of pool.sessions.entries()) {
    if (session.date < fromDate || session.date > toDate) continue;
    const traded = tradedBars(session, pool.barsPerSession);
    for (const row of features[s]?.rows ?? []) {
      if (row === null) continue;
      const move = moveAfter(session.bars, row.bar, horizon, row.atr, traded);
      if (move === null) continue;
      out.push({
        values: row.values,
        outcome: move.outcome,
        scaledMove: move.points / (row.atr * Math.sqrt(horizon)),
      });
    }
  }
  return out;
}

/** The model an arm would use from `toDate` on. */
export const trainModel = (
  pool: SessionPool,
  features: readonly SessionFeatures[],
  arm: Arm,
  horizon: Horizon,
  fromDate: string,
  toDate: string,
): FittedModel =>
  fitModel(
    trainingRows(pool, features, horizon, fromDate, toDate),
    columnsOf(arm),
    horizon,
  );

/**
 * Pass one (D5): every prediction of every fold, sealed. What happened after
 * each is not in what this returns, nor was it read to make it: a month's
 * models are trained on the months before it, and its features come from the
 * bars up to each candle.
 */
export function predictWalk(
  pool: SessionPool,
  options: {
    symbol: string;
    arms?: readonly Arm[];
    /** Also predicts the month of this day, though it is still running. */
    through?: string;
    /** `sessionFeatures(pool.sessions)`, when the caller has it already. */
    features?: readonly SessionFeatures[];
  },
): SealedWalk {
  const folds = walkFolds(pool, options.through);
  if (folds.length === 0)
    throw new Error(
      `${String(pool.sessions.length)} full sessions hold no three whole months of training and a month to predict`,
    );
  const features = options.features ?? sessionFeatures(pool.sessions);
  const series: SealedSeries[] = [];
  for (const arm of options.arms ?? (["ALL", ...COMPONENT_ARMS] as const))
    for (const horizon of HORIZONS)
      for (const [f, { train, test }] of folds.entries()) {
        const model = trainModel(
          pool,
          features,
          arm,
          horizon,
          train.fromDate,
          train.toDate,
        );
        const rows: SealedSeries["rows"] = [];
        for (const { date, rows: candles } of features) {
          if (date < test.fromDate || date > test.toDate) continue;
          for (const candle of candles) {
            if (candle === null || candle.bar + horizon >= pool.barsPerSession)
              continue;
            const p = predict(model, candle.values);
            rows.push([date, candle.bar, p.up, p.down]);
          }
        }
        series.push({
          arm,
          horizon,
          fold: f + 1,
          trainedOn: model.rows,
          base: model.base,
          meanMove: model.meanMove,
          rows,
        });
      }

  const manifest: SealedWalk["manifest"] = {
    symbol: options.symbol,
    versions: {
      walk: PREDICTION_WALK_VERSION,
      features: FEATURES_VERSION,
      model: MODEL_VERSION,
    },
    config: {
      horizons: HORIZONS,
      sidewaysAtr: SIDEWAYS_ATR,
      priorSd: PRIOR_SD,
      clip: CLIP,
      passRule: PASS_RULE,
    },
    sessions: {
      count: pool.sessions.length,
      from: pool.sessions[0]?.date ?? "",
      to: pool.sessions.at(-1)?.date ?? "",
    },
    excluded: pool.excluded,
    candles: hashOfCandles(pool),
    folds,
  };
  return {
    manifest,
    series,
    fingerprint: sha256(canonicalJson({ manifest, series })),
  };
}

/** What followed the candle `bar` of a session, and the ATR it was made with. */
export type Outcomes = (
  date: string,
  bar: number,
  horizon: Horizon,
) => { atr: number; move: GradedMove | null } | null;

/**
 * Opens sealed predictions for grading. Predictions altered since they were
 * sealed are refused, and so are candles other than those they were made from.
 */
export function outcomesFor(walk: SealedWalk, pool: SessionPool): Outcomes {
  const { manifest, series } = walk;
  if (sha256(canonicalJson({ manifest, series })) !== walk.fingerprint)
    throw new Error(
      "the predictions are not the ones that were sealed: their fingerprint does not match",
    );
  if (hashOfCandles(pool) !== manifest.candles)
    throw new Error(
      "the candles are not the ones the predictions were made from",
    );

  // The ATR each prediction was made with: the same bars, the same numbers.
  const atrs = averageTrueRange(pool.sessions.flatMap((s) => s.bars));
  const at = new Map(pool.sessions.map((session, s) => [session.date, s]));
  const traded = pool.sessions.map((s) => tradedBars(s, pool.barsPerSession));
  return (date, bar, horizon) => {
    const s = at.get(date) ?? -1;
    const session = pool.sessions[s];
    const atr = atrs[s * pool.barsPerSession + bar];
    return session === undefined || atr === undefined || atr === null
      ? null
      : {
          atr,
          move: moveAfter(session.bars, bar, horizon, atr, traded[s] ?? 0),
        };
  };
}

/** Each arm's predictions at each horizon beside what happened. */
function grade(
  series: readonly SealedSeries[],
  outcomes: Outcomes,
): {
  groups: { arm: Arm; horizon: Horizon; rows: Graded[] }[];
  ungraded: number;
} {
  let ungraded = 0;
  const graded = new Map<
    string,
    { arm: Arm; horizon: Horizon; rows: Graded[] }
  >();
  for (const { arm, horizon, base, rows } of series) {
    const key = `${arm}:${String(horizon)}`;
    const group = graded.get(key) ?? { arm, horizon, rows: [] };
    graded.set(key, group);
    for (const [date, bar, up, down] of rows) {
      const move = outcomes(date, bar, horizon)?.move ?? null;
      if (move === null) {
        if (arm === "ALL") ungraded += 1;
        continue;
      }
      group.rows.push({
        date,
        p: { up, down, sideways: 1 - up - down },
        base,
        outcome: move.outcome,
        points: move.points,
      });
    }
  }

  return { groups: [...graded.values()], ungraded };
}

/** The rule (D7) over both questions of every group, as one family. */
function judged(
  groups: readonly { arm: Arm; horizon: Horizon; rows: Graded[] }[],
): JudgedScore[] {
  const scores = groups.map((g) => ({
    arm: g.arm,
    horizon: g.horizon,
    score: score(g.rows),
  }));
  const verdicts = judge(
    scores.flatMap((s) => [s.score.probabilities, s.score.direction]),
  );
  const none: Verdict = { pass: false, adjustedP: 1, failures: ["unjudged"] };
  return scores.map((s, i) => ({
    ...s,
    probabilities: verdicts[2 * i] ?? none,
    direction: verdicts[2 * i + 1] ?? none,
  }));
}

/**
 * Pass two (D5): what happened, read for the first time, against sealed
 * predictions.
 */
export function gradeWalk(walk: SealedWalk, pool: SessionPool): WalkReport {
  const { groups, ungraded } = grade(walk.series, outcomesFor(walk, pool));
  const components: readonly Arm[] = COMPONENT_ARMS;
  return {
    manifest: walk.manifest,
    sealed: walk.fingerprint,
    judged: judged(groups.filter((g) => g.arm === "ALL")),
    components: judged(groups.filter((g) => components.includes(g.arm))),
    ungraded,
  };
}

/**
 * What was known of the engine when a fold's month began (17.20 D2): the rule
 * over the months before it alone. With none before it, nothing is proven.
 */
export function standingBefore(
  walk: SealedWalk,
  outcomes: Outcomes,
  fold: number,
): Standing[] {
  const earlier = grade(
    walk.series.filter((s) => s.arm === "ALL" && s.fold < fold),
    outcomes,
  ).groups;
  const verdicts = judged(
    HORIZONS.map(
      (horizon) =>
        earlier.find((g) => g.horizon === horizon) ?? {
          arm: "ALL" as const,
          horizon,
          rows: [],
        },
    ),
  );
  return verdicts.map(({ horizon, probabilities, direction }) => ({
    horizon,
    probabilities,
    direction,
  }));
}
