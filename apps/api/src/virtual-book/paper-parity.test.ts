import { describe, expect, it } from "vitest";
import {
  istDayStart,
  SignalSchema,
  type Candle,
  type MarketContext,
  type SetupOddsAnswer,
} from "@neelkanth/core";
import {
  createStrategyRegistry,
  DEFAULT_PLAN_RULE,
  planLevelsAt,
  type BookSide,
  type PlanLevels,
} from "@neelkanth/strategies";
import type { BlindWalkRow, BlindWalkSide } from "../odds/blind-walk.js";
import { confluenceDay } from "./confluence.js";
import { runBookDay, type BookSignal } from "./day.js";
import { compareDecisions, paperDecisionOf } from "./paper-compare.js";
import { DEFAULT_BOOK_SETTINGS } from "./settings.js";

/**
 * The paper strategy decides as the PC run does (PLAN.md 14.48, design D1,
 * D6): on the same bars and the same odds, every candle the PC run's rule
 * passes (`check.all`) the strategy buys, and no other — and with
 * `buyRule: CONFLUENCE`, exactly the candles 17.17's confluence buys.
 */

const SYMBOL = "NSE:NIFTY50-INDEX";
const DATE = "2026-12-07";
const PREV = "2026-12-04";
const PREV2 = "2026-12-03";
const BARS = 75;

const at = (date: string, i: number): number =>
  istDayStart(date) + (555 + 5 * i) * 60_000;

/** Straight legs: from `from`, each leg to its price over its bars. */
function path(from: number, legs: ReadonlyArray<[bars: number, to: number]>) {
  const closes = [from];
  for (const [n, to] of legs) {
    const start = closes.at(-1) ?? from;
    for (let i = 1; i <= n; i += 1) closes.push(start + ((to - start) * i) / n);
  }
  return closes;
}

function session(date: string, closes: readonly number[]): Candle[] {
  return closes.slice(0, BARS).map((c, i) => {
    const o = i === 0 ? c : (closes[i - 1] ?? c);
    // Wicks that vary, so the ATR and the swings are not one number.
    const wick = 2 + ((i * 7) % 5);
    return {
      symbol: SYMBOL,
      interval: "5m",
      source: "IMPORTED_DATA",
      open: Math.round(o * 100) / 100,
      high: Math.round((Math.max(o, c) + wick) * 100) / 100,
      low: Math.round((Math.min(o, c) - wick) * 100) / 100,
      close: Math.round(c * 100) / 100,
      volume: 0,
      ts: at(date, i),
    };
  });
}

/** Legs of 3–6 bars, up and down, so plans pass and fail on both sides. */
function legs(from: number, seed: number): number[] {
  const out: [number, number][] = [];
  let level = from;
  for (let i = 0; out.reduce((n, [b]) => n + b, 0) < BARS; i += 1) {
    const bars = 3 + ((seed + i * 5) % 4);
    const move = (((seed * 13 + i * 29) % 11) - 5) * 9;
    level += move === 0 ? 12 : move;
    out.push([bars, level]);
  }
  return path(from, out);
}

const earlier = [
  ...session(PREV2, legs(24_800, 3)),
  ...session(PREV, legs(24_900, 7)),
];
const day = session(DATE, legs(24_950, 11));

/** A deterministic answer per candle and side, some above 30 %, some below. */
function oddsAt(bar: number, side: BookSide) {
  const targetFirst = 2_000 + (((bar * 37 + (side === "CE" ? 0 : 11)) % 30) * 100);
  return {
    replays: 10_000,
    targetFirst,
    stopFirst: 10_000 - targetFirst,
    neither: 0,
    verdict: "NEAR_BREAK_EVEN" as const,
    fingerprint: `fp_${String(bar)}_${side}`,
  };
}

const clock = (ts: number): string =>
  new Date(ts + 19_800_000).toISOString().slice(11, 16);

/** The walk's rows as the PC run sets them: every candle with a bar after it. */
function walkRows(): BlindWalkRow[] {
  const rows: BlindWalkRow[] = [];
  for (let k = 0; k < BARS - 1; k += 1) {
    const known = day.slice(0, k + 1);
    const plans = planLevelsAt(earlier, known, DEFAULT_PLAN_RULE);
    if (!plans.ok) continue;
    const side = (s: BookSide, levels: PlanLevels): BlindWalkSide => {
      const o = oddsAt(k, s);
      return {
        side: s === "CE" ? "LONG" : "SHORT",
        ...levels,
        odds: { ...o, breakEven: 1 / 3, edgePoints: 0 },
        outcome: { kind: "OPEN", after: clock(day[k]?.ts ?? 0) },
      };
    };
    rows.push({
      bar: k,
      candle: clock(at(DATE, k)),
      time: clock(at(DATE, k + 1)),
      close: day[k]?.close ?? 0,
      atr: plans.atr,
      ce: side("CE", plans.ce),
      pe: side("PE", plans.pe),
    });
  }
  return rows;
}

const pcSignals = (): BookSignal[] =>
  runBookDay({
    date: DATE,
    walk: { rows: walkRows() },
    day,
    earlier,
    basis: "INDEX",
    chooseContract: () => null,
    optionBars: () => [],
    onTime: () => true,
    settings: { ...DEFAULT_BOOK_SETTINGS, tradeSides: ["CE", "PE"] },
    openingBalance: DEFAULT_BOOK_SETTINGS.capital,
  }).signals;

