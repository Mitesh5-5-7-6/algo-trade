import { describe, expect, it } from "vitest";
import { fitModel, predict, type TrainingRow } from "./model.js";
import { normal, seeded } from "./test-support.js";

/** Rows whose true log-odds against SIDEWAYS are known. */
function rowsOf(
  n: number,
  seed: number,
  truth: (x: readonly number[]) => [number, number],
): TrainingRow[] {
  const random = seeded(seed);
  return Array.from({ length: n }, () => {
    const values = [normal(random), 5 + 3 * normal(random)];
    const [u, d] = truth(values);
    const total = Math.exp(u) + Math.exp(d) + 1;
    const draw = random() * total;
    const outcome =
      draw < Math.exp(u)
        ? "UP"
        : draw < Math.exp(u) + Math.exp(d)
          ? "DOWN"
          : "SIDEWAYS";
    return {
      values,
      outcome,
      scaledMove: outcome === "UP" ? 1 : outcome === "DOWN" ? -1 : 0,
    };
  });
}

describe("the model (17.19 D3)", () => {
  it("recovers the odds that made the data, when the prior is loose", () => {
    // The second value has mean 5 and deviation 3: 0.1 a point is 0.3 a deviation.
    const rows = rowsOf(60_000, 1, ([a = 0, b = 0]) => [
      0.2 + 0.5 * a,
      -0.1 - 0.4 * a + 0.1 * (b - 5),
    ]);
    const model = fitModel(rows, [0, 1], 1, 100);
    expect(model.up[0]).toBeCloseTo(0.2, 1);
    expect(model.up[1]).toBeCloseTo(0.5, 1);
    expect(model.up[2]).toBeCloseTo(0, 1);
    expect(model.down[0]).toBeCloseTo(-0.1, 1);
    expect(model.down[1]).toBeCloseTo(-0.4, 1);
    expect(model.down[2]).toBeCloseTo(0.3, 1);
  });

  it("stands where the slope is zero: the optimum, checked from the data", () => {
    const rows = rowsOf(3_000, 2, ([a = 0]) => [0.3 * a, -0.3 * a]);
    const sd = 0.05;
    const overlap = 3;
    const model = fitModel(rows, [0, 1], overlap, sd);
    const slope = { up: [0, 0, 0], down: [0, 0, 0] };
    for (const row of rows) {
      const p = predict(model, row.values);
      const z = [
        1,
        ...[0, 1].map(
          (j) =>
            ((row.values[j] ?? 0) - (model.mean[j] ?? 0)) / (model.sd[j] ?? 1),
        ),
      ];
      for (let j = 0; j < 3; j += 1) {
        const x = Math.max(-4, Math.min(4, z[j] ?? 0));
        slope.up[j] =
          (slope.up[j] ?? 0) +
          ((row.outcome === "UP" ? 1 : 0) - p.up) * x * (1 / overlap);
        slope.down[j] =
          (slope.down[j] ?? 0) +
          ((row.outcome === "DOWN" ? 1 : 0) - p.down) * x * (1 / overlap);
      }
    }
    for (let j = 0; j < 3; j += 1) {
      const pull = j === 0 ? 0 : 1 / (sd * sd);
      expect(slope.up[j]).toBeCloseTo(pull * (model.up[j] ?? 0), 4);
      expect(slope.down[j]).toBeCloseTo(pull * (model.down[j] ?? 0), 4);
    }
  });

  it("is shrunk by the prior, and more when outcomes overlap", () => {
    const rows = rowsOf(3_000, 3, ([a = 0]) => [0.3 * a, -0.3 * a]);
    const loose = fitModel(rows, [0], 1, 100).up[1] ?? 0;
    const once = fitModel(rows, [0], 1).up[1] ?? 0;
    const overlapped = fitModel(rows, [0], 5).up[1] ?? 0;
    expect(loose).toBeGreaterThan(once);
    expect(once).toBeGreaterThan(overlapped);
    expect(overlapped).toBeGreaterThan(0);
  });

  it("gives the training shares when the features say nothing", () => {
    const rows = rowsOf(2_000, 4, () => [0.4, -0.4]).map((r) => ({
      ...r,
      values: [7, 7],
    }));
    const model = fitModel(rows, [0, 1], 1);
    const p = predict(model, [7, 7]);
    expect(p.up).toBeCloseTo(model.base.up, 10);
    expect(p.down).toBeCloseTo(model.base.down, 10);
    expect(p.up + p.down + p.sideways).toBeCloseTo(1, 12);
    expect(model.meanMove).toEqual({ up: 1, down: -1, sideways: 0 });
  });

  it("gives the same model for the same rows, to the last digit", () => {
    const rows = rowsOf(1_000, 5, ([a = 0]) => [a, -a]);
    expect(fitModel(rows, [0, 1], 1)).toEqual(fitModel(rows, [0, 1], 1));
  });

  it("refuses to estimate an outcome it has hardly seen", () => {
    const rows = rowsOf(500, 6, () => [0, -9]);
    expect(() => fitModel(rows, [0], 1)).toThrow(
      /training candles ended DOWN: at least 30/,
    );
  });
});
