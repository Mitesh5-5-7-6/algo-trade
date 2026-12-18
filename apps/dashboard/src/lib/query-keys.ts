/**
 * TanStack Query keys — the single cache the two channels fill (plan/06 §5).
 * REST fetches seed each entry; socket events invalidate the right ones (see
 * event-map), so a component reads from one place regardless of source.
 */
export const qk = {
  positions: ["positions"] as const,
  orders: ["orders"] as const,
  ordersRange: (from: string, to: string) => ["orders", from, to] as const,
  activity: ["activity"] as const,
  strategies: ["strategies"] as const,
  strategyStats: ["strategies", "stats"] as const,
  strategyTypes: ["strategyTypes"] as const,
  settings: ["settings"] as const,
  pnl: ["pnl"] as const,
  // Deliberately NOT nested under "pnl": PNL_UPDATED invalidates qk.pnl on
  // every throttled tick, but the curve gains one point a minute — it refetches
  // on its own interval instead of riding that cascade.
  pnlCurve: ["pnlCurve"] as const,
  // Skill 4's guards (PLAN.md 14.42): refetched on its own interval, like
  // the curve — a closed trade moves it, a tick does not.
  riskGuards: ["risk", "guards"] as const,
  controlStatus: ["control", "status"] as const,
  // Research data, not trading state: no socket event invalidates it.
  oddsCoverage: ["research", "odds", "coverage"] as const,
  scanCoverage: ["research", "scan", "coverage"] as const,
  // The News page and the event banner (PLAN.md 20.12), polled each minute.
  events: ["research", "events"] as const,
  marketNews: ["research", "news"] as const,
  // Finished days' predicted candles (PLAN.md 17.20): kept once, never changed.
  predictions: (symbol: string) => ["research", "predictions", symbol] as const,
  predictionDay: (symbol: string, date: string) =>
    ["research", "predictions", symbol, date] as const,
  predictionLive: (symbol: string) =>
    ["research", "predictions", symbol, "live"] as const,
  tradeCards: ["trade-cards"] as const,
  preMarket: ["pre-market"] as const,
  chart: (symbol: string) => ["chart", symbol] as const,
  straddle: (underlying: string) => ["straddle", underlying] as const,
  lessons: ["lessons"] as const,
};

export type QueryKey = Exclude<
  (typeof qk)[keyof typeof qk],
  (...args: never[]) => readonly unknown[]
>;
