/**
 * Which option contracts a live run fetches again at a candle's close
 * (PLAN.md 17.15). FYERS's Standard plan allows 5,000 history requests a
 * day; fetching every contract the day has named, at every close, spent them
 * by 14:43 on 2026-12-10 with four timeframes running, and every candle
 * after went undecided.
 *
 * Bars already fetched never change, so a contract needs fetching only when
 * new bars can matter: the decided candle names it (its entry bar is the
 * newest), it was never fetched (a restart), or a trade on it — money or
 * shadow — has not exited. A finished trade's contract, or one an earlier
 * plan named that became no trade, keeps the bars it has.
 */
export interface RefreshInput {
  signals: readonly { candle: string; contract: string | null }[];
  trades: readonly { contract: string | null; grade: { exitTs: number | null } }[];
}

export function contractsToRefresh(
  day: RefreshInput,
  candle: string,
  fetched: { has(symbol: string): boolean },
): Set<string> {
  const out = new Set<string>();
  for (const s of day.signals) {
    if (s.contract === null) continue;
    if (s.candle === candle || !fetched.has(s.contract)) out.add(s.contract);
  }
  for (const t of day.trades) {
    if (t.contract !== null && t.grade.exitTs === null) out.add(t.contract);
  }
  return out;
}
