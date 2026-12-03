import {
  CHART_CPR_WIDTH_FINDINGS,
  CHART_LEVEL_VERDICTS,
  CHART_PATTERN_KINDS,
  CHART_PATTERN_NAMES,
  CHART_PATTERN_VERDICTS,
  CHART_TRADE_VERDICTS,
  type ChartAnalysis,
} from "@neelkanth/core";

export type { ChartAnalysis };

/**
 * The live charts' pure parts (PLAN.md 14.36): what each toggle draws, what
 * the 14.35 backtest said about it, and how ticks build the forming bar.
 */

const IST_SECONDS = 19_800;
const BAR_MS = 300_000;

/**
 * lightweight-charts reads UTC seconds and prints them as UTC; shifting by
 * IST's offset makes the axis read the exchange's clock.
 */
export function chartTime(ts: number): number {
  return Math.floor(ts / 1000) + IST_SECONDS;
}

/** A bar as the chart draws it. */
export interface ChartBar {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/**
 * The forming 5m bar after a tick: a new bar when the tick opens a new
 * bucket, the same bar widened otherwise; null for a tick at or before the
 * last closed bar — the stored bars already say what happened then.
 */
export function mergeTick(
  forming: ChartBar | null,
  tick: { ltp: number; ts: number },
  lastClosedTs: number | null,
): ChartBar | null {
  const bucket = Math.floor(tick.ts / BAR_MS) * BAR_MS;
  if (lastClosedTs !== null && bucket <= lastClosedTs) return null;
  if (forming === null || bucket > forming.ts)
    return {
      ts: bucket,
      open: tick.ltp,
      high: tick.ltp,
      low: tick.ltp,
      close: tick.ltp,
    };
  if (bucket < forming.ts) return forming;
  return {
    ...forming,
    high: Math.max(forming.high, tick.ltp),
    low: Math.min(forming.low, tick.ltp),
    close: tick.ltp,
  };
}

/** A toggle: the families it draws, its colour, and whether it starts on. */
export interface ChartGroup {
  id: string;
  label: string;
  families: readonly string[];
  color: string;
  on: boolean;
}

export const CHART_GROUPS: readonly ChartGroup[] = [
  {
    id: "prevDay",
    label: "Previous day & week",
    families: ["PREV_DAY", "PREV_WEEK"],
    color: "#eeb653",
    on: true,
  },
  {
    id: "pivots",
    label: "Pivots & CPR",
    families: ["FLOOR_PIVOTS", "CPR"],
    color: "#8f97f9",
    on: true,
  },
  {
    id: "camarilla",
    label: "Camarilla",
    families: ["CAMARILLA"],
    color: "#c792ea",
    on: false,
  },
  {
    id: "today",
    label: "Open, opening range, IB",
    families: ["TODAY_OPEN", "OPENING_RANGE_15", "INITIAL_BALANCE"],
    color: "#3ecf8e",
    on: true,
  },
  {
    id: "round",
    label: "Round numbers",
    families: ["ROUND_NUMBERS"],
    color: "#656c8a",
    on: false,
  },
  {
    id: "structure",
    label: "Swings & trendlines",
    families: ["SWING_LEVELS", "TRENDLINES"],
    color: "#fdf8ee",
    on: true,
  },
  {
    id: "averages",
    label: "EMA 20 (and 9 / 21)",
    families: ["EMA20", "EMA_CROSS"],
    color: "#949edc",
    on: true,
  },
  {
    id: "noise",
    label: "Noise area",
    families: ["NOISE_AREA"],
    color: "#f16f7b",
    on: false,
  },
  {
    id: "patterns",
    label: "Patterns",
    families: ["PATTERNS"],
    color: "#c9cde4",
    // Off by default (PLAN.md 14.40): on 5-minute index bars a candle's shape
    // said almost nothing about the next half hour (14.39).
    on: false,
  },
  {
    id: "chartPatterns",
    label: "Chart patterns",
    // Skill 1's eleven (PLAN.md 14.41): each drawn with its lines, stop,
    // target and where it stands; the legend leads with what the test found.
    families: CHART_PATTERN_KINDS,
    color: "#5ec4d6",
    on: true,
  },
];

/** Whether a family is drawn under the groups switched on. */
export function familyOn(family: string, on: ReadonlySet<string>): boolean {
  const group = CHART_GROUPS.find((g) =>
    g.families.includes(isPattern(family) ? "PATTERNS" : family),
  );
  return group !== undefined && on.has(group.id);
}

/** A marker's family names a pattern or a cross, not a level. */
export function isPattern(family: string): boolean {
  return family.endsWith(" candle") || family.endsWith(" cross");
}

/** The group's colour for a family. */
export function colorOf(family: string): string {
  return (
    CHART_GROUPS.find((g) =>
      g.families.includes(isPattern(family) ? "PATTERNS" : family),
    )?.color ?? "#9aa1c0"
  );
}

/** What the backtest found, for the legend under a chart. */
export interface Verdict {
  family: string;
  /** True only when it beat chance (levels) or made money (trades) in both periods. */
  proven: boolean;
  text: string;
}

const PATTERN_FAMILIES = [
  "BULLISH_ENGULFING candle",
  "BEARISH_ENGULFING candle",
  "HAMMER candle",
  "SHOOTING_STAR candle",
  "EMA9 x EMA21 cross",
] as const;

/**
 * What 14.39 found for candles on 5-minute NIFTY and BANK NIFTY bars — the
 * reason the chart draws them as plain dots, never as up or down arrows.
 */
export const CANDLE_FINDING =
  "Over 14 months, candle patterns on 5-minute NIFTY and BANK NIFTY bars went the textbook way 44–57% of the time half an hour later — with the trend or against it — about a coin flip, and none paid for an option after costs. A hammer after a fall on NIFTY was followed by MORE fall: right 31% of the time on the test months (PLAN.md 14.39). They are names for shapes, not signals.";

/** What 14.41 found for skill 1's chart patterns, all eleven together. */
export const CHART_PATTERN_FINDING =
  'Over 14 months of 5-minute NIFTY and BANK NIFTY bars, random walks built from the same bars drew each of these shapes about as often as the real market did (0.5–1.2 times as often; flags twice as often on the random ones). Bought as options after costs, all eleven together: profit factor 0.74 on the learn months and 1.05 on the test months for NIFTY, 0.96 and 1.19 for BANK NIFTY; not one pattern made money in both periods with significance (Holm p 1.000), with the trend filter, a 2:1 reward, a shorter flag target or the failed-break "trap" (PLAN.md 14.41). They mark shapes, not an edge.';

/** The verdicts behind a group, from the generated 14.35 and 14.41 results. */
export function verdictsFor(group: ChartGroup): Verdict[] {
  const out: Verdict[] = [];
  if (group.id === "chartPatterns") {
    out.push({
      family: "Chart patterns",
      proven: false,
      text: CHART_PATTERN_FINDING,
    });
    for (const kind of CHART_PATTERN_KINDS) {
      const v = CHART_PATTERN_VERDICTS[kind];
      if (v !== undefined)
        out.push({
          family: CHART_PATTERN_NAMES[kind],
          proven: v.tradable,
          text: v.summary,
        });
    }
    return out;
  }
  if (group.id === "patterns")
    out.push({
      family: "Candle patterns",
      proven: false,
      text: CANDLE_FINDING,
    });
  const families = group.id === "patterns" ? PATTERN_FAMILIES : group.families;
  for (const family of families) {
    const level = CHART_LEVEL_VERDICTS[family];
    if (level !== undefined)
      out.push({ family, proven: level.reacts, text: level.summary });
    const tradeKeys = [`${family} bounce`, `${family} break`, family];
    for (const key of tradeKeys) {
      const t = CHART_TRADE_VERDICTS[key];
      if (t !== undefined)
        out.push({
          family: key,
          proven: t.tradable,
          text: `trading it: ${t.summary}`,
        });
    }
  }
  if (group.id === "pivots")
    out.push({
      family: "CPR width",
      proven: false,
      text: `"Narrow CPR = trend day" did not hold: ${CHART_CPR_WIDTH_FINDINGS.join("; ")}`,
    });
  return out;
}

/** The family names as the legend shows them. */
export function familyLabel(family: string): string {
  return family
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/^\w/, (c) => c.toUpperCase());
}

/**
 * The option to chart: the newest open option position, else today's newest
 * trade card on a contract — null when nothing was bought.
 */
export function optionToChart(
  positions: ReadonlyArray<{ symbol: string; openedAt: number }>,
  cards: ReadonlyArray<{ contract: string | null; ts: number; basis: string }>,
): string | null {
  const isOption = (s: string) => /\d+(CE|PE)$/.test(s);
  const held = positions
    .filter((p) => isOption(p.symbol))
    .sort((a, b) => b.openedAt - a.openedAt)[0];
  if (held !== undefined) return held.symbol;
  const card = [...cards]
    .filter(
      (c) =>
        c.contract !== null &&
        isOption(c.contract) &&
        c.basis === "OPTION_STRATEGY",
    )
    .sort((a, b) => b.ts - a.ts)[0];
  return card?.contract ?? null;
}
