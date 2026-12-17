import { createHash } from "node:crypto";
import type { Db } from "mongodb";
import {
  addTallies,
  canonicalJson,
  EMPTY_TALLY,
  istDayStart,
  tallyOf,
  type PredictedCandle,
  type PredictionDay,
  type PredictionHorizon,
  type PredictionReport,
  type PredictionStanding,
  type PredictionTotal,
} from "@neelkanth/core";
import {
  CandlesRepository,
  StrategyExperimentsRepository,
  type StrategyExperimentDoc,
} from "@neelkanth/db";
import type { SessionPool } from "../odds/pool.js";
import { binomialUpperTail } from "../validation/stats.js";
import { shownFor } from "./day.js";
import { FEATURES_VERSION } from "./features.js";
import { MODEL_VERSION } from "./model.js";
import {
  outcomesFor,
  PREDICTION_WALK_VERSION,
  standingBefore,
  type SealedWalk,
} from "./walk.js";

/** Bumped whenever the same walk would be recorded differently (17.20). */
export const PREDICTION_RECORD_VERSION = "1";

/** Days made by another version of the engine are never mixed with these. */
export const RECORD_VERSION = `w${PREDICTION_WALK_VERSION}.f${FEATURES_VERSION}.m${MODEL_VERSION}.r${PREDICTION_RECORD_VERSION}`;

/** A prediction as kept: the model's own numbers beside what is shown. */
export interface RecordedCandle extends PredictedCandle {
  up: number;
  down: number;
}

/** One finished day, as kept in `strategy_experiments` (D6). */
export interface RecordedDay {
  manifest: {
    symbol: string;
    date: string;
    version: string;
    /** The last day its models learned from. */
    learnedTo: string;
    /** The sealed walk it was read from, before any outcome was. */
    sealed: string;
  };
  result: {
    standings: PredictionStanding[];
    /** In the order of `standings`. */
    candles: RecordedCandle[][];
  };
  fingerprint: string;
}

const KIND = "CANDLE_PREDICTIONS";
const paisa = (price: number): number => Math.round(price * 100) / 100;

/**
 * Every day of a sealed walk as a record: the side predicted at each close,
 * the candle that draws it (D4), and what happened (D5). Whether a day was
 * proven is what was known when its month began (D2).
 */
export function recordDays(walk: SealedWalk, pool: SessionPool): RecordedDay[] {
  const outcomes = outcomesFor(walk, pool);
  const barsOf = new Map(pool.sessions.map((s) => [s.date, s.bars]));
  const days: RecordedDay[] = [];

  for (const [f, { train }] of walk.manifest.folds.entries()) {
    const fold = f + 1;
    const standing = standingBefore(walk, outcomes, fold);
    const byDate = new Map<string, RecordedCandle[][]>();

    for (const [h, { horizon, probabilities, direction }] of standing.entries())
      for (const series of walk.series) {
        if (
          series.arm !== "ALL" ||
          series.fold !== fold ||
          series.horizon !== horizon
        )
          continue;
        for (const [date, bar, up, down] of series.rows) {
          const made = barsOf.get(date)?.[bar];
          const about = barsOf.get(date)?.[bar + horizon];
          const outcome = outcomes(date, bar, horizon);
          if (made === undefined || about === undefined || outcome === null)
            continue;
          const side = up >= down ? "UP" : "DOWN";
          const usual =
            (side === "UP" ? series.meanMove.up : series.meanMove.down) *
            outcome.atr *
            Math.sqrt(horizon);
          const shown = shownFor(
            { up, down, sideways: 1 - up - down },
            0,
            probabilities,
            direction,
          );
          const { move } = outcome;
          const row: RecordedCandle = {
            madeTs: made.ts,
            ts: about.ts,
            side,
            from: paisa(made.close),
            to: paisa(made.close + usual),
            chance: side === "UP" ? shown.up : shown.down,
            result:
              move === null
                ? "NOT_GRADED"
                : move.outcome === "SIDEWAYS"
                  ? "FLAT"
                  : move.outcome === side
                    ? "RIGHT"
                    : "WRONG",
            points: move === null ? null : paisa(move.points),
            up,
            down,
          };
          const candles = byDate.get(date) ?? standing.map(() => []);
          byDate.set(date, candles);
          candles[h]?.push(row);
        }
      }

    for (const [date, candles] of byDate) {
      const body = {
        manifest: {
          symbol: walk.manifest.symbol,
          date,
          version: RECORD_VERSION,
          learnedTo: train.toDate,
          sealed: walk.fingerprint,
        },
        result: {
          standings: standing.map((s, h): PredictionStanding => {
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
              tally: tallyOf(candles[h] ?? []),
            };
          }),
          candles,
        },
      };
      days.push({
        ...body,
        // Of what was predicted and what happened, not of which walk said so:
        // a longer history read later must give the same day the same print.
        fingerprint: createHash("sha256")
          .update(
            canonicalJson({
              manifest: { ...body.manifest, sealed: undefined },
              result: body.result,
            }),
          )
          .digest("hex"),
      });
    }
  }
  return days.sort((a, b) => (a.manifest.date < b.manifest.date ? -1 : 1));
}

