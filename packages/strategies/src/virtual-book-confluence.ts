import {
  averageTrueRange,
  CHART_PATTERN_DEFAULTS,
  candlePatternAt,
  detectChartPatterns,
  istDateKey,
  zigzagPivots,
  type CandlePatternKind,
  type ChartPatternKind,
  type LevelBar,
} from "@neelkanth/core";
import type { BookSide, ChartReading, SignalCheck } from "./virtual-book-rule.js";

/**
 * The virtual book's confluence decision (PLAN.md 17.17; operator 2026-12-14):
 * each candle's CE and PE signal read through the layers that stored candles
 * can show — the candle's pattern, the market's structure, a chart pattern's
 * break, and the book's own CPR and room readings — and decided BUY_CE,
 * BUY_PE, WAIT, CONFLICT or NO_TRADE.
 *
 * Order flow (footprint, delta, absorption) and liquidity (the order book,
 * icebergs) are the other two layers. Candles cannot show either, so they are
 * NO_DATA here, never guessed from a bar's shape; they count for nothing until
 * real tick and depth data is recorded (17.18).
 */

export const CONFLUENCE_VERSION = "1";

/** A chart pattern counts while its break is this recent: the candle and the two before it. */
export const PATTERN_RECENT_BARS = 3;

export type Vote = "FOR" | "AGAINST" | "NEUTRAL";
export type Trend = "UP" | "DOWN" | "MIXED" | "UNKNOWN";
export type Decision = "BUY_CE" | "BUY_PE" | "WAIT" | "CONFLICT" | "NO_TRADE";

/** What one candle shows, the same for both sides. */
export interface CandleLayers {
  pattern: { kind: CandlePatternKind; direction: 1 | -1 | 0 } | null;
  trend: Trend;
  chartPattern: {
    kind: ChartPatternKind;
    direction: 1 | -1;
    /** 0: it broke on this candle. */
    barsAgo: number;
  } | null;
}

export interface ConfluenceReading {
  version: string;
  candle: { vote: Vote; kind: CandlePatternKind | null };
  structure: { vote: Vote; trend: Trend };
  chartPattern: { vote: Vote; kind: ChartPatternKind | null; barsAgo: number | null };
  /** The book's CPR reading: BEYOND for, WRONG_SIDE against. */
  cpr: Vote;
  /** Less room than the book asks for toward the target: against. */
  room: Vote;
  orderFlow: "NO_DATA";
  liquidity: "NO_DATA";
  for: number;
  against: number;
  decision: Decision;
  /** Why, in the operator's words, one line per layer that voted or failed. */
  reasons: string[];
}

const vote = (direction: number, dir: 1 | -1): Vote =>
  direction === dir ? "FOR" : direction === -dir ? "AGAINST" : "NEUTRAL";

/**
 * The trend from the last two confirmed ZigZag highs and lows: higher highs
 * and higher lows UP, lower and lower DOWN, anything else MIXED, fewer than
 * two of each UNKNOWN. `bars` ends at the candle; nothing after it is read.
 */
export function structureOf(bars: readonly LevelBar[]): Trend {
  const pivots = zigzagPivots(
    bars,
    averageTrueRange(bars),
    CHART_PATTERN_DEFAULTS.k,
  );
  const highs = pivots.filter((p) => p.kind === "HIGH").slice(-2);
  const lows = pivots.filter((p) => p.kind === "LOW").slice(-2);
  const [h1, h2] = highs;
  const [l1, l2] = lows;
  if (h1 === undefined || h2 === undefined || l1 === undefined || l2 === undefined)
    return "UNKNOWN";
  if (h2.price > h1.price && l2.price > l1.price) return "UP";
  if (h2.price < h1.price && l2.price < l1.price) return "DOWN";
  return "MIXED";
}

/** The layers of the last bar of `bars` — the candle — from those bars alone. */
export function candleLayers(bars: readonly LevelBar[]): CandleLayers {
  const last = bars.length - 1;
  const pattern = candlePatternAt(bars, last);
  const recent = detectChartPatterns(bars)
    .filter((s) => s.index > last - PATTERN_RECENT_BARS)
    .at(-1);
  return {
    pattern:
      pattern === null
        ? null
        : { kind: pattern.kind, direction: pattern.direction },
    trend: structureOf(bars),
    chartPattern:
      recent === undefined
        ? null
        : {
            kind: recent.kind,
            direction: recent.direction,
            barsAgo: last - recent.index,
          },
  };
}

