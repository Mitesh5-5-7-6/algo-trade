import type { Outcome } from "./outcome.js";

/** Bumped whenever the same rows would give a different model. */
export const MODEL_VERSION = "1";

/**
 * The prior deviation of every standardised coefficient (D3): a feature one
 * deviation from its mean is expected to move the log-odds by about this.
 */
export const PRIOR_SD = 0.05;
/** A standardised feature is clipped here, so one wild bar cannot decide. */
export const CLIP = 4;
/** A class seen less often than this in training cannot be estimated. */
export const MIN_CLASS_ROWS = 30;

export interface Probabilities {
  up: number;
  down: number;
  sideways: number;
}

export interface TrainingRow {
  values: readonly number[];
  outcome: Outcome;
  /** The move in ATR × √horizon, for the expected move. */
  scaledMove: number;
}

export interface FittedModel {
  /** Which of the row's values this model reads. */
  columns: number[];
  mean: number[];
  sd: number[];
  /** Log-odds against SIDEWAYS: the intercept first, then one a column. */
  up: number[];
  down: number[];
  rows: number;
  /** The training shares: what a prediction must beat. */
  base: Probabilities;
  /** The mean scaled move of each class in training. */
  meanMove: Probabilities;
}

/** exp(a), exp(b) and 1, normalised without overflow. */
function softmax(up: number, down: number): Probabilities {
  const top = Math.max(up, down, 0);
  const u = Math.exp(up - top);
  const d = Math.exp(down - top);
  const s = Math.exp(-top);
  const total = u + d + s;
  return { up: u / total, down: d / total, sideways: s / total };
}

/** The standardised, clipped features of a row, the intercept's 1 first. */
export function standardise(
  model: Pick<FittedModel, "columns" | "mean" | "sd">,
  values: readonly number[],
): number[] {
  return [
    1,
    ...model.columns.map((column, j) => {
      const z =
        ((values[column] ?? 0) - (model.mean[j] ?? 0)) / (model.sd[j] ?? 1);
      return Math.max(-CLIP, Math.min(CLIP, z));
    }),
  ];
}

const dot = (a: readonly number[], b: readonly number[]): number => {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += (a[i] ?? 0) * (b[i] ?? 0);
  return sum;
};

export function predict(
  model: FittedModel,
  values: readonly number[],
): Probabilities {
  const z = standardise(model, values);
  return softmax(dot(model.up, z), dot(model.down, z));
}

/** The expected move, in ATR × √horizon: each class's own, by its chance. */
export const expectedMove = (model: FittedModel, p: Probabilities): number =>
  p.up * model.meanMove.up +
  p.down * model.meanMove.down +
  p.sideways * model.meanMove.sideways;

/**
 * Multinomial logistic regression against SIDEWAYS, with a normal prior on
 * every coefficient but the intercepts (D3), solved by Newton's method. The
 * objective is convex, so the answer is the only one, and no seed or
 * learning rate is involved.
 *
 * `overlap` is the horizon: outcomes that share candles repeat each other, so
 * each row counts as 1/overlap of an observation against the prior.
 */
