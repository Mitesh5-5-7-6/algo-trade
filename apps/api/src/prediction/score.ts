import {
  holmAdjust,
  meanPValue,
  sampleStdDev,
  wilsonInterval,
} from "../validation/stats.js";
import type { Probabilities } from "./model.js";
import type { Outcome } from "./outcome.js";

/** The pass rule (D7), fixed before any result was read. */
export const PASS_RULE = {
  minSessions: 60,
  alpha: 0.05,
  /** Equal parts of 0–100%: ten points each. */
  bands: 10,
  minBandPredictions: 100,
  maxBandGap: 0.05,
  bandZ: 1.96,
  /** A lean is worth counting past this distance from even (D10). */
  leanPast: 0.05,
} as const;

/** One prediction beside what happened. */
export interface Graded {
  date: string;
  p: Probabilities;
  /** The training shares: what the prediction must beat. */
  base: Probabilities;
  outcome: Outcome;
  points: number;
}

/** Predictions between two round percentages, and how often they came true. */
export interface CalibrationBand {
  from: number;
  to: number;
  predictions: number;
  said: number;
  happened: number;
  /** Clustered by session: candles of one day are not independent. */
  standardError: number | null;
  /** Further off than the pass rule allows. */
  off: boolean;
}

/** One question put to the predictions: Brier scores, lower is better. */
export interface ScoreTest {
  predictions: number;
  sessions: number;
  model: number;
  averages: number;
  /** `averages − model`, the mean over sessions: above zero is better. */
  gain: number;
  gainStandardError: number;
  /** One-sided, before correction. */
  pValue: number;
  /** The gain over the earlier and the later half of the sessions. */
  halves: [number, number];
  bands: CalibrationBand[];
}

/** How predictions that leaned past 55/45 fared (D10). */
export interface LeanResult {
  predictions: number;
  sessions: number;
  /** Of those where the index moved out of the band. */
  moved: number;
  right: number;
  /** Wilson's 95% on `right / moved`, as if independent: narrower than true. */
  rightFrom: number | null;
  rightTo: number | null;
  /** Mean move toward the lean, in points, over all of them. */
  pointsInFavour: number | null;
  pointsStandardError: number | null;
}

export interface Score {
  happened: { up: number; down: number; sideways: number };
  /** UP, DOWN and SIDEWAYS against their averages. */
  probabilities: ScoreTest;
  /** UP against DOWN, where the index moved. */
  direction: ScoreTest;
  lean: LeanResult;
}

export interface Verdict {
  pass: boolean;
  /** Holm's, over the family it was judged in. */
  adjustedP: number;
  /** Why it did not pass; empty when it did. */
  failures: string[];
}

interface Question {
  date: string;
  model: number;
  averages: number;
  /** What was claimed, and whether it came true: one a class. */
  claims: { said: number; happened: 0 | 1 }[];
}

const mean = (values: readonly number[]): number =>
  values.reduce((a, v) => a + v, 0) / values.length;

function bySession<T extends { date: string }>(rows: readonly T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.date);
    if (group === undefined) groups.set(row.date, [row]);
    else group.push(row);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, group]) => group);
}

/**
 * The standard error of a mean whose rows come in sessions: the spread of the
 * sessions' summed deviations, not of the rows'. Null for one session.
 */
function clusteredError(
  sessions: readonly (readonly number[])[],
): number | null {
  const clusters = sessions.length;
  if (clusters < 2) return null;
  const all = sessions.flat();
  const centre = mean(all);
  const squares = sessions.reduce(
    (a, values) => a + values.reduce((b, v) => b + v - centre, 0) ** 2,
    0,
  );
  return Math.sqrt((squares * clusters) / (clusters - 1)) / all.length;
}

function calibration(questions: readonly Question[]): CalibrationBand[] {
  const count = PASS_RULE.bands;
  const claims = questions.flatMap((q) =>
    q.claims.map((c) => ({
      date: q.date,
      ...c,
      band: Math.min(count - 1, Math.floor(c.said * count)),
    })),
  );
  const bands: CalibrationBand[] = [];
  for (let band = 0; band < count; band += 1) {
    const held = claims.filter((c) => c.band === band);
    if (held.length === 0) continue;
    const said = mean(held.map((c) => c.said));
    const happened = mean(held.map((c) => c.happened));
    const standardError = clusteredError(
      bySession(held).map((s) => s.map((c) => c.happened - c.said)),
    );
    const gap = Math.abs(happened - said);
    bands.push({
      from: band / count,
      to: (band + 1) / count,
      predictions: held.length,
      said,
      happened,
      standardError,
      off:
        held.length >= PASS_RULE.minBandPredictions &&
        gap > PASS_RULE.maxBandGap &&
        standardError !== null &&
        gap > PASS_RULE.bandZ * standardError,
    });
  }
  return bands;
}

/**
 * The questions scored a session at a time: the candles of one day share its
 * weather, so a day is one observation and every day counts the same (D7).
 */
