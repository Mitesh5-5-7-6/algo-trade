import { z } from "zod";
import {
  istDateKey,
  istDayStart,
  NSE_DEFAULT_SESSION,
  parseHHMM,
  type Candle,
  type DerivativeTarget,
  type MarketContext,
  type PriorSession,
  type SetupOddsPlan,
  type StrategyVerdict,
} from "@neelkanth/core";
import type { StrategyDefinition } from "./contract.js";
import { clamp01 } from "./shared.js";
import {
  candleLayers,
  confluenceOf,
  previousSessionBars,
} from "./virtual-book-confluence.js";
import {
  chartReading,
  checkSignal,
  DEFAULT_PLAN_RULE,
  DEFAULT_SIGNAL_RULE,
  planLevelsAt,
  priorSession,
  type PlanLevels,
  type PlanRule,
  type SignalRule,
} from "./virtual-book-rule.js";

/**
 * The virtual book as a paper strategy (PLAN.md 14.48, design 2026-12-15):
 * the PC run's rule, decided in the trading process at each 5-minute close.
 *
 * One config trades one side — CE (the long plan, bought as a call) or PE
 * (the short plan, bought as a put) — so each side is switched on and off as
 * its own strategy, as the operator asked ("easy to off any CE side or PE
 * side"). Both are held to one money envelope by the Risk Engine (D2).
 *
 * At each close: the plan from the bars up to it (`planLevelsAt`), its odds
 * from the Time Machine (asked by the runner, `oddsPlans`), the three
 * conditions and the two filters (`checkSignal`), and the 17.17 confluence
 * beside them. `buyRule` says which buys: the book's own rule (D3, the
 * default) or the confluence. Both are decided and kept on every signal.
 *
 * Stateless: every input is in the context, so a restart mid-session decides
 * the next candle exactly as an unbroken run would. One open per side and
 * the day's loss stop are the risk envelope's, not this strategy's.
 */

export const VIRTUAL_BOOK_VERSION = "1";

/** A regular session's 5-minute bars, 09:15 to 15:25. */
export const SESSION_BARS = 75;

const FIVE_MINUTES = 300_000;
const HHMM = /^\d{2}:\d{2}$/;

export const VirtualBookParamsSchema = z.object({
  /** The side this config trades. */
  side: z.enum(["CE", "PE"]).default("PE"),
  /** BOOK: the three conditions and both filters buy; CONFLUENCE: only BUY_CE / BUY_PE. */
  buyRule: z.enum(["BOOK", "CONFLUENCE"]).default("BOOK"),
  underlying: z.string().min(1).default("NIFTY"),
  /** Strikes out of the money: 1 is CE ATM+50, PE ATM−50 on NIFTY. */
  strikeOffset: z.number().int().default(1),
  /** Skip an expiry nearer than this many days: an expiry Tuesday buys next week's. */
  minDaysToExpiry: z.number().int().nonnegative().default(1),
  // The plan (PlanRule).
  swingBars: z.number().int().min(1).default(DEFAULT_PLAN_RULE.swingBars),
  atrPeriod: z.number().int().min(1).default(DEFAULT_PLAN_RULE.atrPeriod),
  minStopAtr: z.number().positive().default(DEFAULT_PLAN_RULE.minStopAtr),
  targetR: z.number().positive().default(DEFAULT_PLAN_RULE.targetR),
  // The three conditions and the two filters (SignalRule).
  lastCandle: z.string().regex(HHMM).default(DEFAULT_SIGNAL_RULE.lastCandle),
  maxStopAtr: z.number().positive().default(DEFAULT_SIGNAL_RULE.maxStopAtr),
  minTargetOdds: z
    .number()
    .min(0)
    .max(1)
    .default(DEFAULT_SIGNAL_RULE.minTargetOdds),
  cprFilter: z.boolean().default(DEFAULT_SIGNAL_RULE.cprFilter),
  roomFilter: z.boolean().default(DEFAULT_SIGNAL_RULE.roomFilter),
  minRoomR: z.number().min(0).default(DEFAULT_SIGNAL_RULE.minRoomR),
  /**
   * The previous session's bars the context must hold before its levels are
   * trusted: its high, low and close set the CPR, and the ATR warms on it.
   */
  minPriorSessionBars: z.number().int().min(1).default(SESSION_BARS),
});

export type VirtualBookParams = z.infer<typeof VirtualBookParamsSchema>;

export interface VirtualBookState {
  params: VirtualBookParams;
}

const planRuleOf = (p: VirtualBookParams): PlanRule => ({
  swingBars: p.swingBars,
  atrPeriod: p.atrPeriod,
  minStopAtr: p.minStopAtr,
  targetR: p.targetR,
});

