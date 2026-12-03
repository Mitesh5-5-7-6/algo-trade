import { describe, expect, it } from "vitest";
import { IST_OFFSET_MS } from "./calendar.js";
import {
  closedTradeResults,
  expectancyOf,
  lossGuardLimits,
  recentLosses,
  startOfWeekIST,
  strategyExpectancy,
} from "./loss-guards.js";

/** Epoch ms of an IST wall-clock time. 2026-12-03 is a Thursday. */
const ist = (m: number, d: number, hh: number, mm = 0): number =>
  Date.UTC(2026, m - 1, d, hh, mm) - IST_OFFSET_MS;
const NOW = ist(12, 3, 14); // Thursday 14:00 IST
const closed = (exitTime: number, netPnl: number, strategyId = "s1") => ({
  strategyId,
  exitTime,
  netPnl,
});

describe("the IST trading week (PLAN.md 14.42)", () => {
  it("starts at Monday 00:00 IST", () => {
    expect(startOfWeekIST(NOW)).toBe(ist(11, 30, 0));
    expect(startOfWeekIST(ist(11, 30, 0))).toBe(ist(11, 30, 0));
    // Sunday 23:59 IST still belongs to the week before.
    expect(startOfWeekIST(ist(11, 29, 23, 59))).toBe(ist(11, 23, 0));
  });
});

describe("today's losing streak and this week's loss (PLAN.md 14.42)", () => {
  it("counts the losses in a row that closed today, newest back to the last win", () => {
    const trades = [
      closed(ist(12, 2, 10), -500),
      closed(ist(12, 2, 11), -500),
      closed(ist(12, 3, 10), 800),
      closed(ist(12, 3, 11), -300),
      closed(ist(12, 3, 12), -200),
    ];
    expect(recentLosses(trades, NOW).streak).toBe(2);
    expect(
      recentLosses([...trades, closed(ist(12, 3, 13), -100)], NOW).streak,
    ).toBe(3);
  });

  it("starts each session at zero: yesterday's losses do not carry over", () => {
    const trades = [1, 2, 3].map((h) => closed(ist(12, 2, 10 + h), -400));
    expect(recentLosses(trades, NOW).streak).toBe(0);
  });

  it("reads trades in the order they closed, whatever order they arrive in", () => {
    const trades = [
      closed(ist(12, 3, 12), -200),
      closed(ist(12, 3, 9, 30), 500),
      closed(ist(12, 3, 11), -300),
    ];
    expect(recentLosses(trades, NOW).streak).toBe(2);
  });

  it("lets a breakeven trade end a streak: it is not a loss", () => {
    const trades = [
      closed(ist(12, 3, 10), -100),
      closed(ist(12, 3, 11), -100),
      closed(ist(12, 3, 12), 0),
      closed(ist(12, 3, 13), -100),
    ];
    expect(recentLosses(trades, NOW).streak).toBe(1);
  });

  it("sums the week's net result from Monday, and calls a winning week no loss", () => {
    const trades = [
      closed(ist(11, 29, 15), -5000), // Sunday: last week
      closed(ist(11, 30, 11), -3000),
      closed(ist(12, 1, 11), 1000),
      closed(ist(12, 3, 11), -2500),
    ];
    expect(recentLosses(trades, NOW).weekLoss).toBe(4500);
    expect(
      recentLosses([...trades, closed(ist(12, 3, 12), 9000)], NOW).weekLoss,
    ).toBe(0);
  });
});

describe("the guard limits in force (PLAN.md 14.42)", () => {
  it("defaults to a pause after 3 losses in a row and a weekly cap of twice the daily limit", () => {
    expect(lossGuardLimits({ maxDailyLoss: 6000 })).toEqual({
      maxLossStreak: 3,
      maxWeeklyLoss: 12_000,
    });
  });

  it("uses the operator's own values when set", () => {
    expect(
      lossGuardLimits({
        maxDailyLoss: 6000,
        maxLossStreak: 2,
        maxWeeklyLoss: 9000,
      }),
    ).toEqual({ maxLossStreak: 2, maxWeeklyLoss: 9000 });
  });
});

describe("expectancy from closed trades (PLAN.md 14.42)", () => {
  /** Two wins of 300, three losses of 100, in this order. */
  const five = [300, -100, 300, -100, -100].map((pnl, i) =>
    closed(ist(12, 1, 10 + i), pnl),
  );

  it("works out win rate, payoff, expectancy and the break-even win rate", () => {
    const e = expectancyOf(five);
    expect(e.trades).toBe(5);
    expect(e.winRate).toBeCloseTo(0.4, 12);
    expect(e.avgWin).toBe(300);
    expect(e.avgLoss).toBe(100);
    // R = 300 / 100 = 3; E = W×R − (1 − W) = 1.2 − 0.6 = 0.6 R a trade.
    expect(e.payoff).toBe(3);
    expect(e.expectancyR).toBeCloseTo(0.6, 12);
    expect(e.perTrade).toBe(60);
    // Break-even at 1 / (1 + R) = 25%: at 40% the edge is real on paper.
    expect(e.breakEvenWinRate).toBe(0.25);
    expect(e.totalPnl).toBe(300);
  });

  it("measures the losing streaks and the worst drop from a peak", () => {
    const e = expectancyOf(five);
    expect(e.currentLosingStreak).toBe(2);
    expect(e.longestLosingStreak).toBe(2);
    // Running total 300, 200, 500, 400, 300: peak 500, trough 300.
    expect(e.maxDrawdown).toBe(200);
  });

  it("counts a drop from the starting line, before any peak", () => {
    expect(
      expectancyOf([closed(ist(12, 1, 10), -400), closed(ist(12, 1, 11), 100)])
        .maxDrawdown,
    ).toBe(400);
  });

  it("leaves payoff and expectancy in R undefined when nothing has lost yet", () => {
    const e = expectancyOf([closed(ist(12, 1, 10), 500)]);
    expect(e.payoff).toBeNull();
    expect(e.expectancyR).toBeNull();
    expect(e.breakEvenWinRate).toBeNull();
    expect(e.perTrade).toBe(500);
  });

  it("reads a strategy that never won as losing a full R every trade", () => {
    const e = expectancyOf([
      closed(ist(12, 1, 10), -100),
      closed(ist(12, 1, 11), -300),
    ]);
    expect(e.payoff).toBe(0);
    expect(e.expectancyR).toBe(-1);
    expect(e.breakEvenWinRate).toBe(1);
    expect(e.longestLosingStreak).toBe(2);
  });

  it("groups by strategy", () => {
    const rows = strategyExpectancy([
      ...five,
      closed(ist(12, 2, 10), -50, "s2"),
    ]);
    expect(rows.map((r) => [r.strategyId, r.trades])).toEqual([
      ["s1", 5],
      ["s2", 1],
    ]);
  });
});

describe("closed trades as results (PLAN.md 14.42)", () => {
  it("keeps closed trades with an exit and a net result, and drops the rest", () => {
    expect(
      closedTradeResults([
        { strategyId: "a", status: "CLOSED", exitTime: 5, netPnl: -10 },
        { strategyId: "b", status: "OPEN" },
        { strategyId: "c", status: "CLOSED", exitTime: 6 },
      ]),
    ).toEqual([{ strategyId: "a", exitTime: 5, netPnl: -10 }]);
  });
});
