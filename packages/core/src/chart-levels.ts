/**
 * The levels, lines, areas and patterns intraday index traders draw
 * (PLAN.md 14.35, operator request 2026-12-01) — defined once, here, so the
 * backtest that judges them and the live chart that draws them use the same
 * arithmetic.
 *
 * Every function is pure and reads only bars that have closed: a level is
 * returned only from the moment it is known (the opening range after its
 * last bar, a swing point once the bars that confirm it have closed). The
 * index carries no volume, so nothing here needs it — no VWAP, no volume
 * profile.
 *
 * Display and research only: nothing in the order path reads any of it.
 */

/** A bar as the level arithmetic reads it: its bucket start and OHLC. */
export interface LevelBar {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** The previous session's high, low and close. */
export interface PriorSession {
  high: number;
  low: number;
  close: number;
}

/** Levels known before the open, from the previous session alone. */
export interface DailyLevels {
  /** Previous day high, low, close. */
  pdh: number;
  pdl: number;
  pdc: number;
  /** Floor pivot and its first two supports and resistances. */
  pivot: number;
  r1: number;
  s1: number;
  r2: number;
  s2: number;
  /** Central pivot range: bottom and top central pivot, TC ≥ BC. */
  bc: number;
  tc: number;
  /** The CPR's width in percent of the pivot — narrow is read as a trend day. */
  cprWidthPct: number;
  /** Camarilla: H3/L3 the fade levels, H4/L4 the breakout levels. */
  camH3: number;
  camH4: number;
  camL3: number;
  camL4: number;
}

/**
 * Floor pivots, the central pivot range and Camarilla from the previous
 * session: P = (H+L+C)/3, R1 = 2P−L, S1 = 2P−H, R2 = P+(H−L), S2 = P−(H−L);
 * BC = (H+L)/2, TC = 2P−BC (swapped when below BC); H3/L3 = C ± 1.1(H−L)/4,
 * H4/L4 = C ± 1.1(H−L)/2.
 */
export function dailyLevels(prev: PriorSession): DailyLevels {
  const { high: h, low: l, close: c } = prev;
  const range = h - l;
  const pivot = (h + l + c) / 3;
  const mid = (h + l) / 2;
  const other = 2 * pivot - mid;
  const bc = Math.min(mid, other);
  const tc = Math.max(mid, other);
  return {
    pdh: h,
    pdl: l,
    pdc: c,
    pivot,
    r1: 2 * pivot - l,
    s1: 2 * pivot - h,
    r2: pivot + range,
    s2: pivot - range,
    bc,
    tc,
    cprWidthPct: ((tc - bc) / pivot) * 100,
    camH3: c + (1.1 * range) / 4,
    camH4: c + (1.1 * range) / 2,
    camL3: c - (1.1 * range) / 4,
    camL4: c - (1.1 * range) / 2,
  };
}

/** A session's own levels, each null until the bars that make it have closed. */
export interface SessionLevels {
  open: number;
  /** Opening range — the first `orMinutes`. */
  orHigh: number | null;
  orLow: number | null;
  /** Initial balance — the first hour. */
  ibHigh: number | null;
  ibLow: number | null;
}

/**
 * Today's open, opening range and initial balance from today's closed bars,
 * oldest first, starting at the open.
 */
export function sessionLevels(
  bars: readonly LevelBar[],
  options: {
    intervalMinutes?: number;
    orMinutes?: number;
    ibMinutes?: number;
  } = {},
): SessionLevels | null {
  const first = bars[0];
  if (first === undefined) return null;
  const step = options.intervalMinutes ?? 5;
  const orBars = Math.max(1, Math.round((options.orMinutes ?? 15) / step));
  const ibBars = Math.max(1, Math.round((options.ibMinutes ?? 60) / step));
  const range = (n: number) => {
    if (bars.length < n) return null;
    const part = bars.slice(0, n);
    return {
      high: Math.max(...part.map((b) => b.high)),
      low: Math.min(...part.map((b) => b.low)),
    };
  };
  const or = range(orBars);
  const ib = range(ibBars);
  return {
    open: first.open,
    orHigh: or?.high ?? null,
    orLow: or?.low ?? null,
    ibHigh: ib?.high ?? null,
    ibLow: ib?.low ?? null,
  };
}

/** The round numbers around `price`: `count` multiples of `step` each side. */
export function roundLevelsNear(
  price: number,
  step: number,
  count: number,
): number[] {
  const base = Math.floor(price / step) * step;
  const out: number[] = [];
  for (let k = -count + 1; k <= count; k += 1) out.push(base + k * step);
  return out;
}

/** The index's round-number step: 100 NIFTY points, 500 BANK NIFTY points. */
export function roundStepFor(price: number): number {
  return price >= 40_000 ? 500 : 100;
}

/** A swing point: a bar whose high (or low) beats `k` bars on each side. */
export interface Swing {
  kind: "HIGH" | "LOW";
  /** The swing bar's index in the series. */
  index: number;
  price: number;
  ts: number;
  /** The bar whose close confirmed it, `k` bars later — when it became known. */
  confirmedAt: number;
}

/**
 * Fractal swing points: bar i is a swing high when its high is above the `k`
 * highs before it and not below the `k` after it (a low, mirrored). Known only
 * at bar i + k, which `confirmedAt` records: read a swing before then and the
 * test sees the future.
 */
export function swingPoints(bars: readonly LevelBar[], k = 2): Swing[] {
  const out: Swing[] = [];
  for (let i = k; i + k < bars.length; i += 1) {
    const bar = bars[i];
    if (bar === undefined) continue;
    let high = true;
    let low = true;
    for (let j = 1; j <= k; j += 1) {
      const before = bars[i - j];
      const after = bars[i + j];
      if (before === undefined || after === undefined) {
        high = false;
        low = false;
        break;
      }
      if (!(bar.high > before.high && bar.high >= after.high)) high = false;
      if (!(bar.low < before.low && bar.low <= after.low)) low = false;
    }
    if (high)
      out.push({
        kind: "HIGH",
        index: i,
        price: bar.high,
        ts: bar.ts,
        confirmedAt: i + k,
      });
    if (low)
      out.push({
        kind: "LOW",
        index: i,
        price: bar.low,
        ts: bar.ts,
        confirmedAt: i + k,
      });
  }
  return out;
}

/** A straight line through two swing points, extended to the right. */
export interface Trendline {
  kind: "SUPPORT" | "RESISTANCE";
  from: { index: number; price: number; ts: number };
  to: { index: number; price: number; ts: number };
  /** Points per bar. */
  slope: number;
}

/** The line's value at a bar index. */
export function lineValueAt(line: Trendline, index: number): number {
  return line.to.price + line.slope * (index - line.to.index);
}

/**
 * The trendlines a trader draws as of bar `asOf`: support through the last
 * two swing lows when the second is higher (a rising line), resistance
 * through the last two swing highs when the second is lower (a falling
 * line). Only swings confirmed by `asOf` are used.
 */
export function trendlinesAsOf(
  swings: readonly Swing[],
  asOf: number,
): Trendline[] {
  const known = swings.filter((s) => s.confirmedAt <= asOf);
  const lastTwo = (kind: Swing["kind"]) =>
    known.filter((s) => s.kind === kind).slice(-2);
  const out: Trendline[] = [];
  const [l1, l2] = lastTwo("LOW");
  if (
    l1 !== undefined &&
    l2 !== undefined &&
    l2.price > l1.price &&
    l2.index > l1.index
  )
    out.push({
      kind: "SUPPORT",
      from: { index: l1.index, price: l1.price, ts: l1.ts },
      to: { index: l2.index, price: l2.price, ts: l2.ts },
      slope: (l2.price - l1.price) / (l2.index - l1.index),
    });
  const [h1, h2] = lastTwo("HIGH");
  if (
    h1 !== undefined &&
    h2 !== undefined &&
    h2.price < h1.price &&
    h2.index > h1.index
  )
    out.push({
      kind: "RESISTANCE",
      from: { index: h1.index, price: h1.price, ts: h1.ts },
      to: { index: h2.index, price: h2.price, ts: h2.ts },
      slope: (h2.price - h1.price) / (h2.index - h1.index),
    });
  return out;
}

const IST_MS = 19_800_000;
/** Minutes since IST midnight of a bar's bucket start. */
export function istMinuteOfDay(ts: number): number {
  return Math.floor(((ts + IST_MS) % 86_400_000) / 60_000);
}

/**
 * The noise area's σ for the bar starting at `minuteOfDay` (IST) (Zarattini,
 * Aziz & Barbon 2024): the mean absolute move from each previous session's
 * open to the close of ITS bar at that same time of day, over the last
 * `lookback` sessions that have one. Matched by the clock, not by position:
 * a session missing a bar must not shift every later bar onto another time.
 * Null with fewer than `lookback` such sessions.
 */
export function noiseSigma(
  previousSessions: readonly (readonly LevelBar[])[],
  minuteOfDay: number,
  lookback = 14,
): number | null {
  let sum = 0;
  let n = 0;
  for (let i = previousSessions.length - 1; i >= 0 && n < lookback; i -= 1) {
    const day = previousSessions[i];
    const open = day?.[0]?.open;
    const bar = day?.find((b) => istMinuteOfDay(b.ts) === minuteOfDay);
    if (open === undefined || bar === undefined || !(open > 0)) continue;
    sum += Math.abs(bar.close / open - 1);
    n += 1;
  }
  return n < lookback ? null : sum / n;
}

/**
 * The noise area's bounds: the open — or yesterday's close, when the gap put
 * it further out — moved by σ. Inside is noise; a close outside is the
 * paper's sign of an imbalance.
 */
export function noiseBounds(
  open: number,
  prevClose: number,
  sigma: number,
): { upper: number; lower: number } {
  return {
    upper: Math.max(open, prevClose) * (1 + sigma),
    lower: Math.min(open, prevClose) * (1 - sigma),
  };
}

/** The candle patterns traders name, as read on one closed bar and the one before. */
export type CandlePatternKind =
  | "BULLISH_ENGULFING"
  | "BEARISH_ENGULFING"
  | "HAMMER"
  | "SHOOTING_STAR"
  | "INSIDE_BAR";

export interface CandlePattern {
  kind: CandlePatternKind;
  /** 1 bullish, −1 bearish, 0 none until it breaks (an inside bar). */
  direction: 1 | -1 | 0;
}

/**
 * The pattern bar `i` completes, or null. Bodies smaller than a third of the
 * bar's range cannot engulf; a hammer's lower wick is at least two thirds of
 * its range (a shooting star, mirrored).
 */
export function candlePatternAt(
  bars: readonly LevelBar[],
  i: number,
): CandlePattern | null {
  const bar = bars[i];
  const prev = bars[i - 1];
  if (bar === undefined || prev === undefined) return null;
  const range = bar.high - bar.low;
  if (!(range > 0)) return null;
  const body = Math.abs(bar.close - bar.open);
  const top = Math.max(bar.open, bar.close);
  const bottom = Math.min(bar.open, bar.close);
  const prevTop = Math.max(prev.open, prev.close);
  const prevBottom = Math.min(prev.open, prev.close);
  if (body >= range / 3) {
    if (
      prev.close < prev.open &&
      bar.close > bar.open &&
      top >= prevTop &&
      bottom <= prevBottom
    )
      return { kind: "BULLISH_ENGULFING", direction: 1 };
    if (
      prev.close > prev.open &&
      bar.close < bar.open &&
      top >= prevTop &&
      bottom <= prevBottom
    )
      return { kind: "BEARISH_ENGULFING", direction: -1 };
  }
  // A pin bar: a wick of at least two thirds of the range, the body and the
  // other wick squeezed into the remaining third.
  if (bottom - bar.low >= (2 / 3) * range - 1e-9)
    return { kind: "HAMMER", direction: 1 };
  if (bar.high - top >= (2 / 3) * range - 1e-9)
    return { kind: "SHOOTING_STAR", direction: -1 };
  if (bar.high < prev.high && bar.low > prev.low)
    return { kind: "INSIDE_BAR", direction: 0 };
  return null;
}

/** A double top or bottom, confirmed by a close through its neckline. */
export interface DoublePattern {
  kind: "DOUBLE_TOP" | "DOUBLE_BOTTOM";
  direction: 1 | -1;
  /** The two peaks (or troughs) and the swing between them. */
  first: Swing;
  second: Swing;
  neckline: number;
  /** Peak to neckline — the "measured move" traders project. */
  height: number;
  /** The bar whose close crossed the neckline. */
  confirmedAt: number;
}

/**
 * The double top or bottom that bar `i`'s close completes: the last two
 * swing highs (lows) known at `i`, within `tolerancePct` of each other, at
 * least `minBars` apart, with a swing low (high) between them; confirmed
 * when bar `i` is the first to close beyond that middle swing.
 */
export function doublePatternAt(
  bars: readonly LevelBar[],
  swings: readonly Swing[],
  i: number,
  tolerancePct = 0.1,
  minBars = 4,
): DoublePattern | null {
  const bar = bars[i];
  const prev = bars[i - 1];
  if (bar === undefined || prev === undefined) return null;
  const known = swings.filter((s) => s.confirmedAt <= i);
  for (const [peakKind, middleKind, direction] of [
    ["HIGH", "LOW", -1],
    ["LOW", "HIGH", 1],
  ] as const) {
    const peaks = known.filter((s) => s.kind === peakKind);
    const a = peaks.at(-2);
    const b = peaks.at(-1);
    if (a === undefined || b === undefined || b.index - a.index < minBars)
      continue;
    if (Math.abs(b.price - a.price) / a.price > tolerancePct / 100) continue;
    const middle = known
      .filter(
        (s) => s.kind === middleKind && s.index > a.index && s.index < b.index,
      )
      .sort((x, y) =>
        direction === -1 ? x.price - y.price : y.price - x.price,
      )[0];
    if (middle === undefined) continue;
    const neckline = middle.price;
    const crossed =
      direction === -1
        ? bar.close < neckline && prev.close >= neckline
        : bar.close > neckline && prev.close <= neckline;
    if (!crossed || i <= b.index) continue;
    return {
      kind: direction === -1 ? "DOUBLE_TOP" : "DOUBLE_BOTTOM",
      direction,
      first: a,
      second: b,
      neckline,
      height: Math.abs((a.price + b.price) / 2 - neckline),
      confirmedAt: i,
    };
  }
  return null;
}

// --- What the live chart is sent (PLAN.md 14.36) ---
// Shared by the API that builds it and the dashboard that draws it. Each
// item's `family` is the key of its verdict in `CHART_LEVEL_VERDICTS` or
// `CHART_TRADE_VERDICTS`.

export interface ChartSession {
  /** IST date, YYYY-MM-DD. */
  date: string;
  /** Regular-session 5m bars, oldest first. */
  bars: LevelBar[];
}

export interface ChartLevel {
  family: string;
  label: string;
  price: number;
}
export interface ChartZone {
  family: string;
  label: string;
  top: number;
  bottom: number;
  /** From this bar on (bucket start); to the last bar. */
  fromTs: number;
}
export interface ChartLine {
  family: string;
  label: string;
  from: { ts: number; price: number };
  to: { ts: number; price: number };
}
export interface ChartSeries {
  family: string;
  label: string;
  points: Array<{ ts: number; value: number }>;
}
export interface ChartMarker {
  family: string;
  label: string;
  ts: number;
  /** 1 bullish (drawn below the bar), −1 bearish (above), 0 neither. */
  direction: 1 | -1 | 0;
}

export interface ChartAnalysis {
  symbol: string;
  /** The session drawn — today's, or the latest one stored. */
  date: string | null;
  bars: LevelBar[];
  levels: ChartLevel[];
  zones: ChartZone[];
  lines: ChartLine[];
  series: ChartSeries[];
  markers: ChartMarker[];
  /**
   * The trend at the last bar, in words (PLAN.md 14.40): the close against
   * the EMA 20 and the EMA 20's slope over three bars — a description of
   * the chart, never a signal. Null where no trend is read (an option).
   */
  trend: { direction: "UP" | "DOWN" | "SIDEWAYS"; label: string } | null;
  /** What could not be drawn, and why. */
  notes: string[];
}
