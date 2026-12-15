import { describe, expect, it } from "vitest";
import {
  istDayStart,
  StrategyVerdictSchema,
  type Candle,
  type MarketContext,
  type SetupOddsAnswer,
} from "@neelkanth/core";
import { createStrategyRegistry } from "./index.js";
import {
  bookDayOf,
  SESSION_BARS,
  VirtualBookParamsSchema,
  virtualBook,
} from "./virtual-book.js";
import { DEFAULT_PLAN_RULE, DEFAULT_SIGNAL_RULE } from "./virtual-book-rule.js";

const SYMBOL = "NSE:NIFTY50-INDEX";
const DATE = "2026-12-07";
const PREV = "2026-12-04";

const at = (date: string, i: number): number =>
  istDayStart(date) + (555 + 5 * i) * 60_000;

/** A zigzag session: up 30 over three bars, back 15 over two. */
function session(date: string, from: number, bars = SESSION_BARS): Candle[] {
  let close = from;
  return Array.from({ length: bars }, (_, i) => {
    const open = close;
    close += i % 5 < 3 ? 10 : -7.5;
    return {
      symbol: SYMBOL,
      interval: "5m",
      source: "LIVE_TICK",
      open,
      high: Math.max(open, close) + 3,
      low: Math.min(open, close) - 3,
      close,
      volume: 0,
      ts: at(date, i),
    };
  });
}

const prev = session(PREV, 24_000);
const today = session(DATE, 24_300);

function context(
  bars: readonly Candle[],
  candle: Candle,
  setupOdds?: Record<string, SetupOddsAnswer>,
): MarketContext {
  return {
    symbol: SYMBOL,
    interval: "5m",
    candle,
    candles: [...bars],
    indicators: {},
    session: { phase: "open", minutesSinceOpen: 60, sessionOpenTs: at(DATE, 0) },
    position: null,
    sentiment: 0,
    ...(setupOdds === undefined ? {} : { setupOdds }),
  };
}

/** The context at today's bar k, the runner's window as the strategy asks it. */
function contextAt(k: number, setupOdds?: Record<string, SetupOddsAnswer>) {
  const candle = today[k];
  if (candle === undefined) throw new Error(`no bar ${String(k)}`);
  return context([...prev, ...today.slice(0, k + 1)], candle, setupOdds);
}

const instance = (params: Record<string, unknown> = {}) =>
  createStrategyRegistry().instantiate("VIRTUAL_BOOK", params, SYMBOL);

/** The odds answer for the plan the strategy names, at a target-first share. */
function answered(k: number, share: number, params: Record<string, unknown> = {}) {
  const [plan] = instance(params).oddsPlans(contextAt(k));
  if (plan === undefined) throw new Error("no plan");
  return {
    [plan.key]: {
      question: { ...plan, symbol: SYMBOL, date: DATE, time: "10:05" },
      odds: {
        replays: 10_000,
        targetFirst: Math.round(share * 10_000),
        stopFirst: 10_000 - Math.round(share * 10_000),
        neither: 0,
        verdict: "NEAR_BREAK_EVEN",
        fingerprint: "fp",
      },
    },
  };
}

describe("VIRTUAL_BOOK params (PLAN.md 14.48)", () => {
  it("defaults to the PC run's rule: PE, the book's own rule, one strike out, a day to expiry", () => {
    const p = VirtualBookParamsSchema.parse({});
    expect(p).toMatchObject({
      side: "PE",
      buyRule: "BOOK",
      underlying: "NIFTY",
      strikeOffset: 1,
      minDaysToExpiry: 1,
      ...DEFAULT_PLAN_RULE,
      ...DEFAULT_SIGNAL_RULE,
      minPriorSessionBars: SESSION_BARS,
    });
  });

  it("runs as an option strategy that asks the Time Machine, on two sessions of 5-minute bars", () => {
    const s = instance({ side: "CE" });
    expect(s.interval).toBe("5m");
    expect(s.requiresSetupOdds()).toBe(true);
    expect(s.contextBars()).toBeGreaterThanOrEqual(2 * SESSION_BARS);
    expect(s.requiredIndicators()).toEqual([]);
    expect(s.derivative()).toEqual({
      underlying: "NIFTY",
      kind: "OPTION",
      strikeOffset: 1,
      minDaysToExpiry: 1,
    });
  });

  it("refuses a side it does not know", () => {
    expect(() => instance({ side: "BOTH" })).toThrow();
  });
});

