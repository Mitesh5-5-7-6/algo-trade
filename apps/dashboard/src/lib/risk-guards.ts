import type { Expectancy } from "@neelkanth/core";

/**
 * Skill 4's panel on the P&L page (PLAN.md 14.42): the shapes `/risk/guards`
 * serves, and the words and colours the panel puts on them.
 */

/** One loss guard, as the API reports it. */
export interface GuardState {
  id: "dailyLoss" | "weeklyLoss" | "lossStreak";
  label: string;
  value: number;
  limit: number;
  tripped: boolean;
  effect: string;
}

export interface RiskGuardsReport {
  asOf: number;
  capital: number;
  guards: GuardState[];
  lossRoom: number;
  riskPerTrade: {
    equityPct: number;
    fnoPct: number;
    fnoBudget: number;
    heldTo: number;
  };
  windowDays: number;
  overall: Expectancy;
  strategies: Array<Expectancy & { strategyId: string }>;
}

/** Below this many trades a win rate is mostly noise. */
const MIN_TRADES = 30;

const pct = (x: number): string => `${String(Math.round(x * 100))}%`;

/** What a record says about its edge, in one line. */
export function edgeVerdict(e: Expectancy): {
  tone: "good" | "bad" | "muted";
  text: string;
} {
  if (e.trades < MIN_TRADES)
    return {
      tone: "muted",
      text: `${String(e.trades)} trades — too few to judge (${String(MIN_TRADES)} is the usual minimum)`,
    };
  if (e.expectancyR === null || e.breakEvenWinRate === null)
    return {
      tone: "muted",
      text: "no losing trade yet — expectancy cannot be read",
    };
  const words = `wins ${pct(e.winRate)} where ${pct(e.breakEvenWinRate)} breaks even`;
  return e.expectancyR > 0
    ? { tone: "good", text: `positive: ${words}` }
    : { tone: "bad", text: `negative: ${words}` };
}

/** Red once tripped, amber from three quarters of the limit. */
export function guardTone(g: GuardState): "bad" | "warn" | "ok" {
  if (g.tripped) return "bad";
  return g.value >= 0.75 * g.limit ? "warn" : "ok";
}