function test(questions: readonly Question[]): ScoreTest {
  const sessions = bySession(questions);
  const n = sessions.length;
  if (n === 0)
    return {
      predictions: 0,
      sessions: 0,
      model: 0,
      averages: 0,
      gain: 0,
      gainStandardError: 0,
      pValue: 1,
      halves: [0, 0],
      bands: [],
    };
  const gains = sessions.map((s) => mean(s.map((q) => q.averages - q.model)));
  const gain = mean(gains);
  const spread = sampleStdDev(gains);
  const half = Math.floor(n / 2);
  return {
    predictions: questions.length,
    sessions: n,
    model: mean(sessions.map((s) => mean(s.map((q) => q.model)))),
    averages: mean(sessions.map((s) => mean(s.map((q) => q.averages)))),
    gain,
    gainStandardError: spread / Math.sqrt(n),
    pValue: meanPValue(gain, spread, n, 0, "greater"),
    halves: [
      half === 0 ? 0 : mean(gains.slice(0, half)),
      mean(gains.slice(half)),
    ],
    bands: calibration(questions),
  };
}

const was = (outcome: Outcome, kind: Outcome): 0 | 1 =>
  outcome === kind ? 1 : 0;

/** P(UP), given that it leaves the band. */
export const upWhenMoved = (p: Probabilities): number => p.up / (p.up + p.down);

function probabilityQuestion(g: Graded): Question {
  const up = was(g.outcome, "UP");
  const down = was(g.outcome, "DOWN");
  const sideways = was(g.outcome, "SIDEWAYS");
  const brier = (p: Probabilities): number =>
    (p.up - up) ** 2 + (p.down - down) ** 2 + (p.sideways - sideways) ** 2;
  return {
    date: g.date,
    model: brier(g.p),
    averages: brier(g.base),
    claims: [
      { said: g.p.up, happened: up },
      { said: g.p.down, happened: down },
      { said: g.p.sideways, happened: sideways },
    ],
  };
}

function directionQuestion(g: Graded): Question {
  const up = was(g.outcome, "UP");
  const said = upWhenMoved(g.p);
  return {
    date: g.date,
    model: (said - up) ** 2,
    averages: (upWhenMoved(g.base) - up) ** 2,
    claims: [{ said, happened: up }],
  };
}

function leanOf(graded: readonly Graded[]): LeanResult {
  const leaning = graded.flatMap((g) => {
    const lean = upWhenMoved(g.p) - 0.5;
    if (Math.abs(lean) <= PASS_RULE.leanPast) return [];
    const side = lean > 0 ? 1 : -1;
    return [
      {
        date: g.date,
        inFavour: side * g.points,
        moved: g.outcome !== "SIDEWAYS",
        right: g.outcome === (lean > 0 ? "UP" : "DOWN"),
      },
    ];
  });
  const moved = leaning.filter((l) => l.moved).length;
  const right = leaning.filter((l) => l.right).length;
  const interval = moved === 0 ? null : wilsonInterval(right, moved, 1.96);
  const sessions = bySession(leaning);
  return {
    predictions: leaning.length,
    sessions: sessions.length,
    moved,
    right,
    rightFrom: interval?.lower ?? null,
    rightTo: interval?.upper ?? null,
    pointsInFavour:
      leaning.length === 0 ? null : mean(leaning.map((l) => l.inFavour)),
    pointsStandardError: clusteredError(
      sessions.map((s) => s.map((l) => l.inFavour)),
    ),
  };
}

/** Both questions (D6), put to one model's predictions at one horizon. */
export function score(graded: readonly Graded[]): Score {
  const count = (kind: Outcome): number =>
    graded.filter((g) => g.outcome === kind).length;
  return {
    happened: {
      up: count("UP"),
      down: count("DOWN"),
      sideways: count("SIDEWAYS"),
    },
    probabilities: test(graded.map(probabilityQuestion)),
    direction: test(
      graded.filter((g) => g.outcome !== "SIDEWAYS").map(directionQuestion),
    ),
    lean: leanOf(graded),
  };
}

/** The pass rule (D7) over a family of tests, in the order given. */
export function judge(tests: readonly ScoreTest[]): Verdict[] {
  const adjusted = holmAdjust(tests.map((t) => t.pValue));
  return tests.map((t, i) => {
    const adjustedP = adjusted[i] ?? 1;
    const failures: string[] = [];
    if (t.sessions < PASS_RULE.minSessions)
      failures.push(
        `${String(t.sessions)} sessions graded, ${String(PASS_RULE.minSessions)} needed`,
      );
    if (t.gain <= 0) failures.push("no better than the averages");
    else if (!(adjustedP < PASS_RULE.alpha))
      failures.push(
        `better than the averages by no more than luck allows (p ${adjustedP.toFixed(2)})`,
      );
    if (t.gain > 0 && !(t.halves[0] > 0 && t.halves[1] > 0))
      failures.push(
        `better only in the ${t.halves[0] > 0 ? "earlier" : "later"} half of the sessions`,
      );
    for (const band of t.bands.filter((b) => b.off))
      failures.push(
        `not true to its word: said ${percent(band.said)}, happened ${percent(band.happened)}`,
      );
    return { pass: failures.length === 0, adjustedP, failures };
  });
}

const percent = (share: number): string => `${(share * 100).toFixed(0)}%`;
