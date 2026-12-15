import { describe, expect, it } from "vitest";
import type { Outcome } from "./outcome.js";
import { judge, score, type Graded, type ScoreTest } from "./score.js";

const THIRDS = { up: 1 / 3, down: 1 / 3, sideways: 1 / 3 };
const graded = (
  date: string,
  up: number,
  down: number,
  outcome: Outcome,
  points = 0,
): Graded => ({
  date,
  p: { up, down, sideways: 1 - up - down },
  base: THIRDS,
  outcome,
  points,
});

describe("the two questions (17.19 D6)", () => {
  it("scores by Brier, a session at a time", () => {
    const s = score([
      // Day one: two candles. Day two: one, and it counts as much as both.
      graded("2026-01-05", 0.5, 0.2, "UP", 20),
      graded("2026-01-05", 0.5, 0.2, "DOWN", -20),
      graded("2026-01-06", 0.2, 0.2, "SIDEWAYS", 1),
    ]);
    const first = (0.25 + 0.04 + 0.09 + 0.25 + 0.64 + 0.09) / 2;
    const second = 0.04 + 0.04 + 0.16;
    expect(s.probabilities.model).toBeCloseTo((first + second) / 2, 12);
    expect(s.probabilities.averages).toBeCloseTo(2 / 3, 12);
    expect(s.probabilities.gain).toBeCloseTo(2 / 3 - (first + second) / 2, 12);
    expect(s.probabilities).toMatchObject({ predictions: 3, sessions: 2 });
    // Direction: only where it moved, and only the split between the sides.
    const q = 0.5 / 0.7;
    expect(s.direction).toMatchObject({ predictions: 2, sessions: 1 });
    expect(s.direction.model).toBeCloseTo(((1 - q) ** 2 + q ** 2) / 2, 12);
    expect(s.direction.averages).toBeCloseTo(0.25, 12);
    expect(s.happened).toEqual({ up: 1, down: 1, sideways: 1 });
  });

  it("gives no credit for direction to a model that only knows when it moves", () => {
    const rows = Array.from({ length: 100 }, (_, d) => {
      const date = `2026-${String(1 + Math.floor(d / 28)).padStart(2, "0")}-${String(1 + (d % 28)).padStart(2, "0")}`;
      return [
        graded(date, 0.45, 0.45, d % 2 === 0 ? "UP" : "DOWN", 10),
        graded(date, 0.1, 0.1, "SIDEWAYS"),
      ];
    }).flat();
    const s = score(rows);
    expect(s.probabilities.gain).toBeGreaterThan(0.2);
    expect(s.direction.gain).toBe(0);
    expect(s.lean.predictions).toBe(0);
  });

  it("counts what a lean past 55/45 was worth, in points (D10)", () => {
    const s = score([
      graded("2026-01-05", 0.4, 0.2, "UP", 30),
      graded("2026-01-05", 0.2, 0.4, "UP", 12),
      graded("2026-01-06", 0.2, 0.4, "SIDEWAYS", -3),
      // 52/48 among the sides: no lean.
      graded("2026-01-06", 0.26, 0.24, "DOWN", -50),
    ]);
    expect(s.lean).toMatchObject({
      predictions: 3,
      sessions: 2,
      moved: 2,
      right: 1,
    });
    expect(s.lean.pointsInFavour).toBeCloseTo((30 - 12 + 3) / 3, 12);
  });

  it("has nothing to say of no predictions, and does not pass them", () => {
    const s = score([]);
    expect(s.probabilities).toMatchObject({ predictions: 0, pValue: 1 });
    expect(s.lean.pointsInFavour).toBeNull();
    expect(judge([s.probabilities])[0]?.pass).toBe(false);
  });
});

