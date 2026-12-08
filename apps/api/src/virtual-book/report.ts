import type { BookTrade } from "./day.js";
import type { Side } from "./settings.js";

/** One line of the T1 / T2 / T3 table: counts; the printer turns them into shares. */
export interface BookTableRow {
  book: "MONEY" | "SHADOW";
  side: Side;
  /** The shadow split by the two chart filters; the money book is ALL. */
  filters: "ALL" | "PASS" | "FAIL";
  trades: number;
  t1: number;
  t2: number;
  t3: number;
  stop: number;
  /** Ended at the exit candle with neither level. */
  close: number;
  open: number;
  /** Mean R of the trades that have exited; null when none has. */
  avgR: number | null;
  /** Rupees after charges, summed; null on the index basis or with none closed. */
  pnl: number | null;
}

/**
 * The table the operator asked for (2026-12-07: "show T1 hit, T2 hit, T3 hit
 * for both CE and PE"): the money book by side, and the shadow by side, all
 * and split by whether both chart filters passed.
 */
export function bookTable(trades: readonly BookTrade[]): BookTableRow[] {
  const line = (
    book: BookTableRow["book"],
    side: Side,
    filters: BookTableRow["filters"],
  ): BookTableRow => {
    const xs = trades.filter(
      (t) =>
        t.book === book &&
        t.side === side &&
        (filters === "ALL" || t.filtersPass === (filters === "PASS")),
    );
    const rs = xs.flatMap((t) => (t.grossR === null ? [] : [t.grossR]));
    const pnls = xs.flatMap((t) => (t.pnl === null ? [] : [t.pnl]));
    const count = (kind: BookTrade["grade"]["kind"]): number =>
      xs.filter((t) => t.grade.kind === kind).length;
    return {
      book,
      side,
      filters,
      trades: xs.length,
      t1: xs.filter((t) => t.grade.t1).length,
      t2: count("T2"),
      t3: xs.filter((t) => t.grade.t3).length,
      stop: count("STOP"),
      close: count("CLOSE"),
      open: count("OPEN"),
      avgR: rs.length === 0 ? null : rs.reduce((s, r) => s + r, 0) / rs.length,
      pnl: pnls.length === 0 ? null : pnls.reduce((s, p) => s + p, 0),
    };
  };
  const sides: Side[] = ["CE", "PE"];
  return [
    ...sides.map((side) => line("MONEY", side, "ALL")),
    ...sides.flatMap((side) =>
      (["ALL", "PASS", "FAIL"] as const).map((f) => line("SHADOW", side, f)),
    ),
  ];
}
