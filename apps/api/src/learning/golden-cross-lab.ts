import { computeCharges, type ChargeConfig } from "@neelkanth/broker";
import {
  istDateKey,
  istDayStart,
  optionPrice,
  sessionOpenTsFor,
  yearsToExpiry,
  type Candle,
} from "@neelkanth/core";
import { ema } from "@neelkanth/indicators";
import { runStats } from "../backtest/robustness.js";
import { isExpiryDate } from "./history-signals.js";

/** One implementation with the validation pipeline's (PLAN.md 14.46). */
export { shuffledDrawdowns } from "../backtest/robustness.js";

/**
 * Skill 3's worked example, the golden cross, tested the way skill 3's §3
 * asks (PLAN.md 14.45): EMA 10 over EMA 30 on NIFTY's 3-minute candles buys
 * a call 200 points in the money (under it, a put), signal on the candle's
 * close and the order at the next candle's open; out at a 20-point stop, a
 * 40-point target or 15:15's open; six trades a day at most, one at a time.
 *
 * No option history reaches back a year (expired contracts cannot be
 * fetched), so the option is priced from the index by Black-Scholes at a
 * fixed IV on the nearest expiry — delta, gamma and the day's decay, not the
 * real spread or IV moves. Each fill pays `slippagePoints` and the option
 * charges on one lot. The stop and target are premium points by default
 * (the video does not say which); `pointsOn: "INDEX"` reads them on the
 * index instead. A bar that reaches both is a stop.
 *
 * Research only: nothing in the order path reads it.
 */

