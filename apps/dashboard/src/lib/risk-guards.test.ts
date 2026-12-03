import { describe, expect, it } from "vitest";
import type { Expectancy } from "@neelkanth/core";
import { edgeVerdict, guardTone, type GuardState } from "./risk-guards";

const record = (over: Partial<Expectancy>): Expectancy => ({
  trades: 40,
  wins: 16,
  losses: 24,
  winRate: 0.4,
  avgWin: 300,
  avgLoss: 100,
  payoff: 3,
  expectancyR: 0.6,
  perTrade: 60,
  breakEvenWinRate: 0.25,
  totalPnl: 2400,
  currentLosingStreak: 0,
  longestLosingStreak: 4,
  maxDrawdown: 900,
  ...over,
});

describe("a strategy's edge in words (PLAN.md 14.42)", () => {
  it("will not judge fewer than 30 trades", () => {
    expect(edgeVerdict(record({ trades: 10 }))).toEqual({
      tone: "muted",
      text: "10 trades — too few to judge (30 is the usual minimum)",
    });
  });

  it("calls a win rate above break-even positive", () => {
    expect(edgeVerdict(record({}))).toEqual({
      tone: "good",
      text: "positive: wins 40% where 25% breaks even",
    });
  });

  it("calls one below it negative", () => {
    expect(
      edgeVerdict(
        record({
          winRate: 0.31,
          payoff: 1.4,
          expectancyR: -0.256,
          breakEvenWinRate: 1 / 2.4,
        }),
      ),
    ).toEqual({
      tone: "bad",
      text: "negative: wins 31% where 42% breaks even",
    });
  });

  it("says why it cannot read a record with no losses", () => {
    expect(
      edgeVerdict(
        record({ payoff: null, expectancyR: null, breakEvenWinRate: null }),
      ).text,
    ).toBe("no losing trade yet — expectancy cannot be read");
  });
});

describe("a guard's colour (PLAN.md 14.42)", () => {
  const g = (value: number, tripped = false): GuardState => ({
    id: "dailyLoss",
    label: "Today's loss",
    value,
    limit: 6000,
    tripped,
    effect: "no new entries today",
  });

  it("is red once tripped, amber from three quarters of the way, plain before", () => {
    expect(guardTone(g(6000, true))).toBe("bad");
    expect(guardTone(g(4500))).toBe("warn");
    expect(guardTone(g(4499))).toBe("ok");
  });
});
