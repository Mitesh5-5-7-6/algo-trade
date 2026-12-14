import {
  intervalMs,
  istDateKey,
  istDayStart,
  NSE_DEFAULT_SESSION,
  parseHHMM,
  type Candle,
} from "@neelkanth/core";

/**
 * The candle sizes the virtual book runs on side by side (PLAN.md 17.15,
 * operator 2026-12-09: "test with 1min, 3min, 5min and 1hr candle same
 * process … which timeframe gives best result").
 */
export const TIMEFRAMES = ["1m", "3m", "5m", "60m"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

/**
 * The stored or fetched bars a timeframe is built from: 3-minute candles
 * from 1-minute bars, hourly ones from 5-minute bars. Built here rather than
 * stored, because an hour on the 09:15 grid (09:15, 10:15 … the 15:15
 * quarter-hour) is not the clock-aligned bucket the candle store keeps.
 */
export function sourceInterval(timeframe: Timeframe): "1m" | "5m" {
  return timeframe === "1m" || timeframe === "3m" ? "1m" : "5m";
}

/**
 * The `timeframe` candles of `bars` — each session's on its own grid from
 * the 09:15 bell, the last one ending at the close (an hour's is 15:15 to
 * 15:30). A candle is built only once every bar it spans is there, and a
 * session's candles stop at the first that is not: what comes back is the
 * regular grid from the bell, as the blind walk and the Time Machine read
 * it, and a candle still forming is never built.
 */
export function buildCandles(
  bars: readonly Candle[],
  timeframe: Timeframe,
): Candle[] {
  const source = sourceInterval(timeframe);
  const wrong = bars.find((b) => b.interval !== source);
  if (wrong !== undefined)
    throw new Error(
      `${timeframe} candles are built from ${source} bars; got a ${wrong.interval} bar`,
    );
  const sorted = [...bars].sort((a, b) => a.ts - b.ts);
  if (timeframe === source) return sorted;

  const width = intervalMs(timeframe);
  const step = intervalMs(source);
  const open = parseHHMM(NSE_DEFAULT_SESSION.open) * 60_000;
  const close = parseHHMM(NSE_DEFAULT_SESSION.close) * 60_000;

  const byDate = new Map<string, Candle[]>();
  for (const bar of sorted) {
    const key = istDateKey(bar.ts);
    const list = byDate.get(key);
    if (list === undefined) byDate.set(key, [bar]);
    else list.push(bar);
  }
  const out: Candle[] = [];
  for (const [date, day] of byDate) {
    const bell = istDayStart(date) + open;
    const end = istDayStart(date) + close;
    const at = new Map(day.map((b) => [b.ts, b]));
    for (let start = bell; start < end; start += width) {
      const span: Candle[] = [];
      for (let ts = start; ts < Math.min(start + width, end); ts += step) {
        const part = at.get(ts);
        if (part === undefined) break;
        span.push(part);
      }
      const expected = Math.ceil((Math.min(start + width, end) - start) / step);
      const first = span[0];
      const last = span.at(-1);
      if (span.length !== expected || first === undefined || last === undefined)
        break;
      // Its own stamp only: a part's storing time says nothing of the whole.
      const base: Candle = { ...first };
      delete base.ingestedAt;
      out.push({
        ...base,
        interval: timeframe,
        ts: start,
        open: first.open,
        high: Math.max(...span.map((b) => b.high)),
        low: Math.min(...span.map((b) => b.low)),
        close: last.close,
        volume: span.reduce((sum, b) => sum + b.volume, 0),
      });
    }
  }
  return out;
}