describe("bookDayOf (PLAN.md 14.48)", () => {
  it("splits the window into today from the bell and the sessions before", () => {
    const day = bookDayOf(contextAt(20), SESSION_BARS);
    expect(day.ok).toBe(true);
    if (!day.ok) return;
    expect(day.date).toBe(DATE);
    expect(day.candle).toBe("10:55");
    expect(day.today).toHaveLength(21);
    expect(day.earlier).toHaveLength(SESSION_BARS);
    expect(day.prev.close).toBe(prev.at(-1)?.close);
  });

  it("refuses a gap in today's bars, naming the missing bar", () => {
    const bars = [...prev, ...today.slice(0, 21)].filter((b) => b.ts !== at(DATE, 7));
    const day = bookDayOf(context(bars, today[20] as Candle), SESSION_BARS);
    expect(day).toEqual({
      ok: false,
      reason: "today's bars are not the 5-minute grid from 09:15: the 09:50 bar is missing",
    });
  });

  it("refuses a previous session it holds only part of", () => {
    const bars = [...prev.slice(10), ...today.slice(0, 21)];
    const day = bookDayOf(context(bars, today[20] as Candle), SESSION_BARS);
    expect(day).toEqual({
      ok: false,
      reason: "the previous session has 65 of 75 bars in the context: its levels cannot be trusted",
    });
  });

  it("refuses a window with no session before the day", () => {
    const day = bookDayOf(contextAt(20), SESSION_BARS);
    expect(day.ok).toBe(true);
    const alone = bookDayOf(context(today.slice(0, 21), today[20] as Candle), SESSION_BARS);
    expect(alone).toEqual({
      ok: false,
      reason: "no previous session in the context: its levels set the CPR",
    });
  });

  it("refuses a window that stops short of the candle", () => {
    const day = bookDayOf(context([...prev, ...today.slice(0, 20)], today[20] as Candle), SESSION_BARS);
    expect(day).toEqual({ ok: false, reason: "the context's bars do not reach the candle" });
  });
});

describe("VIRTUAL_BOOK oddsPlans (PLAN.md 14.48)", () => {
  it("names the side's plan alone, keyed by the side", () => {
    const [ce] = instance({ side: "CE" }).oddsPlans(contextAt(20));
    const [pe] = instance({ side: "PE" }).oddsPlans(contextAt(20));
    expect(ce).toMatchObject({ key: "CE", side: "LONG" });
    expect(pe).toMatchObject({ key: "PE", side: "SHORT" });
    expect(ce?.entry).toBe(today[20]?.close);
    expect((ce?.stop ?? 0) < (ce?.entry ?? 0)).toBe(true);
    expect((pe?.stop ?? 0) > (pe?.entry ?? 0)).toBe(true);
  });

  it("asks nothing from the last candle on, or when the day cannot be read", () => {
    // 14:30 is bar 63.
    expect(instance().oddsPlans(contextAt(62))).toHaveLength(1);
    expect(instance().oddsPlans(contextAt(63))).toEqual([]);
    expect(
      instance().oddsPlans(context([...prev.slice(10), ...today.slice(0, 21)], today[20] as Candle)),
    ).toEqual([]);
  });

  it("does not move the state", () => {
    const state = virtualBook.init(VirtualBookParamsSchema.parse({}), SYMBOL);
    const before = JSON.stringify(state);
    virtualBook.oddsPlans?.(contextAt(20), state);
    expect(JSON.stringify(state)).toBe(before);
  });
});

describe("VIRTUAL_BOOK analyze (PLAN.md 14.48)", () => {
  it("holds, saying why, without odds for its plan", () => {
    const v = instance().analyze(contextAt(20));
    expect(v).toMatchObject({ side: "HOLD", reason: "no Time Machine odds for the plan" });
  });

  it("holds on odds answered for another plan", () => {
    const odds = answered(20, 0.6);
    const pe = odds["PE"];
    if (pe === undefined) throw new Error("no PE answer");
    const v = instance().analyze(
      contextAt(20, { PE: { ...pe, question: { ...pe.question, stop: pe.question.stop + 5 } } }),
    );
    expect(v).toMatchObject({ side: "HOLD", reason: "the odds answered were for another plan" });
  });

  it("holds after the last candle, and on a day it cannot read, saying why", () => {
    expect(instance().analyze(contextAt(63)).reason).toBe("the 14:30 candle is not before 14:30");
    const short = instance().analyze(
      context([...prev.slice(10), ...today.slice(0, 21)], today[20] as Candle),
    );
    expect(short.side).toBe("HOLD");
    expect(short.reason).toMatch(/^the previous session has 65 of 75 bars/);
  });

  it("keeps every check and the confluence on the verdict, JSON-safe", () => {
    const v = instance().analyze(contextAt(20, answered(20, 0.6)));
    expect(StrategyVerdictSchema.safeParse(v).success).toBe(true);
    const detail = v.detail ?? {};
    expect(JSON.parse(JSON.stringify(detail))).toEqual(detail);
    expect(Object.keys(detail)).toEqual(
      expect.arrayContaining(["levels", "odds", "reading", "check", "confluence", "bookBuys", "confluenceBuys"]),
    );
  });

  it("does not buy on odds under the minimum", () => {
    const low = instance().analyze(contextAt(20, answered(20, 0.1)));
    expect(low.side).toBe("HOLD");
    expect(low.detail?.["check"]).toMatchObject({ oddsOk: false, all: false });
    expect(low.reason).toMatch(/odds under the minimum/);
  });
});
