import type { BookTrade } from "./day.js";
import type { Timeframe } from "./timeframe.js";

/** One timeframe's book over the compared days. */
export interface TimeframeBook {
  timeframe: Timeframe;
  openingBalance: number;
  closingBalance: number;
  trades: readonly BookTrade[];
}

export interface ComparisonInput {
  from: string;
  to: string;
  books: readonly TimeframeBook[];
}

const rupees = (n: number): string =>
  `${n < 0 ? "−" : ""}₹${Math.abs(Math.round(n)).toLocaleString("en-IN")}`;
const pct = (n: number, of: number): string =>
  of === 0 ? "—" : `${String(Math.round((100 * n) / of))}%`;
const signedR = (r: number | null): string =>
  r === null ? "—" : `${r < 0 ? "−" : "+"}${Math.abs(r).toFixed(2)}`;
const money = (t: BookTrade): number => t.pnl ?? 0;
const closed = (t: BookTrade): boolean =>
  t.grade.kind !== "OPEN" && (t.pnl !== null || t.grossR !== null);
const result = (t: BookTrade): number => t.pnl ?? t.grossR ?? 0;

/**
 * The timeframes side by side (PLAN.md 17.15, operator 2026-12-09: "which
 * timeframe gives best result"): each one's money book, its shadow by side
 * with the T1 / T2 / T3 shares, and which is ahead — with how many days
 * stand behind that, since a day or two cannot settle it.
 */
export function renderComparison(input: ComparisonInput): string {
  const dates = new Set(input.books.flatMap((b) => b.trades.map((t) => t.date)));
  const days = Math.max(dates.size, input.from === input.to ? 1 : 0);
  const out: string[] = [];
  out.push(
    `# Which timeframe — ${input.from === input.to ? input.from : `${input.from} to ${input.to}`}`,
    "",
  );
  out.push(
    `${String(days)} day${days === 1 ? "" : "s"} of trading behind these numbers: too few to settle which timeframe is best; read them as a running score.`,
    "",
  );

  out.push(
    "## Money book (₹40,000 each, both chart filters, one trade per side at a time)",
    "",
    "| Timeframe | Trades | Won | Lost | P&L | Balance |",
    "| --- | --- | --- | --- | --- | --- |",
  );
  const moneyTotals = input.books.map((b) => {
    const xs = b.trades.filter((t) => t.book === "MONEY");
    const total = xs.reduce((s, t) => s + money(t), 0);
    out.push(
      `| ${b.timeframe} | ${String(xs.length)} | ${String(xs.filter((t) => closed(t) && result(t) > 0).length)} | ${String(xs.filter((t) => closed(t) && result(t) < 0).length)} | ${rupees(total)} | ${rupees(b.closingBalance)} |`,
    );
    return { timeframe: b.timeframe, trades: xs.length, total };
  });
  out.push("");

  out.push(
    "## Shadow book (every three-condition signal, one lot)",
    "",
    "| Timeframe | Side | Signals | T1 | T2 | T3 | Stop | avg R | P&L |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  const shadowTotals = input.books.map((b) => {
    const all = b.trades.filter((t) => t.book === "SHADOW");
    for (const side of ["CE", "PE"] as const) {
      const xs = all.filter((t) => t.side === side);
      if (xs.length === 0) continue;
      const rs = xs.flatMap((t) => (t.grossR === null ? [] : [t.grossR]));
      out.push(
        `| ${b.timeframe} | ${side} | ${String(xs.length)} | ${pct(xs.filter((t) => t.grade.t1).length, xs.length)} | ${pct(xs.filter((t) => t.grade.kind === "T2").length, xs.length)} | ${pct(xs.filter((t) => t.grade.t3).length, xs.length)} | ${pct(xs.filter((t) => t.grade.kind === "STOP").length, xs.length)} | ${signedR(rs.length === 0 ? null : rs.reduce((s, r) => s + r, 0) / rs.length)} | ${rupees(xs.reduce((s, t) => s + money(t), 0))} |`,
      );
    }
    return {
      timeframe: b.timeframe,
      trades: all.length,
      total: all.reduce((s, t) => s + money(t), 0),
    };
  });
  out.push("");

  const ahead = (xs: { timeframe: string; trades: number; total: number }[]) => {
    const live = xs.filter((x) => x.trades > 0);
    if (live.length === 0) return "none yet";
    const best = live.reduce((m, x) => (x.total > m.total ? x : m));
    return `**${best.timeframe}** (${rupees(best.total)})`;
  };
  out.push(`Money book ahead: ${ahead(moneyTotals)}`, "");
  out.push(`Shadow ahead (every signal, one lot): ${ahead(shadowTotals)}`, "");
  return out.join("\n");
}