/**
 * One side's decision. The book's three conditions (on time, a tight stop,
 * the Time Machine's odds) come first: without them, NO_TRADE. Then any
 * layer against with one for is a CONFLICT; against alone, NO_TRADE; nothing
 * for, WAIT; for and nothing against, BUY.
 */
export function confluenceOf(input: {
  side: BookSide;
  layers: CandleLayers;
  signal: { check: SignalCheck; reading: ChartReading };
  minRoomR: number;
}): ConfluenceReading {
  const { side, layers, signal } = input;
  const dir = side === "CE" ? 1 : -1;
  const candle: Vote = vote(layers.pattern?.direction ?? 0, dir);
  const trendDirection =
    layers.trend === "UP" ? 1 : layers.trend === "DOWN" ? -1 : 0;
  const structure: Vote = vote(trendDirection, dir);
  const chart: Vote = vote(layers.chartPattern?.direction ?? 0, dir);
  const cpr: Vote =
    signal.reading.cpr === "BEYOND"
      ? "FOR"
      : signal.reading.cpr === "WRONG_SIDE"
        ? "AGAINST"
        : "NEUTRAL";
  const room: Vote =
    signal.reading.roomR >= input.minRoomR - 1e-9 ? "NEUTRAL" : "AGAINST";

  const votes = [candle, structure, chart, cpr, room];
  const forCount = votes.filter((v) => v === "FOR").length;
  const againstCount = votes.filter((v) => v === "AGAINST").length;

  const reasons: string[] = [];
  const { check } = signal;
  if (!check.early) reasons.push("too late in the day");
  if (!check.tightStop) reasons.push("stop wider than the book allows");
  if (!check.oddsOk) reasons.push("Time Machine odds under the minimum");
  if (layers.pattern !== null && candle !== "NEUTRAL")
    reasons.push(`${layers.pattern.kind} candle ${candle.toLowerCase()}`);
  if (structure !== "NEUTRAL")
    reasons.push(`structure ${layers.trend} ${structure.toLowerCase()}`);
  if (layers.chartPattern !== null && chart !== "NEUTRAL")
    reasons.push(
      `${layers.chartPattern.kind} broke ${String(layers.chartPattern.barsAgo)} candle(s) ago, ${chart.toLowerCase()}`,
    );
  if (cpr === "FOR") reasons.push("beyond the CPR");
  if (cpr === "AGAINST") reasons.push("wrong side of the CPR");
  if (room === "AGAINST")
    reasons.push(`a level ${signal.reading.roomR.toFixed(2)}R toward the target`);

  const decision: Decision = !check.three
    ? "NO_TRADE"
    : againstCount > 0 && forCount > 0
      ? "CONFLICT"
      : againstCount > 0
        ? "NO_TRADE"
        : forCount === 0
          ? "WAIT"
          : side === "CE"
            ? "BUY_CE"
            : "BUY_PE";

  return {
    version: CONFLUENCE_VERSION,
    candle: { vote: candle, kind: layers.pattern?.kind ?? null },
    structure: { vote: structure, trend: layers.trend },
    chartPattern: {
      vote: chart,
      kind: layers.chartPattern?.kind ?? null,
      barsAgo: layers.chartPattern?.barsAgo ?? null,
    },
    cpr,
    room,
    orderFlow: "NO_DATA",
    liquidity: "NO_DATA",
    for: forCount,
    against: againstCount,
    decision,
    reasons,
  };
}

/** The last session before `date` in `earlier`, oldest first; empty when none. */
export function previousSessionBars<T extends LevelBar>(
  earlier: readonly T[],
  date: string,
): T[] {
  let last: string | null = null;
  for (const bar of earlier) {
    const key = istDateKey(bar.ts);
    if (key < date && (last === null || key > last)) last = key;
  }
  if (last === null) return [];
  return earlier
    .filter((bar) => istDateKey(bar.ts) === last)
    .sort((a, b) => a.ts - b.ts);
}