/** The strategy's verdict on one PC signal's candle, from the runner's window. */
function decide(signal: BookSignal, params: Record<string, unknown> = {}) {
  const k = day.findIndex((b) => clock(b.ts) === signal.candle);
  const candle = day[k];
  if (candle === undefined) throw new Error("no bar for the candle");
  const strategy = createStrategyRegistry().instantiate(
    "VIRTUAL_BOOK",
    { side: signal.side, ...params },
    SYMBOL,
  );
  const window = [...earlier, ...day.slice(0, k + 1)].slice(
    -(strategy.contextBars() ?? 0),
  );
  const base: MarketContext = {
    symbol: SYMBOL,
    interval: "5m",
    candle,
    candles: window,
    indicators: {},
    session: { phase: "open", minutesSinceOpen: 5 * k + 5, sessionOpenTs: at(DATE, 0) },
    position: null,
    sentiment: 0,
  };
  const [plan] = strategy.oddsPlans(base);
  const odds: Record<string, SetupOddsAnswer> = {};
  if (plan !== undefined)
    odds[plan.key] = {
      question: { ...plan, symbol: SYMBOL, date: DATE, time: signal.time },
      odds: oddsAt(k, signal.side),
    };
  return { plan, verdict: strategy.analyze({ ...base, setupOdds: odds }) };
}

describe("the paper strategy against the PC run (PLAN.md 14.48)", () => {
  const signals = pcSignals();
  const early = signals.filter((s) => s.check.early);

  it("has candles the rule passes and candles it fails, on both sides", () => {
    for (const side of ["CE", "PE"] as const) {
      const mine = early.filter((s) => s.side === side);
      expect(mine.some((s) => s.check.all)).toBe(true);
      expect(mine.some((s) => !s.check.all)).toBe(true);
    }
    // The filters decide some: three conditions passed, a filter failed.
    expect(early.some((s) => s.check.three && !s.check.all)).toBe(true);
    // And the confluence buys some three-condition candles and not others.
    const decisions = confluenceDay({
      date: DATE,
      signals: early,
      day,
      earlier,
      minRoomR: DEFAULT_BOOK_SETTINGS.minRoomR,
    }).map((r) => r.confluence.decision);
    expect(decisions.some((d) => d.startsWith("BUY_"))).toBe(true);
    expect(decisions.some((d) => d === "WAIT" || d === "CONFLICT")).toBe(true);
  });

  it("asks the odds of the PC run's plan, and buys exactly where its rule passes", () => {
    for (const s of early) {
      const { plan, verdict } = decide(s);
      expect(plan).toMatchObject({ entry: s.entry, stop: s.stop, target: s.t2 });
      expect(verdict.side !== "HOLD").toBe(s.check.all);
      expect(verdict.detail?.["check"]).toEqual(s.check);
      expect(verdict.detail?.["levels"]).toEqual({
        entry: s.entry,
        stop: s.stop,
        t1: s.t1,
        t2: s.t2,
        t3: s.t3,
      });
      if (s.check.all) {
        expect(verdict.side).toBe(s.side === "CE" ? "BUY" : "SELL");
        // The levels the PC run carries onto the premium (`premiumPlan`).
        expect(verdict.underlyingLevels).toEqual({
          stop: s.stop,
          target: s.t2,
          marks: [s.t1, s.t3],
        });
      }
    }
  });

  it("asks nothing and buys nothing from the last candle on", () => {
    const late = signals.filter((s) => !s.check.early);
    expect(late.length).toBeGreaterThan(0);
    for (const s of late) {
      const { plan, verdict } = decide(s);
      expect(plan).toBeUndefined();
      expect(verdict.side).toBe("HOLD");
    }
  });

  /**
   * 14.48.7's check, on a day where both read the same bars and odds: every
   * candle and side the same. Built from the verdicts as the runner keeps
   * them, so the comparison reads the stored shape, not the verdict's.
   */
  it("is found the same, candle by candle, by the acceptance's comparison", () => {
    const stored = signals.map((s, i) => {
      const { verdict } = decide(s);
      return paperDecisionOf(
        SignalSchema.parse({
          signalId: `sig_${String(i)}`,
          strategyId: `str_book_${s.side}`,
          symbol: SYMBOL,
          side: verdict.side,
          confidence: verdict.confidence,
          reason: verdict.reason,
          ...(verdict.detail === undefined ? {} : { detail: verdict.detail }),
          contextSnapshot: { price: 1, indicators: {}, session: "open", sentiment: 0 },
          ts: at(DATE, day.findIndex((b) => clock(b.ts) === s.candle)),
        }),
        s.side,
      );
    });
    const { counts } = compareDecisions(signals, stored);
    expect(counts.SAME).toBe(signals.length);
    expect(counts.SAME).toBeGreaterThan(100);
  });

  it("with the confluence switched on, buys exactly where 17.17's confluence does", () => {
    const read = confluenceDay({
      date: DATE,
      signals: early,
      day,
      earlier,
      minRoomR: DEFAULT_BOOK_SETTINGS.minRoomR,
    });
    for (const { signal, confluence } of read) {
      const { verdict } = decide(signal, { buyRule: "CONFLUENCE" });
      expect(verdict.detail?.["confluence"]).toEqual(confluence);
      expect(verdict.side !== "HOLD").toBe(
        confluence.decision === `BUY_${signal.side}`,
      );
    }
  });
});
