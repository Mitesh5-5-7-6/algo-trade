import {
  istDayStart,
  parseHHMM,
  type LevelBar,
} from "@neelkanth/core";
import {
  candleLayers,
  confluenceOf,
  previousSessionBars,
  type CandleLayers,
  type ConfluenceReading,
} from "@neelkanth/strategies";
import type { BookSignal } from "./day.js";
import type { Side } from "./settings.js";

/**
 * The confluence decision (PLAN.md 17.17) over a book day, as research: each
 * signal read through the layers of `@neelkanth/strategies`' confluence, the
 * day's preferred signals ranked, and every layer judged against the book's
 * three conditions. A research reading: nothing here reaches the Risk Engine.
 */

export interface ConfluenceSignal {
  signal: BookSignal;
  confluence: ConfluenceReading;
}

/**
 * Every signal of a book day with its confluence, each candle read from the
 * session before and the day's bars up to and including that candle — the
 * bars after it are never passed in.
 */
export function confluenceDay(input: {
  date: string;
  signals: readonly BookSignal[];
  day: readonly LevelBar[];
  earlier: readonly LevelBar[];
  minRoomR: number;
}): ConfluenceSignal[] {
  const before = previousSessionBars(input.earlier, input.date);
  const day = [...input.day].sort((a, b) => a.ts - b.ts);
  const start = istDayStart(input.date);
  const byCandle = new Map<string, CandleLayers>();
  return input.signals.map((signal) => {
    let layers = byCandle.get(signal.candle);
    if (layers === undefined) {
      const candleTs = start + parseHHMM(signal.candle) * 60_000;
      layers = candleLayers([
        ...before,
        ...day.filter((b) => b.ts <= candleTs),
      ]);
      byCandle.set(signal.candle, layers);
    }
    return {
      signal,
      confluence: confluenceOf({
        side: signal.side,
        layers,
        signal,
        minRoomR: input.minRoomR,
      }),
    };
  });
}

const share = (s: ConfluenceSignal): number =>
  s.signal.odds.replays === 0
    ? 0
    : s.signal.odds.targetFirst / s.signal.odds.replays;

/**
 * The preferred signals, best first: BUY decisions only, by how many layers
 * agree, then the Time Machine's target-first odds, then the room ahead,
 * then the earlier candle.
 */
export function preferredSignals(
  signals: readonly ConfluenceSignal[],
): ConfluenceSignal[] {
  return signals
    .filter(
      (s) =>
        s.confluence.decision === "BUY_CE" ||
        s.confluence.decision === "BUY_PE",
    )
    .sort(
      (a, b) =>
        b.confluence.for - a.confluence.for ||
        share(b) - share(a) ||
        b.signal.reading.roomR - a.signal.reading.roomR ||
        (a.signal.candle < b.signal.candle ? -1 : 1),
    );
}

/** A signal's index outcome in R of its own stop; null while open. */
export function indexR(signal: BookSignal): number | null {
  const exit = signal.indexGrade.exitPrice;
  if (exit === null) return null;
  const risk = Math.abs(signal.entry - signal.stop);
  if (!(risk > 0)) return null;
  const dir = signal.side === "CE" ? 1 : -1;
  return (dir * (exit - signal.entry)) / risk;
}

export interface BucketStats {
  bucket: string;
  side: Side;
  signals: number;
  /** Ended at T2, the stop or the 15:20 close: OPEN ones are left out. */
  decided: number;
  t2: number;
  stop: number;
  avgR: number | null;
}

/**
 * The buckets each layer is judged by, all among the book's three-condition
 * signals — the baseline every layer is compared with.
 */
export const BUCKETS: readonly {
  name: string;
  test: (s: ConfluenceSignal) => boolean;
}[] = [
  { name: "baseline (three conditions)", test: () => true },
  { name: "book's money rule (+ CPR, room)", test: (s) => s.signal.check.all },
  {
    name: "BUY",
    test: (s) => s.confluence.decision.startsWith("BUY"),
  },
  {
    name: "BUY, 2+ layers for",
    test: (s) => s.confluence.decision.startsWith("BUY") && s.confluence.for >= 2,
  },
  {
    name: "BUY, 3+ layers for",
    test: (s) => s.confluence.decision.startsWith("BUY") && s.confluence.for >= 3,
  },
  { name: "WAIT", test: (s) => s.confluence.decision === "WAIT" },
  { name: "CONFLICT", test: (s) => s.confluence.decision === "CONFLICT" },
  { name: "NO_TRADE (a layer against)", test: (s) => s.confluence.decision === "NO_TRADE" },
  { name: "candle for", test: (s) => s.confluence.candle.vote === "FOR" },
  { name: "candle against", test: (s) => s.confluence.candle.vote === "AGAINST" },
  { name: "structure for", test: (s) => s.confluence.structure.vote === "FOR" },
  { name: "structure against", test: (s) => s.confluence.structure.vote === "AGAINST" },
  { name: "chart pattern for", test: (s) => s.confluence.chartPattern.vote === "FOR" },
  { name: "chart pattern against", test: (s) => s.confluence.chartPattern.vote === "AGAINST" },
];

/**
 * Each bucket by side, on the index in gross R (the plan's stop is 1R, its
 * target 2R; no charges or slippage): the share that reached T2, the share
 * stopped, and the average R of the decided ones.
 */
export function bucketStats(
  signals: readonly ConfluenceSignal[],
): BucketStats[] {
  const three = signals.filter((s) => s.signal.check.three);
  return (["CE", "PE"] as const).flatMap((side) =>
    BUCKETS.map(({ name, test }) => {
      const picked = three.filter((s) => s.signal.side === side && test(s));
      const rs = picked
        .map((s) => indexR(s.signal))
        .filter((r): r is number => r !== null);
      return {
        bucket: name,
        side,
        signals: picked.length,
        decided: rs.length,
        t2: picked.filter((s) => s.signal.indexGrade.kind === "T2").length,
        stop: picked.filter((s) => s.signal.indexGrade.kind === "STOP").length,
        avgR:
          rs.length === 0 ? null : rs.reduce((a, b) => a + b, 0) / rs.length,
      };
    }),
  );
}
