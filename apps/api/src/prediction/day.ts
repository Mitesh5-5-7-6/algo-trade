import { createHash } from "node:crypto";
import {
  canonicalJson,
  IST_OFFSET_MS,
  istDayStart,
  type Candle,
} from "@neelkanth/core";
import type { SessionPool } from "../odds/pool.js";
import { FEATURES, sessionFeatures, type FeatureGroup } from "./features.js";
import {
  expectedMove,
  predict,
  standardise,
  type FittedModel,
  type Probabilities,
} from "./model.js";
import {
  HORIZONS,
  moveAfter,
  tradedBars,
  type GradedMove,
  type Horizon,
} from "./outcome.js";
import type { Verdict } from "./score.js";
import {
  hashOfCandles,
  trainModel,
  walkFolds,
  type WalkReport,
} from "./walk.js";

/** One feature's push on the odds of UP against DOWN. */
export interface EvidenceItem {
  group: FeatureGroup;
  words: string;
  /** In log-odds: 0.1 turns an even chance into 52.5%. */
  push: number;
}

/**
 * What the operator may be told (D8). A null is withheld, never zero, and
 * `withheld` says why.
 */
export interface Shown {
  up: number | null;
  down: number | null;
  sideways: number | null;
  /** UP and DOWN together: known without knowing which. */
  moves: number | null;
  /** In points; only with a direction. */
  expectedPoints: number | null;
  withheld: string | null;
}

export interface HorizonPrediction {
  horizon: Horizon;
  /** When it can be graded: the close of the last candle it covers. */
  until: string;
  shown: Shown;
  /**
   * The model's own numbers, kept so a withheld prediction can still be
   * graded. Not for display: `shown` is.
   */
  model: Probabilities;
  /** Strongest first. With an UP lean, `up` is for it and `down` against. */
  evidence: { up: EvidenceItem[]; down: EvidenceItem[] };
}

export interface CandlePrediction {
  bar: number;
  /** When the candle opened, and when it closed and this was made. */
  candle: string;
  at: string;
  close: number;
  atr: number;
  horizons: HorizonPrediction[];
}

export interface DataQuality {
  /** GAP: the candles after a missing one are left out. */
  candles: "COMPLETE" | "RUNNING" | "GAP";
  used: number;
  stored: number;
  /** The session "yesterday" means. */
  previousSession: string;
  /** Sessions after it that were left out, so it is not the day before. */
  skipped: string[];
  orderFlow: "NO_DATA";
  volume: "NO_DATA";
}

export interface DayPredictions {
  manifest: {
    symbol: string;
    date: string;
    versions: WalkReport["manifest"]["versions"];
    config: WalkReport["manifest"]["config"];
    trainedOn: { from: string; to: string };
    /** The walk over the sessions before the day, which decides what shows. */
    judgedBy: string;
    verdicts: {
      horizon: Horizon;
      probabilities: Verdict;
      direction: Verdict;
    }[];
    quality: DataQuality;
  };
  rows: CandlePrediction[];
  fingerprint: string;
}

const clock = (ts: number): string =>
  new Date(ts + IST_OFFSET_MS).toISOString().slice(11, 16);

/** D8's table. */
export function shownFor(
  p: Probabilities,
  expectedPoints: number,
  probabilities: Verdict,
  direction: Verdict,
): Shown {
  if (!probabilities.pass)
    return {
      up: null,
      down: null,
      sideways: null,
      moves: null,
      expectedPoints: null,
      withheld: `no percentage is known to be true: ${probabilities.failures.join("; ")}`,
    };
  const moves = p.up + p.down;
  if (!direction.pass)
    return {
      up: null,
      down: null,
      sideways: p.sideways,
      moves,
      expectedPoints: null,
      withheld: `no direction is known: ${direction.failures.join("; ")}`,
    };
  return {
    up: p.up,
    down: p.down,
    sideways: p.sideways,
    moves,
    expectedPoints,
    withheld: null,
  };
}

function evidenceOf(
  model: FittedModel,
  values: readonly number[],
): HorizonPrediction["evidence"] {
  const z = standardise(model, values);
  const items = model.columns.flatMap((column, j): EvidenceItem[] => {
    const feature = FEATURES[column];
    const push =
      ((model.up[j + 1] ?? 0) - (model.down[j + 1] ?? 0)) * (z[j + 1] ?? 0);
    return feature === undefined || push === 0
      ? []
      : [{ group: feature.group, words: feature.words, push }];
  });
  items.sort((a, b) => Math.abs(b.push) - Math.abs(a.push));
  return {
    up: items.filter((i) => i.push > 0),
    down: items.filter((i) => i.push < 0),
  };
}

