import { IST_OFFSET_MS, startOfDayIST } from "./calendar.js";

/**
 * Skill 4's loss guards and expectancy (PLAN.md 14.42).
 *
 * Two guards stop new entries once losing has gone far enough — a pause for
 * the rest of the session after a run of losses, and a cap on the week's loss
 * — and one set of numbers says whether a strategy's record could pay at all:
 * win rate W, payoff R (average win ÷ average loss), expectancy
 * E = W×R − (1 − W) in R a trade, and the break-even win rate 1 ÷ (1 + R).
 *
 * Pure: the live runtime, the replay harness and the dashboard's endpoint all
 * read the same arithmetic, so a replay of a day pauses where paper did.
 */

const DAY_MS = 86_400_000;

/** Losses in a row, in one session, before new entries pause. */
export const DEFAULT_MAX_LOSS_STREAK = 3;
/** The weekly cap, as a multiple of the daily loss limit. */
export const WEEKLY_LOSS_MULTIPLE = 2;

/** A closed trade, as much of it as the guards read. */
export interface ClosedTradeResult {
  strategyId: string;
  exitTime: number;
  /** After charges: the money the trade actually made or lost. */
  netPnl: number;
}

/**
 * The closed trades of a record, as results. A trade's exit and net figures
 * are optional in its schema (absent while open), so this is where the
 * runtime, the replay and the dashboard's endpoint all drop the open ones.
 */
export function closedTradeResults(
  trades: ReadonlyArray<{
    strategyId: string;
    status: string;
    exitTime?: number | undefined;
    netPnl?: number | undefined;
  }>,
): ClosedTradeResult[] {
  const out: ClosedTradeResult[] = [];
  for (const t of trades)
    if (
      t.status === "CLOSED" &&
      t.exitTime !== undefined &&
      t.netPnl !== undefined
    )
      out.push({
        strategyId: t.strategyId,
        exitTime: t.exitTime,
        netPnl: t.netPnl,
      });
  return out;
}

/** Epoch ms of Monday 00:00 IST for the instant's trading week. */
export function startOfWeekIST(now: number): number {
  const day = startOfDayIST(now);
  // 1970-01-01 was a Thursday, so IST day numbers shift by 3 to make Monday 0.
  const dayNumber = Math.floor((day + IST_OFFSET_MS) / DAY_MS);
  const sinceMonday = (dayNumber + 3) % 7;
  return day - sinceMonday * DAY_MS;
}

export interface RecentLosses {
  /** Losing trades in a row, closed today, counted back from the newest. */
  streak: number;
  /** This week's net loss, Monday IST to now, as a positive figure; 0 when up. */
  weekLoss: number;
}

/**
 * Today's losing streak and this week's loss, from closed trades.
 *
 * The streak is the session's: a new day starts at zero, as the pause lasts
 * "for the rest of the session". A breakeven trade ends it — it is not a loss.
 */
export function recentLosses(
  trades: readonly Pick<ClosedTradeResult, "exitTime" | "netPnl">[],
  now: number,
): RecentLosses {
  const today = startOfDayIST(now);
  const weekStart = startOfWeekIST(now);
  const ordered = [...trades]
    .filter((t) => t.exitTime <= now)
    .sort((a, b) => a.exitTime - b.exitTime);

  let streak = 0;
  for (const t of ordered.filter((x) => x.exitTime >= today).reverse()) {
    if (t.netPnl >= 0) break;
    streak += 1;
  }
  const weekNet = ordered
    .filter((t) => t.exitTime >= weekStart)
    .reduce((sum, t) => sum + t.netPnl, 0);
  return { streak, weekLoss: Math.max(0, -weekNet) };
}

/** The two guards' limits, with skill 4's defaults where none is configured. */
export function lossGuardLimits(limits: {
  maxDailyLoss: number;
  maxLossStreak?: number | undefined;
  maxWeeklyLoss?: number | undefined;
}): { maxLossStreak: number; maxWeeklyLoss: number } {
  return {
    maxLossStreak: limits.maxLossStreak ?? DEFAULT_MAX_LOSS_STREAK,
    maxWeeklyLoss:
      limits.maxWeeklyLoss ?? WEEKLY_LOSS_MULTIPLE * limits.maxDailyLoss,
  };
}

/** What a record of closed trades says about its edge. */
export interface Expectancy {
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  /** Average winning trade, ₹; 0 with no wins. */
  avgWin: number;
  /** Average losing trade as a positive ₹ figure; 0 with no losses. */
  avgLoss: number;
  /** R = average win ÷ average loss; null until something has lost. */
  payoff: number | null;
  /** E = W×R − (1 − W), in R a trade; null when R is. */
  expectancyR: number | null;
  /** Average net result a trade, ₹. */
  perTrade: number;
  /** 1 ÷ (1 + R): the win rate at which this payoff breaks even. */
  breakEvenWinRate: number | null;
  totalPnl: number;
  /** Losses in a row at the end of the record. */
  currentLosingStreak: number;
  longestLosingStreak: number;
  /** Worst fall of the running total from its high, starting from zero, ₹. */
  maxDrawdown: number;
}

/** Expectancy of one record of closed trades, read in the order they closed. */
export function expectancyOf(
  trades: readonly Pick<ClosedTradeResult, "exitTime" | "netPnl">[],
): Expectancy {
  const ordered = [...trades].sort((a, b) => a.exitTime - b.exitTime);
  const wins = ordered.filter((t) => t.netPnl > 0).map((t) => t.netPnl);
  const losses = ordered.filter((t) => t.netPnl < 0).map((t) => -t.netPnl);
  const mean = (xs: number[]): number =>
    xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
  const n = ordered.length;
  const winRate = n === 0 ? 0 : wins.length / n;
  const avgWin = mean(wins);
  const avgLoss = mean(losses);
  const payoff = avgLoss > 0 ? avgWin / avgLoss : null;
  const totalPnl = ordered.reduce((sum, t) => sum + t.netPnl, 0);

  let run = 0;
  let longest = 0;
  let total = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const t of ordered) {
    run = t.netPnl < 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
    total += t.netPnl;
    peak = Math.max(peak, total);
    maxDrawdown = Math.max(maxDrawdown, peak - total);
  }

  return {
    trades: n,
    wins: wins.length,
    losses: losses.length,
    winRate,
    avgWin,
    avgLoss,
    payoff,
    expectancyR: payoff === null ? null : winRate * payoff - (1 - winRate),
    perTrade: n === 0 ? 0 : totalPnl / n,
    breakEvenWinRate: payoff === null ? null : 1 / (1 + payoff),
    totalPnl,
    currentLosingStreak: run,
    longestLosingStreak: longest,
    maxDrawdown,
  };
}

/** Expectancy for each strategy, in strategy-id order. */
export function strategyExpectancy(
  trades: readonly ClosedTradeResult[],
): Array<Expectancy & { strategyId: string }> {
  const byStrategy = new Map<string, ClosedTradeResult[]>();
  for (const t of trades) {
    const list = byStrategy.get(t.strategyId) ?? [];
    list.push(t);
    byStrategy.set(t.strategyId, list);
  }
  return [...byStrategy.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([strategyId, list]) => ({ strategyId, ...expectancyOf(list) }));
}