const signalRuleOf = (p: VirtualBookParams): SignalRule => ({
  lastCandle: p.lastCandle,
  maxStopAtr: p.maxStopAtr,
  minTargetOdds: p.minTargetOdds,
  cprFilter: p.cprFilter,
  roomFilter: p.roomFilter,
  minRoomR: p.minRoomR,
});

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** IST "HH:MM" of a timestamp. */
const clock = (ts: number): string =>
  new Date(ts + 19_800_000).toISOString().slice(11, 16);

/** The candle's day, as the PC run sees it: today from the bell, and before. */
export type BookDay =
  | {
      ok: true;
      date: string;
      /** When the candle opened, "HH:MM": the PC run's candle label. */
      candle: string;
      /** The day's bars from 09:15 to the candle, on the 5-minute grid. */
      today: Candle[];
      /** Bars before the day, oldest first. */
      earlier: Candle[];
      prev: PriorSession;
    }
  | { ok: false; reason: string };

/**
 * The context's bars split as the PC run reads them, or why they cannot be.
 *
 * A gap in today's bars or a short previous session would set different
 * levels from the PC run's on the same candle, so either is refused with its
 * reason rather than decided on what is there.
 */
export function bookDayOf(
  context: MarketContext,
  minPriorSessionBars: number,
): BookDay {
  const at = context.candle.ts;
  const date = istDateKey(at);
  const bars = context.candles
    .filter((b) => b.ts <= at)
    .sort((a, b) => a.ts - b.ts);
  if (bars.at(-1)?.ts !== at)
    return { ok: false, reason: "the context's bars do not reach the candle" };
  const today = bars.filter((b) => istDateKey(b.ts) === date);
  const earlier = bars.filter((b) => istDateKey(b.ts) < date);
  const open = istDayStart(date) + parseHHMM(NSE_DEFAULT_SESSION.open) * 60_000;
  for (const [i, bar] of today.entries()) {
    const expected = open + i * FIVE_MINUTES;
    if (bar.ts !== expected)
      return {
        ok: false,
        reason: `today's bars are not the 5-minute grid from ${NSE_DEFAULT_SESSION.open}: the ${clock(expected)} bar is missing`,
      };
  }
  const previous = previousSessionBars(earlier, date);
  const prev = priorSession(earlier, date);
  if (prev === null || previous.length < minPriorSessionBars)
    return {
      ok: false,
      reason:
        prev === null
          ? "no previous session in the context: its levels set the CPR"
          : `the previous session has ${String(previous.length)} of ${String(minPriorSessionBars)} bars in the context: its levels cannot be trusted`,
    };
  return { ok: true, date, candle: clock(at), today, earlier, prev };
}

/** The side's plan at this candle, or why there is none. */
function sidePlan(
  context: MarketContext,
  p: VirtualBookParams,
):
  | { ok: true; day: Extract<BookDay, { ok: true }>; atr: number; plan: PlanLevels }
  | { ok: false; reason: string } {
  const day = bookDayOf(context, p.minPriorSessionBars);
  if (!day.ok) return day;
  const plans = planLevelsAt(day.earlier, day.today, planRuleOf(p));
  if (!plans.ok) return plans;
  return {
    ok: true,
    day,
    atr: plans.atr,
    plan: p.side === "CE" ? plans.ce : plans.pe,
  };
}

export const virtualBook: StrategyDefinition<
  VirtualBookParams,
  VirtualBookState
