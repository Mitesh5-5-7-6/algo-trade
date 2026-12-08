import { describe, expect, it } from "vitest";
import {
  runStats,
  sensitivity,
  sensitivityGrid,
  sensitivityReading,
  shuffledDrawdowns,
} from "./robustness.js";

/** Task 14.46 (skill 3 §3.4–3.5): the checks Phase 13's metrics lacked. */
describe("robustness checks (14.46)", () => {
  it("counts the longest losing streak and the longest stretch under the last equity high", () => {
    // equity 300, 200, 100, 0, 150, 350: three losses in a row; under water
    // for four trades until 350 sets a new high.
    expect(runStats([300, -100, -100, -100, 150, 200])).toEqual({
      longestLosingStreak: 3,
      longestUnderwaterTrades: 4,
    });
    expect(runStats([])).toEqual({
      longestLosingStreak: 0,
      longestUnderwaterTrades: 0,
    });
  });

  it("reshuffles the trade order into a deterministic range of drawdowns", () => {
    const nets = [300, -100, -100, -100, 150, 200, -250, 80];
    const a = shuffledDrawdowns(nets, 500, 7);
    expect(a).toEqual(shuffledDrawdowns(nets, 500, 7));
    expect(a.p5).toBeLessThanOrEqual(a.p50);
    expect(a.p50).toBeLessThanOrEqual(a.p95);
    expect(a.p95).toBeLessThanOrEqual(550); // every loss in a row
    expect(a.p5).toBeGreaterThanOrEqual(250); // the largest single loss
    expect(shuffledDrawdowns([10, 20], 50, 1)).toEqual({
      p5: 0,
      p50: 0,
      p95: 0,
    });
  });

  it("moves each numeric setting 30% either way, one at a time, rounding only where the strategy refuses a fraction", () => {
    const base = {
      fast: 9,
      slow: 21,
      targetR: 2,
      stopLossPct: 0.25,
      allowShort: true,
      interval: "5m",
      skip: 0,
    };
    // As a strategy's schema would: whole EMA periods, fast under slow.
    const valid = (p: Record<string, unknown>) =>
      Number.isInteger(p["fast"]) &&
      Number.isInteger(p["slow"]) &&
      Number(p["fast"]) < Number(p["slow"]);
    const grid = sensitivityGrid(base, valid);
    expect(grid.map((g) => [g.param, g.value])).toEqual([
      ["fast", 6],
      ["fast", 12],
      ["slow", 15],
      ["slow", 27],
      ["targetR", 1.4],
      ["targetR", 2.6],
      ["stopLossPct", 0.175],
      ["stopLossPct", 0.325],
    ]);
    expect(grid[0]?.params).toEqual({ ...base, fast: 6 });
    // A move the schema refuses even rounded is left out, not forced.
    expect(
      sensitivityGrid({ fast: 9, slow: 10 }, valid).map((g) => [
        g.param,
        g.value,
      ]),
    ).toEqual([
      ["fast", 6],
      ["slow", 13],
    ]);
  });

  it("reads the neighbours: an island when the setting profits and most around it do not", () => {
    const at = (net: number) => ({ net });
    expect(sensitivityReading(at(100), [at(50), at(20), at(-5), at(10)])).toBe(
      "BROAD",
    );
    expect(
      sensitivityReading(at(100), [at(-50), at(20), at(-5), at(-10)]),
    ).toBe("ISLAND");
    // Half is not most.
    expect(sensitivityReading(at(100), [at(50), at(-5)])).toBe("ISLAND");
    expect(sensitivityReading(at(-1), [at(50), at(20)])).toBe("NO_EDGE");
    expect(sensitivityReading(at(100), [])).toBe("NO_EDGE");
  });

  it("runs the setting and each neighbour through the backtest given, and reads them", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const result = await sensitivity(
      { fast: 10, slow: 30 },
      () => true,
      (params) => {
        seen.push(params);
        // Profitable only at fast 10: an island.
        const net = params["fast"] === 10 && params["slow"] === 30 ? 500 : -200;
        return Promise.resolve({
          trades: 40,
          net,
          profitFactor: net > 0 ? 1.4 : 0.8,
        });
      },
    );
    expect(seen).toHaveLength(5);
    expect(result.base).toEqual({
      param: null,
      value: null,
      params: { fast: 10, slow: 30 },
      trades: 40,
      net: 500,
      profitFactor: 1.4,
    });
    expect(result.neighbours.map((r) => [r.param, r.value, r.net])).toEqual([
      ["fast", 7, -200],
      ["fast", 13, -200],
      ["slow", 21, -200],
      ["slow", 39, -200],
    ]);
    expect(result.reading).toBe("ISLAND");
  });
});