/**
 * One day's candles, each predicted from the bars up to it by models trained
 * on the sessions before the day. What may be shown was decided by the walk
 * over those same sessions: a day never helps to judge itself.
 */
export function predictDay(request: {
  date: string;
  /** Sessions before `date` only. */
  pool: SessionPool;
  /** The walk over `pool`, graded. */
  report: WalkReport;
  /** The day's closed bars. */
  day: readonly Candle[];
}): DayPredictions {
  const { date, pool, report, day } = request;
  const last = pool.sessions.at(-1);
  const opening = last?.bars[0];
  const second = last?.bars[1];
  const from = walkFolds(pool)[0]?.train.fromDate;
  if (
    last === undefined ||
    opening === undefined ||
    second === undefined ||
    from === undefined
  )
    throw new Error(`the sessions before ${date} are too few to train on`);
  if (last.date >= date)
    throw new Error(
      `the pool holds ${last.date}, not only days before ${date}`,
    );
  if (report.manifest.candles !== hashOfCandles(pool))
    throw new Error(
      `the walk judged other candles (to ${report.manifest.sessions.to}) than those before ${date}`,
    );

  const bell = istDayStart(date) + (opening.ts - istDayStart(last.date));
  const step = second.ts - opening.ts;
  const stored = [...day].sort((a, b) => a.ts - b.ts);
  const gap = stored.findIndex((bar, i) => bar.ts !== bell + i * step);
  const bars = gap === -1 ? stored : stored.slice(0, gap);
  // The day's candles come last, so the sessions before are as they were.
  const features = sessionFeatures([...pool.sessions, { date, bars }]);
  const before = features.slice(0, -1);
  const rows = features.at(-1)?.rows ?? [];

  const models = HORIZONS.map((horizon) => {
    const verdict = report.judged.find((j) => j.horizon === horizon);
    if (verdict === undefined)
      throw new Error(
        `the walk did not judge ${String(horizon)} candles ahead`,
      );
    return {
      horizon,
      probabilities: verdict.probabilities,
      direction: verdict.direction,
      model: trainModel(pool, before, "ALL", horizon, from, last.date),
    };
  });

  const predictions = rows.flatMap((row): CandlePrediction[] => {
    const bar = row === null ? undefined : bars[row.bar];
    if (row === null || bar === undefined) return [];
    return [
      {
        bar: row.bar,
        candle: clock(bar.ts),
        at: clock(bar.ts + step),
        close: row.close,
        atr: row.atr,
        horizons: models
          .filter((m) => row.bar + m.horizon < pool.barsPerSession)
          .map(({ horizon, model, probabilities, direction }) => {
            const p = predict(model, row.values);
            return {
              horizon,
              until: clock(bar.ts + (horizon + 1) * step),
              shown: shownFor(
                p,
                expectedMove(model, p) * row.atr * Math.sqrt(horizon),
                probabilities,
                direction,
              ),
              model: p,
              evidence: evidenceOf(model, row.values),
            };
          }),
      },
    ];
  });

  const body = {
    manifest: {
      symbol: report.manifest.symbol,
      date,
      versions: report.manifest.versions,
      config: report.manifest.config,
      trainedOn: { from, to: last.date },
      judgedBy: report.sealed,
      verdicts: models.map(({ horizon, probabilities, direction }) => ({
        horizon,
        probabilities,
        direction,
      })),
      quality: {
        candles:
          gap !== -1
            ? ("GAP" as const)
            : bars.length === pool.barsPerSession
              ? ("COMPLETE" as const)
              : ("RUNNING" as const),
        used: bars.length,
        stored: stored.length,
        previousSession: last.date,
        skipped: pool.excluded
          .map((e) => e.date)
          .filter((d) => d > last.date && d < date),
        orderFlow: "NO_DATA" as const,
        volume: "NO_DATA" as const,
      },
    },
    rows: predictions,
  };
  return {
    ...body,
    fingerprint: createHash("sha256").update(canonicalJson(body)).digest("hex"),
  };
}

/**
 * What followed each prediction, read only once they are all made; null where
 * the day has not got there, or the outcome rests on frozen bars.
 */
export function gradeDay(
  predictions: DayPredictions,
  day: readonly Candle[],
  barsPerSession: number,
): (GradedMove | null)[][] {
  const bars = [...day]
    .sort((a, b) => a.ts - b.ts)
    .slice(0, predictions.manifest.quality.used);
  const traded = tradedBars(
    { date: predictions.manifest.date, bars },
    barsPerSession,
  );
  return predictions.rows.map((row) =>
    row.horizons.map((h) =>
      moveAfter(bars, row.bar, h.horizon, row.atr, traded),
    ),
  );
}
