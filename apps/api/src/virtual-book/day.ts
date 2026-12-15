import { istDayStart, parseHHMM, type Candle } from "@neelkanth/core";
import type { BlindWalkRow } from "../odds/blind-walk.js";
import { OddsRefusal } from "../odds/refusal.js";
import { gradeLevels, type Graded, type Levels } from "./grade.js";
import { lotsFor, netPnl, BOOK_OPTION_CHARGES } from "./money.js";
import {
  premiumPlan,
  type OptionContract,
  type PremiumPlan,
} from "./premium.js";
import type { BookSettings, Side } from "./settings.js";
import {
  chartReading,
  checkSignal,
  priorSession,
  type ChartReading,
  type SignalCheck,
} from "@neelkanth/strategies";
import { computeCharges } from "@neelkanth/broker";

const EPSILON = 1e-9;
const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Why a signal was, or was not, a money trade. */
export type MoneyDecision =
  | "TAKEN"
  | "RULE"
  | "NOT_TRADED_SIDE"
  | "NOT_ON_TIME"
  | "SIDE_BUSY"
  /** The day's loss limit was reached: the book is done for the day. */
  | "DAY_STOPPED"
  | "NO_PREMIUM"
  | "RISK_OVER_BUDGET"
  | "NO_CASH";

/** One side's plan at one candle, every check kept, passed or not. */
export interface BookSignal {
  date: string;
  candle: string;
  /** When it closed and the plan was set. */
  time: string;
  side: Side;
  entry: number;
  stop: number;
  t1: number;
  t2: number;
  t3: number;
  atr: number;
  odds: { targetFirst: number; replays: number; verdict: string };
  reading: ChartReading;
  check: SignalCheck;
  onTime: boolean;
  contract: string | null;
  premium: PremiumPlan | null;
  skip: null | "NO_CONTRACT" | "NO_PREMIUM_BAR" | "NO_LEVELS";
  /** What the index did with the plan, to the exit candle. */
  indexGrade: Graded;
  money: MoneyDecision;
}

export interface BookTrade {
  /** MONEY: the ₹40,000 book; SHADOW: every three-condition signal, one lot. */
  book: "MONEY" | "SHADOW";
  basis: "PREMIUM" | "INDEX";
  date: string;
  candle: string;
  side: Side;
  /** Both chart filters passed, whether or not they are switched on. */
  filtersPass: boolean;
  contract: string | null;
  lots: number;
  qty: number;
  entry: number;
  stop: number;
  t1: number;
  t2: number;
  t3: number;
  grade: Graded;
  /** The exit's move in R of the trade's own stop; null while open. */
  grossR: number | null;
  charges: number | null;
  /** Rupees after charges (PREMIUM only); null while open. */
  pnl: number | null;
  /** The money book's balance once this trade closed (MONEY, PREMIUM). */
  balanceAfter: number | null;
}

export interface BookDayInput {
  date: string;
  /** The blind walk's rows: each candle's plans and odds, set blind (17.10). */
  walk: { rows: readonly BlindWalkRow[] };
  /** The day's closed index bars, from the bell. */
  day: readonly Candle[];
  /** Index bars before the day: the previous session's levels. */
  earlier: readonly Candle[];
  basis: "PREMIUM" | "INDEX";
  chooseContract: (
    spot: number,
    side: Side,
    at: number,
  ) => OptionContract | null;
  /** The day's closed bars of a contract. */
  optionBars: (symbol: string) => readonly Candle[];
  /** Whether the candle's decision ran at its close, live; always true on a past day. */
  onTime: (candle: string) => boolean;
  settings: BookSettings;
  openingBalance: number;
}

export interface BookDayResult {
  signals: BookSignal[];
  trades: BookTrade[];
  closingBalance: number;
}

/**
 * One session of the virtual book (PLAN.md 17.11, design §6): every plan of
 * the walk checked, every three-condition signal shadowed with one lot, and
 * the money book's trades — one open per side, sized to the risk budget —
 * graded on the premium (or the index) to the exit candle's close.
 *
 * Pure: the same input gives the same day, so a live run recomputes the day
 * so far at every close and replaces its records.
 */