describe("calibration (17.19 D7)", () => {
  const sessions = 20;
  /** 200 candles said 35% UP; `share` of them went up, spread over the days. */
  const said35 = (share: number): Graded[] =>
    Array.from({ length: 200 }, (_, i) =>
      graded(
        `2026-01-${String(1 + (i % sessions)).padStart(2, "0")}`,
        0.35,
        0.3,
        i % 100 < share * 100 ? "UP" : i % 2 === 0 ? "DOWN" : "SIDEWAYS",
      ),
    );

  it("sets what was said beside what happened", () => {
    // The 30–40% band holds all three classes' claims: 0.35, 0.30 and 0.35.
    const { bands } = score(said35(0.35)).probabilities;
    expect(bands).toHaveLength(1);
    const b = bands[0];
    expect(b).toMatchObject({ from: 0.3, to: 0.4, predictions: 600 });
    expect(b?.said).toBeCloseTo(1 / 3, 12);
    expect(b?.happened).toBeCloseTo(1 / 3, 12);
    expect(b?.off).toBe(false);
  });

  it("calls a direction off that said 54% and was right 80% of the time", () => {
    const rows = Array.from({ length: 200 }, (_, i) =>
      graded(
        `2026-01-${String(1 + (i % sessions)).padStart(2, "0")}`,
        0.35,
        0.3,
        i % 5 === 4 ? "DOWN" : "UP",
      ),
    );
    const s = score(rows).direction;
    const b = s.bands[0];
    expect(s.bands).toHaveLength(1);
    expect(b?.said).toBeCloseTo(0.35 / 0.65, 12);
    expect(b?.happened).toBeCloseTo(0.8, 12);
    expect(b?.off).toBe(true);
  });

  it("takes the error from the days, not the candles", () => {
    // Ten days all UP, ten all DOWN: 200 candles, 20 observations.
    const rows = Array.from({ length: 200 }, (_, i) =>
      graded(
        `2026-01-${String(1 + (i % sessions)).padStart(2, "0")}`,
        0.5,
        0.5,
        (i % sessions) % 2 === 0 ? "UP" : "DOWN",
      ),
    );
    const error = score(rows).direction.bands[0]?.standardError ?? 0;
    expect(error).toBeCloseTo(0.5 / Math.sqrt(19), 6);
  });
});

describe("the pass rule (17.19 D7)", () => {
  const good: ScoreTest = {
    predictions: 5_000,
    sessions: 100,
    model: 0.6,
    averages: 0.65,
    gain: 0.05,
    gainStandardError: 0.005,
    pValue: 0.001,
    halves: [0.05, 0.05],
    bands: [],
  };
  const only = (change: Partial<ScoreTest>) =>
    judge([{ ...good, ...change }])[0];

  it("passes only what meets all four conditions, and names what failed", () => {
    expect(only({})).toEqual({ pass: true, adjustedP: 0.001, failures: [] });
    expect(only({ sessions: 59 })?.failures).toEqual([
      "59 sessions graded, 60 needed",
    ]);
    expect(only({ gain: -0.01, pValue: 0.9 })?.failures).toEqual([
      "no better than the averages",
    ]);
    expect(only({ pValue: 0.05 })?.pass).toBe(false);
    expect(only({ halves: [0.1, -0.001] })?.failures).toEqual([
      "better only in the earlier half of the sessions",
    ]);
    expect(only({ halves: [0, 0.1] })?.failures).toEqual([
      "better only in the later half of the sessions",
    ]);
    const off = {
      from: 0.4,
      to: 0.5,
      predictions: 300,
      said: 0.45,
      happened: 0.6,
      standardError: 0.02,
      off: true,
    };
    expect(only({ bands: [off] })?.failures).toEqual([
      "not true to its word: said 45%, happened 60%",
    ]);
    expect(only({ bands: [{ ...off, off: false }] })?.pass).toBe(true);
  });

  it("corrects for how many questions were asked", () => {
    // Alone, p = 0.02 passes; beside five that found nothing it is luck.
    expect(only({ pValue: 0.02 })?.pass).toBe(true);
    const family = judge([
      { ...good, pValue: 0.02 },
      ...Array.from({ length: 5 }, () => ({ ...good, gain: 0, pValue: 0.5 })),
    ]);
    expect(family[0]?.adjustedP).toBeCloseTo(0.12, 12);
    expect(family[0]?.pass).toBe(false);
  });
});
