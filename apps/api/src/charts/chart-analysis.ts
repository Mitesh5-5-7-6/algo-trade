import {
  candlePatternAt,
  dailyLevels,
  CHART_PATTERN_NAMES,
  chartPatternOutcome,
  detectChartPatterns,
  failedBreakout,
  istMinuteOfDay,
  lineValueAt,
  noiseBounds,
  noiseSigma,
  roundLevelsNear,
  roundStepFor,
  sessionLevels,
  swingPoints,
  trendlinesAsOf,
  type ChartAnalysis,
  type ChartPatternKind,
  type ChartPatternStatus,
  type ChartSession,
  type LevelBar,
  type PatternLine,
} from "@neelkanth/core";

export type { ChartAnalysis, ChartSession } from "@neelkanth/core";

/**
 * What the live chart draws over a symbol's 5m candles (PLAN.md 14.36): the
 * 14.35 levels, lines, areas and patterns, from the same `@neelkanth/core`
 * definitions the backtest judged. Each item carries its `family`, which is
 * the key of its verdict in `CHART_LEVEL_VERDICTS` / `CHART_TRADE_VERDICTS`.
 *
 * Pure: the route loads the bars, this arranges them. Display only.
 */

const IST = 19_800_000;
const DAY = 86_400_000;
const istDate = (ts: number): string =>
  new Date(ts + IST).toISOString().slice(0, 10);
const minuteOf = (ts: number): number =>
  Math.floor(((ts + IST) % DAY) / 60_000);

/** 5m bars grouped into IST regular sessions (09:15–15:25), oldest first. */
export function chartSessions(bars: readonly LevelBar[]): ChartSession[] {
  const byDay = new Map<string, LevelBar[]>();
  for (const b of [...bars].sort((x, y) => x.ts - y.ts)) {
    const m = minuteOf(b.ts);
    if (m < 9 * 60 + 15 || m > 15 * 60 + 25) continue;
    const date = istDate(b.ts);
    const day = byDay.get(date) ?? [];
    day.push({
      ts: b.ts,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
    });
    byDay.set(date, day);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, dayBars]) => ({ date, bars: dayBars }));
}

function ema(closes: readonly number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  let e: number | null = null;
  for (const c of closes) {
    e = e === null ? c : c * k + e * (1 - k);
    out.push(e);
  }
  return out;
}

/** Wilder's ATR(14), bars oldest first. */
function atrSeries(bars: readonly LevelBar[], period = 14): number[] {
  const out: number[] = [];
  let atr: number | null = null;
  bars.forEach((b, i) => {
    const prev = bars[i - 1];
    const tr =
      prev === undefined
        ? b.high - b.low
        : Math.max(
            b.high - b.low,
            Math.abs(b.high - prev.close),
            Math.abs(b.low - prev.close),
          );
    atr = atr === null ? tr : (atr * (period - 1) + tr) / period;
    out.push(atr);
  });
  return out;
}

const NAMES: Readonly<Record<string, string>> = {
  BULLISH_ENGULFING: "Bullish engulfing",
  BEARISH_ENGULFING: "Bearish engulfing",
  HAMMER: "Hammer",
  SHOOTING_STAR: "Shooting star",
  INSIDE_BAR: "Inside bar",
};

/** Where a confirmed chart pattern stands, in words (PLAN.md 14.41). */
const PATTERN_STATUS: Readonly<Record<ChartPatternStatus, string>> = {
  CONFIRMED: "live, neither stop nor target reached",
  TARGET_HIT: "target reached",
  STOPPED: "stopped out",
  FAILED: "failed, closed back inside",
  EXPIRED: "expired, neither reached in 72 bars",
};

/** The line a pattern's close went through, in words. */
function brokenLine(kind: ChartPatternKind, direction: 1 | -1): string {
  if (kind.includes("DOUBLE") || kind.includes("SHOULDERS"))
    return "the neckline";
  if (kind === "ASC_TRIANGLE") return "the flat top";
  if (kind === "DESC_TRIANGLE") return "the flat bottom";
  if (kind.includes("FLAG")) return "the flag";
  return direction === 1 ? "the upper line" : "the lower line";
}

