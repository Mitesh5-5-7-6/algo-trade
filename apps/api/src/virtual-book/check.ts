import { createHash } from "node:crypto";
import {
  canonicalJson,
  istDayStart,
  parseHHMM,
  type Candle,
  type Trade,
} from "@neelkanth/core";
import { judgeOutOfSample, type ValidationVerdict } from "../backtest/gate.js";
import { backtestMetrics, type BacktestMetrics } from "../backtest/metrics.js";
import {
  completeMonths,
  MIN_TRAINING_TRADES,
  planFolds,
  type FoldPlan,
} from "../backtest/walk-forward.js";
import type { BlindWalkRow } from "../odds/blind-walk.js";
import { OddsRefusal } from "../odds/refusal.js";
import { syntheticContract, syntheticOptionBars } from "./check-options.js";
import { runBookDay, type BookTrade } from "./day.js";
import type { OptionContract } from "./premium.js";
import {
  DEFAULT_BOOK_SETTINGS,
  type BookSettings,
  type Side,
} from "./settings.js";

/**
 * The virtual book's Phase 13 check (PLAN.md 17.13; design
 * docs/superpowers/specs/2026-12-08-virtual-book-check-design.md §4): the
 * book's own trades, walked forward over the stored months — a setting chosen
 * on three training months, run on the month after — and the test months
 * judged by Phase 13's own gate.
 */

export const CHECK_VERSION = "1";

/** Six settings around the approved one, which comes first (the baseline, and ties). */
export const CHECK_GRID: BookSettings[] = [0.3, 0.25, 0.35].flatMap(
  (minTargetOdds) =>
    [1.5, 1.25].map((maxStopAtr) => ({
      ...DEFAULT_BOOK_SETTINGS,
      tradeSides: ["CE", "PE"] as Side[],
      minTargetOdds,
      maxStopAtr,
    })),
);

export interface CheckCosts {
  /** Premium points lost on each fill, entry and exit. */
  slippagePoints: number;
  /** The charges multiplied by this: 1 normally, 1.5 stressed. */
  chargesFactor: number;
}

/** The money book's exited trades as Phase 13 Trades, net of charges and slippage. */
export function toPhase13Trades(
  trades: readonly BookTrade[],
  costs: CheckCosts,
): Trade[] {
  return trades.flatMap((t): Trade[] => {
    const { exitTs, exitPrice } = t.grade;
    if (t.book !== "MONEY" || exitTs === null || exitPrice === null) return [];
    const entryTime =
      istDayStart(t.date) + parseHHMM(t.candle) * 60_000 + 300_000;
    const grossPnl = (exitPrice - t.entry) * t.qty;
    const charges = (t.charges ?? 0) * costs.chargesFactor;
    const slippage = 2 * costs.slippagePoints * t.qty;
    const id = `${t.date}:${t.candle}:${t.side}`;
    return [
      {
        tradeId: id,
        strategyId: "virtual-book",
        symbol: t.contract ?? "NSE:NIFTY50-INDEX",
        side: "LONG",
        mode: "paper",
        entryOrderId: id,
        orderIds: [],
        entryTime,
        entryPrice: t.entry,
        quantity: t.qty,
        openQuantity: 0,
        exitTime: exitTs,
        exitPrice,
        status: "CLOSED",
        grossPnl,
        charges,
        slippage,
        netPnl: grossPnl - charges - slippage,
        openedAt: entryTime,
        closedAt: exitTs,
      },
    ];
  });
}

export interface CheckFold extends FoldPlan {
  /** The variant run on the test month; null when none had enough training trades. */
  chosen: number | null;
  trainTrades: number[];
  trainExpectancy: (number | null)[];
}

export interface CheckResult {
  checkVersion: string;
  folds: CheckFold[];
  outOfSample: {
    normal: BacktestMetrics;
    stressed: BacktestMetrics;
    baseline: BacktestMetrics;
  };
  bySide: Record<Side, BacktestMetrics>;
  /** The chosen variants' test trades, normal costs: for the month and day tables. */
  testTrades: Trade[];
  verdict: ValidationVerdict;
  fingerprint: string;
}

/**
 * Phase 13's walk-forward over the book: rolling folds of three complete
 * months' training and one month's test (`completeMonths`, `planFolds`); in
 * each, the variant with the highest training expectancy among those with
 * at least {@link MIN_TRAINING_TRADES} trades (ties: the earlier) runs on the
 * test month, normal and stressed, beside variant 0 (the baseline). The test
 * month never informs a choice.
 */
