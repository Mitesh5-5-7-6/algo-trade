import { describe, expect, it } from "vitest";
import { IST_OFFSET_MS, type RiskLimits } from "@neelkanth/core";
import { riskGuardsReport } from "./risk-guards.js";

/** Epoch ms of an IST wall-clock time. 2026-12-03 is a Thursday. */
const ist = (m: number, d: number, hh: number): number =>
  Date.UTC(2026, m - 1, d, hh) - IST_OFFSET_MS;
const NOW = ist(12, 3, 14);

/** The live paper account's shape: ₹6,000 a day, the whole capital per F&O trade. */
const LIMITS: RiskLimits = {
  maxDailyLoss: 6_000,
  maxPositionSize: 100,
  maxCapitalPerTrade: 40_000,
  maxOpenPositions: 3,
  maxExposure: 1,
  riskPerTrade: 0.05,
  fnoRiskPerTrade: 1,
};

const closed = (exitTime: number, netPnl: number, strategyId = "s1") => ({
  strategyId,
  exitTime,
  netPnl,
});

describe("the risk guards report (PLAN.md 14.42)", () => {
  it("says where each guard stands, and which have tripped", () => {
    const r = riskGuardsReport({
      limits: LIMITS,
      capital: 40_000,
      todayLoss: 1_992,
      closed: [
        closed(ist(12, 1, 11), -3_176),
        closed(ist(12, 2, 10), -48),
        closed(ist(12, 2, 12), -4_415),
        closed(ist(12, 3, 11), -1_992),
      ],
      now: NOW,
    });
    expect(r.guards.map((g) => [g.id, g.value, g.limit, g.tripped])).toEqual([
      ["dailyLoss", 1_992, 6_000, false],
      // Mon–Thu: 3,176 + 48 + 4,415 + 1,992.
      ["weeklyLoss", 9_631, 12_000, false],
      // Only today's trade counts: the streak starts each session at zero.
      ["lossStreak", 1, 3, false],
    ]);
  });

  it("holds the next trade's stop to what the day and the week have left", () => {
    const r = riskGuardsReport({
      limits: LIMITS,
      capital: 40_000,
      todayLoss: 1_000,
      closed: [closed(ist(12, 1, 11), -10_000)],
      now: NOW,
    });
    // Day: ₹5,000 left; week: ₹12,000 − ₹10,000 = ₹2,000 left.
    expect(r.lossRoom).toBe(2_000);
    expect(r.riskPerTrade).toEqual({
      equityPct: 5,
      fnoPct: 100,
      fnoBudget: 40_000,
      heldTo: 2_000,
    });
  });

  it("trips the streak guard at three losses today", () => {
    const r = riskGuardsReport({
      limits: LIMITS,
      capital: 40_000,
      todayLoss: 900,
      closed: [10, 11, 12].map((h) => closed(ist(12, 3, h), -300)),
      now: NOW,
    });
    expect(r.guards.find((g) => g.id === "lossStreak")?.tripped).toBe(true);
  });

  it("works out expectancy overall and for each strategy", () => {
    const r = riskGuardsReport({
      limits: LIMITS,
      capital: 40_000,
      todayLoss: 0,
      closed: [
        closed(ist(11, 20, 10), 300, "a"),
        closed(ist(11, 21, 10), -100, "a"),
        closed(ist(11, 24, 10), -200, "b"),
      ],
      now: NOW,
    });
    expect(r.overall.trades).toBe(3);
    expect(r.strategies.map((s) => [s.strategyId, s.trades])).toEqual([
      ["a", 2],
      ["b", 1],
    ]);
    expect(r.strategies[0]?.expectancyR).toBeCloseTo(1, 12); // 0.5×3 − 0.5
  });
});