const idOf = (symbol: string, date: string): string =>
  `candle_predictions_${RECORD_VERSION}_${symbol}_${date}`;

export interface Kept {
  /** Days kept now for the first time. */
  added: string[];
  /** Days already kept, and the same. */
  same: string[];
  /** Days already kept that would now come out differently: left as they were. */
  different: string[];
}

/** Keeps each day once. A day already kept is never changed (D6). */
export async function keepDays(
  db: Db,
  days: readonly RecordedDay[],
  createdAt: number,
): Promise<Kept> {
  const repo = new StrategyExperimentsRepository(db);
  const kept: Kept = { added: [], same: [], different: [] };
  for (const { manifest, result, fingerprint } of days) {
    const experimentId = idOf(manifest.symbol, manifest.date);
    const added = await repo.save({
      experimentId,
      kind: KIND,
      createdAt,
      fingerprint,
      manifest: { ...manifest },
      result: { ...result },
    });
    const before = added ? null : await repo.findById(experimentId);
    (added
      ? kept.added
      : before?.fingerprint === fingerprint
        ? kept.same
        : kept.different
    ).push(manifest.date);
  }
  return kept;
}

const manifestOf = (doc: StrategyExperimentDoc): RecordedDay["manifest"] =>
  doc.manifest as unknown as RecordedDay["manifest"];

const coinWouldMatch = (
  horizon: PredictionHorizon,
  { right, wrong }: PredictionStanding["tally"],
): number | null =>
  horizon !== 1 || right + wrong === 0
    ? null
    : binomialUpperTail(right, right + wrong, 0.5);

/** Every kept day's count, newest first, and the totals (D5). */
export async function predictionReport(
  db: Db,
  symbol: string,
): Promise<PredictionReport> {
  const docs = await new StrategyExperimentsRepository(db).listWithout(
    KIND,
    "candles",
  );
  const days = docs
    .filter((doc) => {
      const m = manifestOf(doc);
      return m.symbol === symbol && m.version === RECORD_VERSION;
    })
    .map((doc) => ({
      date: manifestOf(doc).date,
      horizons: (
        doc.result as unknown as Pick<RecordedDay["result"], "standings">
      ).standings,
    }))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  const totals = (days[0]?.horizons ?? []).map((newest): PredictionTotal => {
    const tally = days
      .map(
        (d) =>
          d.horizons.find((h) => h.horizon === newest.horizon)?.tally ??
          EMPTY_TALLY,
      )
      .reduce(addTallies, EMPTY_TALLY);
    return { ...newest, tally, coin: coinWouldMatch(newest.horizon, tally) };
  });
  return { symbol, days, totals };
}

/**
 * One kept day's candles with its predictions, or null when that day was not
 * kept. The model's own numbers stay behind: an unproven direction leaves
 * here without a percentage (D3).
 */
export async function predictionDay(
  db: Db,
  symbol: string,
  date: string,
): Promise<PredictionDay | null> {
  const doc = await new StrategyExperimentsRepository(db).findById(
    idOf(symbol, date),
  );
  if (doc === null) return null;
  const { standings, candles } = doc.result as unknown as RecordedDay["result"];
  const from = istDayStart(date);
  const bars = await new CandlesRepository(db).findRange(
    symbol,
    "5m",
    from,
    from + 86_400_000,
  );
  return {
    symbol,
    date,
    learnedTo: manifestOf(doc).learnedTo,
    bars: bars.map(({ ts, open, high, low, close }) => ({
      ts,
      open,
      high,
      low,
      close,
    })),
    horizons: standings.map((standing, h) => ({
      ...standing,
      candles: (candles[h] ?? []).map(
        ({ madeTs, ts, side, from, to, chance, result, points }) => ({
          madeTs,
          ts,
          side,
          from,
          to,
          chance: standing.proven ? chance : null,
          result,
          points,
        }),
      ),
    })),
  };
}