> = {
  type: "VIRTUAL_BOOK",
  paramsSchema: VirtualBookParamsSchema,
  interval: () => "5m",
  // The ATR is the plan's own, folded from the bars as the PC run folds it.
  requiredIndicators: () => [],
  requiresSetupOdds: () => true,
  // The previous session whole and today's bars from the bell, with room.
  contextBars: () => 2 * SESSION_BARS + 10,
  warmupBars: (p) => p.minPriorSessionBars + 1,
  derivative: (p): DerivativeTarget => ({
    underlying: p.underlying,
    kind: "OPTION",
    strikeOffset: p.strikeOffset,
    ...(p.minDaysToExpiry > 0 ? { minDaysToExpiry: p.minDaysToExpiry } : {}),
  }),
  init: (params) => ({ params }),

  oddsPlans(context, state): SetupOddsPlan[] {
    const p = state.params;
    const planned = sidePlan(context, p);
    // Past the last candle no plan can buy: the research service is spared.
    if (!planned.ok || !(planned.day.candle < p.lastCandle)) return [];
    return [
      {
        key: p.side,
        side: p.side === "CE" ? "LONG" : "SHORT",
        ...planned.plan,
      },
    ];
  },

  analyze(context, state): StrategyVerdict {
    const p = state.params;
    const planned = sidePlan(context, p);
    if (!planned.ok) return holdWith(planned.reason, { side: p.side });
    const { day, atr, plan } = planned;
    if (!(day.candle < p.lastCandle))
      return holdWith(`the ${day.candle} candle is not before ${p.lastCandle}`, {
        side: p.side,
        candle: day.candle,
      });

    const answer = context.setupOdds?.[p.side];
    if (answer === undefined)
      return holdWith("no Time Machine odds for the plan", {
        side: p.side,
        candle: day.candle,
      });
    const q = answer.question;
    if (
      q.side !== (p.side === "CE" ? "LONG" : "SHORT") ||
      q.entry !== plan.entry ||
      q.stop !== plan.stop ||
      q.target !== plan.target
    )
      return holdWith("the odds answered were for another plan", {
        side: p.side,
        candle: day.candle,
      });

    const dir = p.side === "CE" ? 1 : -1;
    const risk = Math.abs(plan.entry - plan.stop);
    const levels = {
      entry: plan.entry,
      stop: plan.stop,
      t1: round2(plan.entry + dir * risk),
      t2: plan.target,
      t3: round2(plan.entry + dir * 3 * risk),
    };
    const reading = chartReading(day.prev, day.today, p.side, plan);
    const check = checkSignal(
      { candle: day.candle, atr, plan, odds: answer.odds, reading },
      signalRuleOf(p),
    );
    const confluence = confluenceOf({
      side: p.side,
      layers: candleLayers([
        ...previousSessionBars(day.earlier, day.date),
        ...day.today,
      ]),
      signal: { check, reading },
      minRoomR: p.minRoomR,
    });
    const bookBuys = check.all;
    const confluenceBuys =
      confluence.decision === (p.side === "CE" ? "BUY_CE" : "BUY_PE");
    const buys = p.buyRule === "BOOK" ? bookBuys : confluenceBuys;
    const share = answer.odds.targetFirst / answer.odds.replays;

    const detail = {
      version: VIRTUAL_BOOK_VERSION,
      side: p.side,
      candle: day.candle,
      buyRule: p.buyRule,
      levels,
      atr: round2(atr),
      odds: {
        targetFirst: answer.odds.targetFirst,
        replays: answer.odds.replays,
        verdict: answer.odds.verdict,
        fingerprint: answer.odds.fingerprint,
      },
      reading: {
        cpr: reading.cpr,
        roomR: finiteOrNull(reading.roomR),
        roomRWithoutDayExtreme: finiteOrNull(reading.roomRWithoutDayExtreme),
      },
      check,
      confluence,
      bookBuys,
      confluenceBuys,
    };
    const summary = `${p.side} ${day.candle}: entry ${String(plan.entry)} stop ${String(plan.stop)} T2 ${String(plan.target)}, odds ${(share * 100).toFixed(1)}%, book ${bookBuys ? "buys" : "passes"}, confluence ${confluence.decision}`;
    if (!buys)
      return {
        side: "HOLD",
        confidence: 0,
        reason: `${p.buyRule === "BOOK" ? "the book's rule" : "the confluence"} does not buy — ${failures(check, confluence.decision, p.buyRule)}; ${summary}`,
        detail,
      };
    return {
      // A bearish verdict buys a put (optionTypeForSide).
      side: p.side === "CE" ? "BUY" : "SELL",
      confidence: clamp01(share),
      // T2 is the exit; T1 and T3 are carried and recorded (design §6.1).
      underlyingLevels: {
        stop: plan.stop,
        target: plan.target,
        marks: [levels.t1, levels.t3],
      },
      reason: `${p.buyRule === "BOOK" ? "the book's rule" : "the confluence"} buys — ${summary}`,
      detail,
    };
  },
};

function holdWith(
  reason: string,
  detail: Record<string, unknown>,
): StrategyVerdict {
  return {
    side: "HOLD",
    confidence: 0,
    reason,
    detail: { version: VIRTUAL_BOOK_VERSION, ...detail },
  };
}

/** Infinity is not JSON: "no level toward the target" is kept as null. */
const finiteOrNull = (n: number): number | null =>
  Number.isFinite(n) ? round2(n) : null;

/** What stopped the buy, in the record's words. */
function failures(
  check: ReturnType<typeof checkSignal>,
  decision: string,
  buyRule: VirtualBookParams["buyRule"],
): string {
  if (buyRule === "CONFLUENCE") return `the confluence says ${decision}`;
  const failed = [
    check.early ? null : "too late",
    check.tightStop ? null : "stop wider than allowed",
    check.oddsOk ? null : "odds under the minimum",
    check.cprOk ? null : "wrong side of the CPR",
    check.roomOk ? null : "no room to the target",
  ].filter((f) => f !== null);
  return failed.join(", ");
}