export function fitModel(
  rows: readonly TrainingRow[],
  columns: readonly number[],
  overlap: number,
  priorSd = PRIOR_SD,
): FittedModel {
  const count = { UP: 0, DOWN: 0, SIDEWAYS: 0 };
  const moved = { UP: 0, DOWN: 0, SIDEWAYS: 0 };
  for (const row of rows) {
    count[row.outcome] += 1;
    moved[row.outcome] += row.scaledMove;
  }
  for (const outcome of ["UP", "DOWN", "SIDEWAYS"] as const)
    if (count[outcome] < MIN_CLASS_ROWS)
      throw new Error(
        `${String(count[outcome])} training candles ended ${outcome}: at least ${String(MIN_CLASS_ROWS)} of each are needed`,
      );

  const n = rows.length;
  const mean = columns.map(
    (c) => rows.reduce((a, r) => a + (r.values[c] ?? 0), 0) / n,
  );
  const sd = columns.map((c, j) => {
    const centre = mean[j] ?? 0;
    const ss = rows.reduce((a, r) => a + ((r.values[c] ?? 0) - centre) ** 2, 0);
    const deviation = Math.sqrt(ss / n);
    // A feature that never varied says nothing: left at zero, not divided by it.
    return deviation > 1e-12 ? deviation : 1;
  });
  const scale = { columns: [...columns], mean, sd };

  const width = columns.length + 1;
  const size = 2 * width;
  const x = rows.map((r) => standardise(scale, r.values));
  const weight = 1 / overlap;
  const precision = 1 / (priorSd * priorSd);

  const objective = (theta: Float64Array): number => {
    let sum = 0;
    for (let i = 0; i < n; i += 1) {
      const z = x[i] ?? [];
      let u = 0;
      let d = 0;
      for (let j = 0; j < width; j += 1) {
        u += (theta[j] ?? 0) * (z[j] ?? 0);
        d += (theta[width + j] ?? 0) * (z[j] ?? 0);
      }
      const top = Math.max(u, d, 0);
      const log =
        top + Math.log(Math.exp(u - top) + Math.exp(d - top) + Math.exp(-top));
      const outcome = rows[i]?.outcome;
      sum +=
        weight * (log - (outcome === "UP" ? u : outcome === "DOWN" ? d : 0));
    }
    for (let j = 0; j < size; j += 1)
      if (j % width !== 0) sum += 0.5 * precision * (theta[j] ?? 0) ** 2;
    return sum;
  };

  // Started at the training shares: the answer when no feature says anything.
  let theta = new Float64Array(size);
  theta[0] = Math.log(count.UP / count.SIDEWAYS);
  theta[width] = Math.log(count.DOWN / count.SIDEWAYS);
  let value = objective(theta);

  for (let iteration = 0; ; iteration += 1) {
    const gradient = new Float64Array(size);
    const hessian = new Float64Array(size * size);
    for (let i = 0; i < n; i += 1) {
      const z = x[i] ?? [];
      let u = 0;
      let d = 0;
      for (let j = 0; j < width; j += 1) {
        u += (theta[j] ?? 0) * (z[j] ?? 0);
        d += (theta[width + j] ?? 0) * (z[j] ?? 0);
      }
      const p = softmax(u, d);
      const outcome = rows[i]?.outcome;
      const errorUp = weight * (p.up - (outcome === "UP" ? 1 : 0));
      const errorDown = weight * (p.down - (outcome === "DOWN" ? 1 : 0));
      const uu = weight * p.up * (1 - p.up);
      const dd = weight * p.down * (1 - p.down);
      const ud = -weight * p.up * p.down;
      for (let j = 0; j < width; j += 1) {
        const zj = z[j] ?? 0;
        gradient[j] = (gradient[j] ?? 0) + errorUp * zj;
        gradient[width + j] = (gradient[width + j] ?? 0) + errorDown * zj;
        for (let k = 0; k <= j; k += 1) {
          const zz = zj * (z[k] ?? 0);
          const a = j * size + k;
          const b = (width + j) * size + width + k;
          const c = (width + j) * size + k;
          hessian[a] = (hessian[a] ?? 0) + uu * zz;
          hessian[b] = (hessian[b] ?? 0) + dd * zz;
          hessian[c] = (hessian[c] ?? 0) + ud * zz;
          if (k < j) {
            // The cross block is symmetric in j and k, and lies wholly below
            // the diagonal, so both halves of it are kept.
            const mirrored = (width + k) * size + j;
            hessian[mirrored] = (hessian[mirrored] ?? 0) + ud * zz;
          }
        }
      }
    }
    for (let j = 0; j < size; j += 1)
      if (j % width !== 0) {
        gradient[j] = (gradient[j] ?? 0) + precision * (theta[j] ?? 0);
        const at = j * size + j;
        hessian[at] = (hessian[at] ?? 0) + precision;
      }

    const steepest = gradient.reduce((a, g) => Math.max(a, Math.abs(g)), 0);
    if (steepest / n < 1e-10) break;
    if (iteration >= 50)
      throw new Error(
        `the model did not settle in ${String(iteration)} steps (gradient ${String(steepest / n)})`,
      );

    const step = solvePositive(hessian, gradient, size);
    // Newton's step, halved until it helps. Near the answer a step changes the
    // objective by less than its own rounding, so that much worse is no worse:
    // without the allowance the last steps are refused and it never settles.
    const rounding = 1e-11 * (1 + Math.abs(value));
    let fraction = 1;
    for (;;) {
      const cut = fraction;
      const next = theta.map((v, j) => v - cut * (step[j] ?? 0));
      const nextValue = objective(next);
      if (nextValue <= value + rounding || fraction < 1e-8) {
        theta = next;
        value = nextValue;
        break;
      }
      fraction /= 2;
    }
  }

  return {
    ...scale,
    up: [...theta.slice(0, width)],
    down: [...theta.slice(width)],
    rows: n,
    base: {
      up: count.UP / n,
      down: count.DOWN / n,
      sideways: count.SIDEWAYS / n,
    },
    meanMove: {
      up: moved.UP / count.UP,
      down: moved.DOWN / count.DOWN,
      sideways: moved.SIDEWAYS / count.SIDEWAYS,
    },
  };
}

/** Solves H s = g for a symmetric positive H given by its lower triangle. */
function solvePositive(
  h: Float64Array,
  g: Float64Array,
  size: number,
): Float64Array {
  const l = new Float64Array(size * size);
  const at = (m: Float64Array, i: number, j: number): number =>
    m[i * size + j] ?? 0;
  for (let i = 0; i < size; i += 1)
    for (let j = 0; j <= i; j += 1) {
      let sum = at(h, i, j);
      for (let k = 0; k < j; k += 1) sum -= at(l, i, k) * at(l, j, k);
      if (i === j) {
        if (!(sum > 0))
          throw new Error("the model's curvature is not positive: no answer");
        l[i * size + i] = Math.sqrt(sum);
      } else l[i * size + j] = sum / at(l, j, j);
    }
  const s = new Float64Array(size);
  for (let i = 0; i < size; i += 1) {
    let sum = g[i] ?? 0;
    for (let k = 0; k < i; k += 1) sum -= at(l, i, k) * (s[k] ?? 0);
    s[i] = sum / at(l, i, i);
  }
  for (let i = size - 1; i >= 0; i -= 1) {
    let sum = s[i] ?? 0;
    for (let k = i + 1; k < size; k += 1) sum -= at(l, k, i) * (s[k] ?? 0);
    s[i] = sum / at(l, i, i);
  }
  return s;
}