/** A bar as the lab reads it: the index's 1m bars, or the ones built from them. */
export interface MinuteBar {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface GoldenCrossSpec {
  underlying: "NIFTY" | "BANKNIFTY";
  minutes: number;
  fast: number;
  slow: number;
  stopPoints: number;
  targetPoints: number;
  pointsOn: "PREMIUM" | "INDEX";
  itmPoints: number;
  strikeStep: number;
  /** Minutes from midnight IST: square off at this bar's open; no entry from it. */
  exitMinute: number;
  maxTradesPerDay: number;
  /** IV the option is priced at, a fraction a year. */
  iv: number;
  lotSize: number;
  /** Premium points lost on each fill (entry and exit). */
  slippagePoints: number;
  charges: ChargeConfig;
}

/**
 * Option charges on one order, NSE index options (approximate, 2026): flat
 * ₹20 brokerage, STT 0.1% on the sell premium, exchange 0.03503%, SEBI
 * 0.0001%, GST 18% on those three, stamp 0.003% on the buy. Paper's
 * `DEFAULT_CHARGES` are intraday-equity rates (STT 0.025%) and undercharge an
 * option fill. Confirm STT against the current Finance Act.
 */
export const OPTION_CHARGES: ChargeConfig = {
  brokeragePerOrder: 20,
  brokeragePct: 1,
  sttPct: 0.001,
  exchangeTxnPct: 0.0003503,
  sebiPct: 0.000001,
  gstPct: 0.18,
  stampPct: 0.00003,
};

/** The video's spec (skill 3 §1). */
export const GOLDEN_CROSS_SPEC: GoldenCrossSpec = {
  underlying: "NIFTY",
  minutes: 3,
  fast: 10,
  slow: 30,
  stopPoints: 20,
  targetPoints: 40,
  pointsOn: "PREMIUM",
  itmPoints: 200,
  strikeStep: 50,
  exitMinute: 15 * 60 + 15,
  maxTradesPerDay: 6,
  iv: 0.13,
  lotSize: 65,
  slippagePoints: 0.5,
  charges: OPTION_CHARGES,
};

export interface LabTradeResult {
  session: string;
  optionType: "CE" | "PE";
  strike: number;
  expiry: number;
  signalAt: number;
  entryAt: number;
  /** The start of the bar it left in; a session-end exit, that bar's end. */
  exitAt: number;
  entrySpot: number;
  entryPremium: number;
  exitPremium: number;
  exitReason: "STOP" | "TARGET" | "TIME" | "SESSION_END";
  /** ₹ on one lot, before slippage and charges. */
  gross: number;
  slippage: number;
  charges: number;
  net: number;
  /** ₹ lost on one lot at the stop, before costs: the trade's R. */
  risk: number;
}

const MINUTE = 60_000;
const minuteOf = (ts: number): number =>
  Math.round((ts - istDayStart(istDateKey(ts))) / MINUTE);

/** `minutes`-minute bars from 1-minute ones, each session's first starting at 09:15. */
export function toInterval(
  bars: readonly MinuteBar[],
  minutes: number,
): MinuteBar[] {
  const out: MinuteBar[] = [];
  for (const b of [...bars].sort((x, y) => x.ts - y.ts)) {
    const open = sessionOpenTsFor(b.ts);
    const start =
      open + Math.floor((b.ts - open) / (minutes * MINUTE)) * minutes * MINUTE;
    const current = out.at(-1);
    if (current?.ts === start) {
      current.high = Math.max(current.high, b.high);
      current.low = Math.min(current.low, b.low);
      current.close = b.close;
    } else {
      out.push({
        ts: start,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      });
    }
  }
  return out;
}

/** The 15:30 close of the nearest expiry not yet settled at `now`. */
export function nextExpiryClose(now: number, underlying: string): number {
  for (let day = istDayStart(istDateKey(now)); ; day += 86_400_000) {
    const date = istDateKey(day + 12 * 3_600_000);
    const close = istDayStart(date) + (15 * 60 + 30) * MINUTE;
    if (isExpiryDate(date, underlying) && close >= now) return close;
  }
}

/** Every trade the spec takes over the bars given (oldest first, any number of sessions). */
export function goldenCrossTrades(
  input: readonly MinuteBar[],
  spec: GoldenCrossSpec,
): LabTradeResult[] {
  const bars = [...input].sort((a, b) => a.ts - b.ts);
  const fastEma = ema(spec.fast);
  const slowEma = ema(spec.slow);
  const fastState = fastEma.init();
  const slowState = slowEma.init();
  const span = spec.minutes * MINUTE;
  const out: LabTradeResult[] = [];

  let prev: { fast: number; slow: number } | null = null;
  let pending: { side: "CE" | "PE"; signalAt: number } | null = null;
  let open: {
    side: "CE" | "PE";
    signalAt: number;
    entryAt: number;
    entrySpot: number;
    strike: number;
    expiry: number;
    entryPremium: number;
    stopPremium: number;
    targetPremium: number;
  } | null = null;
  let session = "";
  let tradesToday = 0;

  const price = (
    side: "CE" | "PE",
    spot: number,
    strike: number,
    expiry: number,
    now: number,
  ) =>
    optionPrice({
      optionType: side,
      spot,
      strike,
      years: yearsToExpiry(expiry, now),
      vol: spec.iv,
    });

  const close = (
    exitAt: number,
    exitPremium: number,
    exitReason: LabTradeResult["exitReason"],
  ) => {
    if (open === null) return;
    const lot = spec.lotSize;
    const slip = spec.slippagePoints;
    const charges =
      computeCharges(open.entryPremium + slip, lot, "BUY", spec.charges) +
      computeCharges(
        Math.max(0, exitPremium - slip),
        lot,
        "SELL",
        spec.charges,
      );
    const gross = (exitPremium - open.entryPremium) * lot;
    const slippage = 2 * slip * lot;
    out.push({
      session: istDateKey(open.entryAt),
      optionType: open.side,
      strike: open.strike,
      expiry: open.expiry,
      signalAt: open.signalAt,
      entryAt: open.entryAt,
      exitAt,
      entrySpot: open.entrySpot,
      entryPremium: open.entryPremium,
      exitPremium,
      exitReason,
      gross,
      slippage,
      charges,
      net: gross - slippage - charges,
      risk: (open.entryPremium - open.stopPremium) * lot,
    });
    open = null;
  };

  for (let i = 0; i < bars.length; i += 1) {
    const b = bars[i];
    if (b === undefined) continue;
    const day = istDateKey(b.ts);
    if (day !== session) {
      session = day;
      tradesToday = 0;
      pending = null;
    }
    const minute = minuteOf(b.ts);

    // Enter at this bar's open on the last bar's signal.
    if (pending !== null && open === null) {
      if (minute < spec.exitMinute && tradesToday < spec.maxTradesPerDay) {
        const side = pending.side;
        const strike =
          Math.round(
            (side === "CE"
              ? b.open - spec.itmPoints
              : b.open + spec.itmPoints) / spec.strikeStep,
          ) * spec.strikeStep;
        const expiry = nextExpiryClose(b.ts, spec.underlying);
        const entryPremium = price(side, b.open, strike, expiry, b.ts);
        const sign = side === "CE" ? 1 : -1;
        const stopPremium =
          spec.pointsOn === "PREMIUM"
            ? entryPremium - spec.stopPoints
            : price(
                side,
                b.open - sign * spec.stopPoints,
                strike,
                expiry,
                b.ts,
              );
        const targetPremium =
          spec.pointsOn === "PREMIUM"
            ? entryPremium + spec.targetPoints
            : price(
                side,
                b.open + sign * spec.targetPoints,
                strike,
                expiry,
                b.ts,
              );
        open = {
          side,
          signalAt: pending.signalAt,
          entryAt: b.ts,
          entrySpot: b.open,
          strike,
          expiry,
          entryPremium,
          stopPremium,
          targetPremium,
        };
        tradesToday += 1;
      }
      pending = null;
    }

    // Exits within this bar: the time first, then the open, then the stop
    // before the target.
    if (open !== null) {
      const o = open;
      const at = (spot: number, now: number) =>
        price(o.side, spot, o.strike, o.expiry, now);
      const atOpen = at(b.open, b.ts);
      const worstSpot = o.side === "CE" ? b.low : b.high;
      const bestSpot = o.side === "CE" ? b.high : b.low;
      if (minute >= spec.exitMinute) close(b.ts, atOpen, "TIME");
      else if (atOpen <= o.stopPremium) close(b.ts, atOpen, "STOP");
      else if (atOpen >= o.targetPremium) close(b.ts, atOpen, "TARGET");
      else if (at(worstSpot, b.ts + span) <= o.stopPremium)
        close(b.ts, o.stopPremium, "STOP");
      else if (at(bestSpot, b.ts + span) >= o.targetPremium)
        close(b.ts, o.targetPremium, "TARGET");
    }

    // The signal, on this bar's close.
    fastEma.fold(fastState, { close: b.close } as Candle);
    slowEma.fold(slowState, { close: b.close } as Candle);
    const fast = fastState.ema;
    const slow = slowState.ema;
    if (fast !== null && slow !== null) {
      if (prev !== null && open === null) {
        if (prev.fast <= prev.slow && fast > slow)
          pending = { side: "CE", signalAt: b.ts };
        else if (prev.fast >= prev.slow && fast < slow)
          pending = { side: "PE", signalAt: b.ts };
      }
      prev = { fast, slow };
    }

    // The session's last bar: nothing carries overnight.
    const next = bars[i + 1];
    if (next === undefined || istDateKey(next.ts) !== day) {
      if (open !== null) {
        const o: { side: "CE" | "PE"; strike: number; expiry: number } = open;
        close(
          b.ts + span,
          price(o.side, b.close, o.strike, o.expiry, b.ts + span),
          "SESSION_END",
        );
      }
      pending = null;
    }
  }
  return out;
}

export interface TradeMetrics {
  trades: number;
  wins: number;
  winRate: number | null;
  averageWin: number | null;
  averageLoss: number | null;
  /** Average win ÷ average loss, as realised. */
  realisedRR: number | null;
  profitFactor: number | null;
  gross: number;
  costs: number;
  net: number;
  expectancy: number | null;
  expectancyR: number | null;
  /** Costs ÷ gross, when gross is positive. */
  costShare: number | null;
  maxDrawdown: number;
  longestLosingStreak: number;
  /** The most trades in a row below the last equity high. */
  longestUnderwaterTrades: number;
}

/** Skill 3 §3.6's table, on trades in order. */
export function tradeMetrics(
  trades: readonly Pick<
    LabTradeResult,
    "net" | "gross" | "charges" | "slippage" | "risk"
  >[],
): TradeMetrics {
  const n = trades.length;
  const wins = trades.filter((t) => t.net > 0);
  const losses = trades.filter((t) => t.net <= 0);
  const sum = (xs: readonly number[]) => xs.reduce((a, x) => a + x, 0);
  const won = sum(wins.map((t) => t.net));
  const lost = -sum(losses.map((t) => t.net));
  const gross = sum(trades.map((t) => t.gross));
  const costs = sum(trades.map((t) => t.charges + t.slippage));
  const net = sum(trades.map((t) => t.net));
  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const t of trades) {
    equity += t.net;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }
  const { longestLosingStreak, longestUnderwaterTrades } = runStats(
    trades.map((t) => t.net),
  );
  const averageWin = wins.length === 0 ? null : won / wins.length;
  const averageLoss = losses.length === 0 ? null : lost / losses.length;
  return {
    trades: n,
    wins: wins.length,
    winRate: n === 0 ? null : wins.length / n,
    averageWin,
    averageLoss,
    realisedRR:
      averageWin === null || averageLoss === null || averageLoss === 0
        ? null
        : averageWin / averageLoss,
    profitFactor: lost === 0 ? null : won / lost,
    gross,
    costs,
    net,
    expectancy: n === 0 ? null : net / n,
    expectancyR: n === 0 ? null : sum(trades.map((t) => t.net / t.risk)) / n,
    costShare: gross > 0 ? costs / gross : null,
    maxDrawdown,
    longestLosingStreak,
    longestUnderwaterTrades,
  };
}

