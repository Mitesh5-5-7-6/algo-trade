import {
  expectancyOf,
  lossGuardLimits,
  recentLosses,
  strategyExpectancy,
  type ClosedTradeResult,
  type Expectancy,
  type RiskLimits,
} from "@neelkanth/core";

/** How far back the expectancy reads: recent enough to be today's strategies. */
export const EXPECTANCY_WINDOW_DAYS = 90;

/** One loss guard, where it stands and what tripping it does. */
export interface GuardState {
  id: "dailyLoss" | "weeklyLoss" | "lossStreak";
  label: string;
  value: number;
  limit: number;
  tripped: boolean;
  /** What happens to new entries while it is tripped. Exits are never blocked. */
  effect: string;
}

/** What the P&L page's risk panel shows (PLAN.md 14.42). */
export interface RiskGuardsReport {
  asOf: number;
  capital: number;
  guards: GuardState[];
  /** The most the next entry may lose at its stop: the day's and the week's room. */
  lossRoom: number;
  riskPerTrade: {
    equityPct: number;
    fnoPct: number;
    /** `fnoRiskPerTrade × capital`, before the loss room. */
    fnoBudget: number;
    /** The budget the Risk Engine sizes the next F&O entry with. */
    heldTo: number;
  };
  windowDays: number;
  overall: Expectancy;
  strategies: Array<Expectancy & { strategyId: string }>;
}

/**
 * Skill 4's numbers in one read (PLAN.md 14.42): the three loss guards as the
 * Risk Engine applies them, the budget the next entry is sized with, and each
 * strategy's expectancy. Pure — the route gathers the inputs.
 */
export function riskGuardsReport(input: {
  limits: RiskLimits;
  capital: number;
  /** Today's realized loss, the daily gate's own figure. */
  todayLoss: number;
  /** Closed trades of the expectancy window, which covers this week. */
  closed: readonly ClosedTradeResult[];
  /**
   * The closed trades the guards count, when not all of them: a risk book's
   * are the book's own (PLAN.md 14.48 D2). The expectancy reads every one.
   */
  guarded?: readonly ClosedTradeResult[];
  now: number;
}): RiskGuardsReport {
  const { limits, capital, todayLoss, closed, now } = input;
  const guard = lossGuardLimits(limits);
  const recent = recentLosses(input.guarded ?? closed, now);
  const lossRoom = Math.max(
    0,
    Math.min(
      limits.maxDailyLoss - todayLoss,
      guard.maxWeeklyLoss - recent.weekLoss,
    ),
  );
  const fnoRisk = limits.fnoRiskPerTrade ?? limits.riskPerTrade;
  const fnoBudget = fnoRisk * capital;
  return {
    asOf: now,
    capital,
    guards: [
      {
        id: "dailyLoss",
        label: "Today's loss",
        value: todayLoss,
        limit: limits.maxDailyLoss,
        tripped: todayLoss >= limits.maxDailyLoss,
        effect: "no new entries today",
      },
      {
        id: "weeklyLoss",
        label: "This week's loss",
        value: recent.weekLoss,
        limit: guard.maxWeeklyLoss,
        tripped: recent.weekLoss >= guard.maxWeeklyLoss,
        effect: "no new entries until Monday",
      },
      {
        id: "lossStreak",
        label: "Losses in a row today",
        value: recent.streak,
        limit: guard.maxLossStreak,
        tripped: recent.streak >= guard.maxLossStreak,
        effect: "new entries paused for the rest of the session",
      },
    ],
    lossRoom,
    riskPerTrade: {
      equityPct: limits.riskPerTrade * 100,
      fnoPct: fnoRisk * 100,
      fnoBudget,
      heldTo: Math.min(fnoBudget, lossRoom),
    },
    windowDays: EXPECTANCY_WINDOW_DAYS,
    overall: expectancyOf(closed),
    strategies: strategyExpectancy(closed),
  };
}