export function runBookDay(input: BookDayInput): BookDayResult {
  const { date, settings } = input;
  const prev = priorSession(input.earlier, date);
  if (prev === null)
    throw new OddsRefusal(
      `no session before ${date} in the research data: backfill it first`,
    );
  const dayStart = istDayStart(date);
  const exitTs = dayStart + parseHHMM(settings.exitCandle) * 60_000;
  const day = [...input.day].sort((a, b) => a.ts - b.ts);
  const rows = [...input.walk.rows].sort((a, b) => a.bar - b.bar);

  const signals: BookSignal[] = [];
  const shadow: BookTrade[] = [];
  const money: BookTrade[] = [];
  const pnlOf = (t: BookTrade): number => t.pnl ?? 0;

  for (const row of rows) {
    const candleTs = dayStart + parseHHMM(row.candle) * 60_000;
    // When the candle closed and its plans were set, whatever its size (17.15).
    const closeTs = dayStart + parseHHMM(row.time) * 60_000;
    const today = day.filter((b) => b.ts <= candleTs);
    const after = day.filter((b) => b.ts > candleTs);
    for (const side of ["CE", "PE"] as const) {
      const plan = side === "CE" ? row.ce : row.pe;
      const dir = side === "CE" ? 1 : -1;
      const risk = Math.abs(plan.entry - plan.stop);
      const index: Levels = {
        dir,
        entry: plan.entry,
        stop: plan.stop,
        t1: round2(plan.entry + dir * risk),
        t2: plan.target,
        t3: round2(plan.entry + dir * 3 * risk),
      };
      const reading = chartReading(prev, today, side, plan);
      const check = checkSignal(
        { candle: row.candle, atr: row.atr, plan, odds: plan.odds, reading },
        settings,
      );
      const onTime = input.onTime(row.candle);
      const signal: BookSignal = {
        date,
        candle: row.candle,
        time: row.time,
        side,
        entry: index.entry,
        stop: index.stop,
        t1: index.t1,
        t2: index.t2,
        t3: index.t3,
        atr: row.atr,
        odds: {
          targetFirst: plan.odds.targetFirst,
          replays: plan.odds.replays,
          verdict: plan.odds.verdict,
        },
        reading,
        check,
        onTime,
        contract: null,
        premium: null,
        skip: null,
        indexGrade: gradeLevels(index, after, exitTs),
        money: "RULE",
      };
      signals.push(signal);
      if (!check.three) continue;

      // The levels the trade is graded on: the premium's, or the index's.
      let levels: Levels = index;
      let bars: readonly Candle[] = after;
      let lotSize = 1;
      if (input.basis === "PREMIUM") {
        const contract = input.chooseContract(
          row.close,
          side,
          closeTs,
        );
        if (contract === null) {
          signal.skip = "NO_CONTRACT";
          signal.money = "NO_PREMIUM";
          continue;
        }
        signal.contract = contract.symbol;
        const own = [...input.optionBars(contract.symbol)].sort(
          (a, b) => a.ts - b.ts,
        );
        const entryBar = own.find((b) => b.ts === candleTs);
        if (entryBar === undefined) {
          signal.skip = "NO_PREMIUM_BAR";
          signal.money = "NO_PREMIUM";
          continue;
        }
        const premium = premiumPlan(
          contract,
          { spot: row.close, premium: entryBar.close, at: closeTs },
          { stop: index.stop, t1: index.t1, t2: index.t2, t3: index.t3 },
        );
        if (premium === null) {
          signal.skip = "NO_LEVELS";
          signal.money = "NO_PREMIUM";
          continue;
        }
        signal.premium = premium;
        levels = { dir: 1, ...premium };
        bars = own.filter((b) => b.ts > candleTs);
        lotSize = contract.lotSize;
      }

      const grade = gradeLevels(levels, bars, exitTs);
      const filtersPass =
        reading.cpr !== "WRONG_SIDE" &&
        reading.roomR >= settings.minRoomR - EPSILON;
      const trade = (book: BookTrade["book"], lots: number): BookTrade => {
        const qty = lots * lotSize;
        const exit = grade.exitPrice;
        const premium = input.basis === "PREMIUM";
        const charges =
          premium && exit !== null
            ? computeCharges(levels.entry, qty, "BUY", BOOK_OPTION_CHARGES) +
              computeCharges(exit, qty, "SELL", BOOK_OPTION_CHARGES)
            : null;
        return {
          book,
          basis: input.basis,
          date,
          candle: row.candle,
          side,
          filtersPass,
          contract: signal.contract,
          lots,
          qty,
          entry: levels.entry,
          stop: levels.stop,
          t1: levels.t1,
          t2: levels.t2,
          t3: levels.t3,
          grade,
          grossR:
            exit === null
              ? null
              : (levels.dir * (exit - levels.entry)) /
                Math.abs(levels.entry - levels.stop),
          charges,
          pnl:
            premium && exit !== null ? netPnl(levels.entry, exit, qty) : null,
          balanceAfter: null,
        };
      };
      shadow.push(trade("SHADOW", 1));

      // The money book.
      if (!check.all) continue;
      if (!settings.tradeSides.includes(side)) {
        signal.money = "NOT_TRADED_SIDE";
        continue;
      }
      if (!onTime) {
        signal.money = "NOT_ON_TIME";
        continue;
      }
      // A trade that exited inside this candle's bar or before has freed its side.
      const closed = (t: BookTrade): boolean =>
        t.grade.exitTs !== null && t.grade.exitTs <= candleTs;
      // The daily stop: losses count once they have closed, as a side frees.
      const losses = money.filter(
        (t) => closed(t) && (t.pnl ?? t.grossR ?? 0) < 0,
      ).length;
      if (settings.maxLossesPerDay > 0 && losses >= settings.maxLossesPerDay) {
        signal.money = "DAY_STOPPED";
        continue;
      }
      if (money.some((t) => t.side === side && !closed(t))) {
        signal.money = "SIDE_BUSY";
        continue;
      }
      let lots = 1;
      if (input.basis === "PREMIUM") {
        const realised =
          input.openingBalance +
          money.filter(closed).reduce((s, t) => s + pnlOf(t), 0);
        const tied = money
          .filter((t) => !closed(t))
          .reduce(
            (s, t) =>
              s +
              t.entry * t.qty +
              computeCharges(t.entry, t.qty, "BUY", BOOK_OPTION_CHARGES),
            0,
          );
        const sized = lotsFor({
          entry: levels.entry,
          stop: levels.stop,
          lotSize,
          riskBudget: settings.riskPerTrade,
          cash: realised - tied,
        });
        if (sized.reason !== null) {
          signal.money = sized.reason;
          continue;
        }
        lots = sized.lots;
      }
      signal.money = "TAKEN";
      money.push(trade("MONEY", lots));
    }
  }

  // The balance after each money trade, in the order they closed.
  let balance = input.openingBalance;
  if (input.basis === "PREMIUM")
    for (const t of [...money]
      .filter((x) => x.grade.exitTs !== null)
      .sort((a, b) => (a.grade.exitTs ?? 0) - (b.grade.exitTs ?? 0))) {
      balance += pnlOf(t);
      t.balanceAfter = balance;
    }
  return { signals, trades: [...money, ...shadow], closingBalance: balance };
}