/** Each setting 30% either way, one at a time (skill 3 §3.4). */
export function sweepSpecs(
  spec: GoldenCrossSpec,
): Array<{ param: string; value: number; spec: GoldenCrossSpec }> {
  const out: Array<{ param: string; value: number; spec: GoldenCrossSpec }> =
    [];
  const round = {
    fast: Math.round,
    slow: Math.round,
    stopPoints: Math.round,
    targetPoints: Math.round,
    itmPoints: (x: number) => Math.round(x / spec.strikeStep) * spec.strikeStep,
    maxTradesPerDay: Math.round,
    iv: (x: number) => x,
  } as const;
  for (const [param, snap] of Object.entries(round) as Array<
    [keyof typeof round, (x: number) => number]
  >)
    for (const k of [0.7, 1.3]) {
      const value = snap(spec[param] * k);
      const variant = { ...spec, [param]: value };
      if (variant.fast >= variant.slow) continue;
      out.push({ param, value, spec: variant });
    }
  return out;
}

export interface GateCriterion {
  name: string;
  held: boolean;
}

/** Skill 3 §3.7's starting gate, on the held-back period. */
export function goldenCrossGate(
  test: Pick<TradeMetrics, "trades" | "profitFactor" | "maxDrawdown">,
  monthlyNet: readonly number[],
  capital: number,
): {
  verdict: "HOLDS" | "DOES_NOT_HOLD";
  criteria: GateCriterion[];
  failed: string[];
} {
  const criteria: GateCriterion[] = [
    { name: "at least 30 trades", held: test.trades >= 30 },
    {
      name: "profit factor ≥ 1.3",
      held: test.profitFactor !== null && test.profitFactor >= 1.3,
    },
    {
      name: "most months profitable",
      held:
        monthlyNet.length > 0 &&
        monthlyNet.filter((x) => x > 0).length > monthlyNet.length / 2,
    },
    {
      name: "drawdown ≤ 10% of capital",
      held: test.maxDrawdown <= 0.1 * capital,
    },
  ];
  const failed = criteria.filter((c) => !c.held).map((c) => c.name);
  return {
    verdict: failed.length === 0 ? "HOLDS" : "DOES_NOT_HOLD",
    criteria,
    failed,
  };
}