/**
 * The chart for `symbol` from its recent sessions (the last is drawn).
 * `index` decides whether levels and patterns are drawn: they were tested on
 * the index, not on option premiums.
 */
export function chartAnalysis(
  symbol: string,
  sessions: readonly ChartSession[],
  index: boolean,
): ChartAnalysis {
  const today = sessions.at(-1);
  const empty: ChartAnalysis = {
    symbol,
    date: today?.date ?? null,
    bars: today?.bars ?? [],
    levels: [],
    zones: [],
    lines: [],
    series: [],
    markers: [],
    trend: null,
    notes: [],
  };
  if (today === undefined || today.bars.length === 0)
    return { ...empty, notes: ["no 5m bars are stored for this symbol yet"] };
  if (!index) return empty;

  const bars = today.bars;
  const first = bars[0];
  const last = bars.at(-1);
  if (first === undefined || last === undefined) return empty;
  const out: ChartAnalysis = { ...empty };
  const level = (family: string, label: string, price: number) =>
    out.levels.push({ family, label, price });

  // --- Levels from the previous session ---
  const prev = sessions.at(-2);
  if (prev === undefined || prev.bars.length === 0)
    out.notes.push(
      "no previous session is stored: no previous-day levels, pivots, CPR or Camarilla",
    );
  else {
    const d = dailyLevels({
      high: Math.max(...prev.bars.map((b) => b.high)),
      low: Math.min(...prev.bars.map((b) => b.low)),
      close: prev.bars.at(-1)?.close ?? 0,
    });
    level("PREV_DAY", "PDH", d.pdh);
    level("PREV_DAY", "PDL", d.pdl);
    level("PREV_DAY", "PDC", d.pdc);
    level("FLOOR_PIVOTS", "P", d.pivot);
    level("FLOOR_PIVOTS", "R1", d.r1);
    level("FLOOR_PIVOTS", "S1", d.s1);
    level("FLOOR_PIVOTS", "R2", d.r2);
    level("FLOOR_PIVOTS", "S2", d.s2);
    out.zones.push({
      family: "CPR",
      label: `CPR ${d.cprWidthPct.toFixed(2)}% wide`,
      top: d.tc,
      bottom: d.bc,
      fromTs: first.ts,
    });
    level("CAMARILLA", "H3", d.camH3);
    level("CAMARILLA", "L3", d.camL3);
    level("CAMARILLA", "H4", d.camH4);
    level("CAMARILLA", "L4", d.camL4);
  }

  // --- The previous week's high and low ---
  const weekOf = (date: string) => {
    const t = new Date(`${date}T00:00:00Z`);
    t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
    return t.toISOString().slice(0, 10);
  };
  const thisWeek = weekOf(today.date);
  const earlier = sessions
    .slice(0, -1)
    .filter((s) => weekOf(s.date) !== thisWeek);
  const lastWeekKey =
    earlier.length > 0 ? weekOf(earlier.at(-1)?.date ?? today.date) : null;
  const lastWeek = earlier.filter((s) => weekOf(s.date) === lastWeekKey);
  if (lastWeek.length > 0) {
    level(
      "PREV_WEEK",
      "PWH",
      Math.max(...lastWeek.flatMap((s) => s.bars.map((b) => b.high))),
    );
    level(
      "PREV_WEEK",
      "PWL",
      Math.min(...lastWeek.flatMap((s) => s.bars.map((b) => b.low))),
    );
  }

  // --- The session's own levels and areas ---
  const s = sessionLevels(bars);
  if (s !== null) {
    level("TODAY_OPEN", "Open", s.open);
    if (s.orHigh !== null && s.orLow !== null)
      out.zones.push({
        family: "OPENING_RANGE_15",
        label: "Opening range (15 min)",
        top: s.orHigh,
        bottom: s.orLow,
        fromTs: first.ts,
      });
    if (s.ibHigh !== null && s.ibLow !== null) {
      level("INITIAL_BALANCE", "IB high", s.ibHigh);
      level("INITIAL_BALANCE", "IB low", s.ibLow);
    }
  }
  const step = roundStepFor(last.close);
  for (const r of roundLevelsNear(last.close, step, 2))
    level("ROUND_NUMBERS", String(r), r);

  // --- Structure: swing levels and trendlines known at the last bar ---
  const lastIndex = bars.length - 1;
  const swings = swingPoints(bars, 2).filter((w) => w.confirmedAt <= lastIndex);
  const lastHigh = swings.filter((w) => w.kind === "HIGH").at(-1);
  const lastLow = swings.filter((w) => w.kind === "LOW").at(-1);
  if (lastHigh !== undefined)
    level("SWING_LEVELS", "Swing high", lastHigh.price);
  if (lastLow !== undefined) level("SWING_LEVELS", "Swing low", lastLow.price);
  for (const line of trendlinesAsOf(swings, lastIndex)) {
    // A line ends where a close broke it: a support price has fallen below
    // is not support any more, and drawing it on would say it is.
    let end = lastIndex;
    for (let j = line.to.index + 1; j <= lastIndex; j += 1) {
      const close = bars[j]?.close;
      if (close === undefined) continue;
      const value = lineValueAt(line, j);
      if (line.kind === "SUPPORT" ? close < value : close > value) {
        end = j;
        break;
      }
    }
    const broken = end < lastIndex;
    const endBar = bars[end] ?? last;
    out.lines.push({
      family: "TRENDLINES",
      label: `${line.kind === "SUPPORT" ? "Rising support" : "Falling resistance"}${broken ? " (broken)" : ""}`,
      from: { ts: line.from.ts, price: line.from.price },
      to: { ts: endBar.ts, price: lineValueAt(line, end) },
    });
  }

  // --- Moving averages over the stored sessions, drawn for today ---
  const allBars = sessions.flatMap((x) => x.bars);
  const offset = allBars.length - bars.length;
  for (const period of [9, 20, 21]) {
    const values = ema(
      allBars.map((b) => b.close),
      period,
    );
    out.series.push({
      family: period === 20 ? "EMA20" : "EMA_CROSS",
      label: `EMA ${String(period)}`,
      points: bars.map((b, j) => ({
        ts: b.ts,
        value: values[offset + j] ?? b.close,
      })),
    });
  }

  // --- The trend, in words (PLAN.md 14.40): the close against the EMA 20
  // and its slope over three bars — what the chart shows, not a signal ---
  const e20 = ema(
    allBars.map((b) => b.close),
    20,
  );
  const atr = atrSeries(allBars);
  const at = (j: number) => offset + j;
  {
    const j = bars.length - 1;
    const e = e20[at(j)] ?? last.close;
    const slope = e - (e20[at(j) - 3] ?? e);
    const fromOpen = ((last.close / first.open - 1) * 100).toFixed(2);
    out.trend =
      last.close < e && slope < 0
        ? {
            direction: "DOWN",
            label: `down — below a falling EMA 20 (${fromOpen}% on the day)`,
          }
        : last.close > e && slope > 0
          ? {
              direction: "UP",
              label: `up — above a rising EMA 20 (${fromOpen}% on the day)`,
            }
          : {
              direction: "SIDEWAYS",
              label: `sideways — around a flat EMA 20 (${fromOpen}% on the day)`,
            };
  }

  // --- The noise area (Zarattini, Aziz & Barbon 2024) ---
  const history = sessions.slice(0, -1).map((x) => x.bars);
  const prevClose = prev?.bars.at(-1)?.close ?? first.open;
  const upper: Array<{ ts: number; value: number }> = [];
  const lower: Array<{ ts: number; value: number }> = [];
  for (const b of bars) {
    const sigma = noiseSigma(history, istMinuteOfDay(b.ts));
    if (sigma === null) continue;
    const bound = noiseBounds(first.open, prevClose, sigma);
    upper.push({ ts: b.ts, value: bound.upper });
    lower.push({ ts: b.ts, value: bound.lower });
  }
  if (upper.length > 0) {
    out.series.push({
      family: "NOISE_AREA",
      label: "Noise area top",
      points: upper,
    });
    out.series.push({
      family: "NOISE_AREA",
      label: "Noise area bottom",
      points: lower,
    });
  } else out.notes.push("the noise area needs 14 earlier sessions of 5m bars");

  // --- Patterns on today's bars ---
  for (let j = 1; j < bars.length; j += 1) {
    const bar = bars[j];
    if (bar === undefined) continue;
    // A candle counts only when the bar is at least half the recent average
    // range — the rule the 14.39 test used; a tiny bar's shape is noise. Named
    // with the trend it formed in: a hammer below a falling EMA 20 is not the
    // textbook bottom (on NIFTY it was followed by more fall 69% of the time).
    const c = candlePatternAt(bars, j);
    const big = bar.high - bar.low >= 0.5 * (atr[at(j)] ?? 0);
    if (c !== null && big) {
      const e = e20[at(j)] ?? bar.close;
      const slope = e - (e20[at(j) - 3] ?? e);
      const context =
        bar.close < e && slope < 0
          ? " in a downtrend"
          : bar.close > e && slope > 0
            ? " in an uptrend"
            : "";
      out.markers.push({
        family: `${c.kind} candle`,
        label: `${NAMES[c.kind] ?? c.kind}${context}`,
        ts: bar.ts,
        direction: c.direction,
      });
    }
  }

  // --- Skill 1's chart patterns (PLAN.md 14.41): found on the whole stored
  // run (a pattern may start the day before), drawn when its close through
  // the line came today — its lines, stop and target, and where it stands ---
  for (const s of detectChartPatterns(allBars)) {
    if (s.index < offset) continue;
    const name = CHART_PATTERN_NAMES[s.kind];
    const tsOf = (i: number) => allBars[i]?.ts ?? last.ts;
    /** A line's start moved to today's first bar when it began earlier. */
    const fromToday = (l: PatternLine) => {
      if (l.from.index >= offset) return l.from;
      const span = l.to.index - l.from.index;
      const slope = span === 0 ? 0 : (l.to.price - l.from.price) / span;
      return {
        index: offset,
        price: l.from.price + slope * (offset - l.from.index),
      };
    };
    for (const l of s.lines) {
      const from = fromToday(l);
      out.lines.push({
        family: s.kind,
        label: `${name} ${l.label}`,
        from: { ts: tsOf(from.index), price: from.price },
        to: { ts: tsOf(l.to.index), price: l.to.price },
      });
    }
    const outcome = chartPatternOutcome(allBars, s);
    const end = tsOf(outcome.index ?? allBars.length - 1);
    for (const [what, price] of [
      ["stop", s.stop],
      ["target", s.target],
    ] as const)
      out.lines.push({
        family: s.kind,
        label: `${name} ${what}`,
        from: { ts: tsOf(s.index), price },
        to: { ts: end, price },
      });
    out.markers.push({
      family: s.kind,
      label: `${name}: closed ${s.direction === 1 ? "above" : "below"} ${brokenLine(s.kind, s.direction)} — ${PATTERN_STATUS[outcome.status]}`,
      ts: tsOf(s.index),
      direction: s.direction,
    });
    const trap = failedBreakout(allBars, atr, s);
    if (trap !== null)
      out.markers.push({
        family: s.kind,
        label: `${name}: the break failed — closed back inside (the "trap")`,
        ts: tsOf(trap.index),
        direction: trap.direction,
      });
  }
  const e9 = out.series.find((x) => x.label === "EMA 9")?.points ?? [];
  const e21 = out.series.find((x) => x.label === "EMA 21")?.points ?? [];
  for (let j = 1; j < Math.min(e9.length, e21.length); j += 1) {
    const now = (e9[j]?.value ?? 0) - (e21[j]?.value ?? 0);
    const before = (e9[j - 1]?.value ?? 0) - (e21[j - 1]?.value ?? 0);
    const point = e9[j];
    if (point === undefined) continue;
    if (now > 0 && before <= 0)
      out.markers.push({
        family: "EMA9 x EMA21 cross",
        label: "EMA 9 crosses above 21",
        ts: point.ts,
        direction: 1,
      });
    if (now < 0 && before >= 0)
      out.markers.push({
        family: "EMA9 x EMA21 cross",
        label: "EMA 9 crosses below 21",
        ts: point.ts,
        direction: -1,
      });
  }
  return out;
}