export function walkForwardBook(input: {
  sessions: readonly string[];
  tradesFor: (variant: number, date: string) => readonly BookTrade[];
  capital: number;
  slippagePoints: number;
  variants?: number;
}): CheckResult {
  const sessions = [...input.sessions].sort();
  const variants = input.variants ?? CHECK_GRID.length;
  const normal: CheckCosts = {
    slippagePoints: input.slippagePoints,
    chargesFactor: 1,
  };
  const stressed: CheckCosts = {
    slippagePoints: 2 * input.slippagePoints,
    chargesFactor: 1.5,
  };
  const within = (w: { fromDate: string; toDate: string }) =>
    sessions.filter((d) => d >= w.fromDate && d <= w.toDate);
  const booked = (variant: number, dates: readonly string[]): BookTrade[] =>
    dates.flatMap((d) => input.tradesFor(variant, d));
  const metrics = (trades: readonly Trade[], dates: readonly string[]) =>
    backtestMetrics(trades, {
      allocatedCapital: input.capital,
      sessions: dates,
      regimeAt: () => null,
    });

  const first = sessions[0] ?? "";
  const last = sessions.at(-1) ?? "";
  const folds: CheckFold[] = [];
  const pooled = {
    normal: [] as Trade[],
    stressed: [] as Trade[],
    baseline: [] as Trade[],
  };
  const sides: Record<Side, Trade[]> = { CE: [], PE: [] };
  const testDates: string[] = [];
  for (const plan of first === ""
    ? []
    : planFolds(completeMonths(first, last))) {
    const train = within(plan.train);
    const scored = Array.from({ length: variants }, (_, v) =>
      metrics(toPhase13Trades(booked(v, train), normal), train),
    );
    let chosen: number | null = null;
    for (const [v, m] of scored.entries()) {
      if (m.trades < MIN_TRAINING_TRADES || m.expectancy === null) continue;
      const best =
        chosen === null ? null : (scored[chosen]?.expectancy ?? null);
      if (best === null || m.expectancy > best) chosen = v;
    }
    const test = within(plan.test);
    testDates.push(...test);
    if (chosen !== null) {
      const picked = booked(chosen, test);
      pooled.normal.push(...toPhase13Trades(picked, normal));
      pooled.stressed.push(...toPhase13Trades(picked, stressed));
      for (const side of ["CE", "PE"] as const)
        sides[side].push(
          ...toPhase13Trades(
            picked.filter((t) => t.side === side),
            normal,
          ),
        );
    }
    pooled.baseline.push(...toPhase13Trades(booked(0, test), normal));
    folds.push({
      ...plan,
      chosen,
      trainTrades: scored.map((m) => m.trades),
      trainExpectancy: scored.map((m) => m.expectancy),
    });
  }

  const outOfSample = {
    normal: metrics(pooled.normal, testDates),
    stressed: metrics(pooled.stressed, testDates),
    baseline: metrics(pooled.baseline, testDates),
  };
  const fingerprint = createHash("sha256")
    .update(
      canonicalJson({
        checkVersion: CHECK_VERSION,
        capital: input.capital,
        slippagePoints: input.slippagePoints,
        chosen: folds.map((f) => [f.test.fromDate, f.chosen]),
        trades: pooled.normal.map((t) => [t.tradeId, t.netPnl]),
        baseline: pooled.baseline.map((t) => [t.tradeId, t.netPnl]),
      }),
    )
    .digest("hex");
  return {
    checkVersion: CHECK_VERSION,
    folds,
    outOfSample,
    bySide: {
      CE: metrics(sides.CE, testDates),
      PE: metrics(sides.PE, testDates),
    },
    testTrades: pooled.normal,
    verdict: judgeOutOfSample(outOfSample, fingerprint),
    fingerprint,
  };
}

/** One stored session with its blind walk, as the check reads it. */
export interface CheckSession {
  date: string;
  walk: { rows: BlindWalkRow[] };
  day: Candle[];
  earlier: Candle[];
}

/**
 * The book's money trades on each session with `settings`, on option bars
 * priced at `iv`: premium basis, every candle on time, the balance carried
 * from one session to the next. A session the book refuses is skipped and
 * named.
 */
export function bookTradesFor(
  sessions: readonly CheckSession[],
  settings: BookSettings,
  iv: number,
): { trades: Map<string, BookTrade[]>; skipped: string[] } {
  const known = new Set(sessions.map((s) => s.date));
  const trades = new Map<string, BookTrade[]>();
  const skipped: string[] = [];
  let balance = settings.capital;
  for (const s of [...sessions].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    const contracts = new Map<string, OptionContract>();
    const bars = new Map<string, Candle[]>();
    try {
      const result = runBookDay({
        date: s.date,
        walk: s.walk,
        day: s.day,
        earlier: s.earlier,
        basis: "PREMIUM",
        chooseContract: (spot, side, at) => {
          const c = syntheticContract(spot, side, at, settings, known);
          contracts.set(c.symbol, c);
          return c;
        },
        optionBars: (symbol) => {
          const contract = contracts.get(symbol);
          if (contract === undefined) return [];
          let own = bars.get(symbol);
          if (own === undefined) {
            own = syntheticOptionBars(contract, s.day, iv);
            bars.set(symbol, own);
          }
          return own;
        },
        onTime: () => true,
        settings,
        openingBalance: balance,
      });
      trades.set(
        s.date,
        result.trades.filter((t) => t.book === "MONEY"),
      );
      balance = result.closingBalance;
    } catch (error) {
      if (!(error instanceof OddsRefusal)) throw error;
      skipped.push(s.date);
    }
  }
  return { trades, skipped };
}
