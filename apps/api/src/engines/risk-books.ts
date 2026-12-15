import type {
  ClosedTradeResult,
  Position,
  RiskBookState,
  StrategyConfig,
} from "@neelkanth/core";

/**
 * Which strategies are in which risk book (PLAN.md 14.48 D2), and the two
 * sides of the line a book draws: the book's own state, and everything else
 * — what the global guards and the 16's capital are read from.
 */

/** strategyId → the book it is held to. */
export type BookMembers = ReadonlyMap<string, string>;

export function bookMembers(
  configs: Iterable<Pick<StrategyConfig, "strategyId" | "riskBook">>,
): Map<string, string> {
  const members = new Map<string, string>();
  for (const c of configs)
    if (c.riskBook !== undefined) members.set(c.strategyId, c.riskBook);
  return members;
}

/** What is not any book's: the global envelope's own. */
export function outsideBooks<T extends { strategyId: string }>(
  items: readonly T[],
  members: BookMembers,
): T[] {
  return members.size === 0
    ? [...items]
    : items.filter((item) => !members.has(item.strategyId));
}

/** The books' realized P&L, after charges, from their trades closed since `since`. */
export function booksRealized(
  closed: readonly ClosedTradeResult[],
  members: BookMembers,
  since: number,
): number {
  return closed
    .filter((t) => members.has(t.strategyId) && t.exitTime >= since)
    .reduce((sum, t) => sum + t.netPnl, 0);
}

/**
 * One book's state for the Risk Engine: the signal's strategy's open
 * positions, what the book's open positions cost, and today's closed trades
 * — the realized P&L and how many lost.
 */
export function bookStateOf(input: {
  book: string;
  strategyId: string;
  members: BookMembers;
  openPositions: readonly Position[];
  /** Closed trades since the start of the IST day. */
  closedToday: readonly ClosedTradeResult[];
}): RiskBookState {
  const inBook = (strategyId: string) =>
    input.members.get(strategyId) === input.book;
  const open = input.openPositions.filter((p) => inBook(p.strategyId));
  const closed = input.closedToday.filter((t) => inBook(t.strategyId));
  return {
    strategyOpenPositions: open.filter(
      (p) => p.strategyId === input.strategyId,
    ).length,
    investedValue: open.reduce((sum, p) => sum + p.qty * p.avgEntryPrice, 0),
    realizedToday: closed.reduce((sum, t) => sum + t.netPnl, 0),
    losingTradesToday: closed.filter((t) => t.netPnl < 0).length,
  };
}
