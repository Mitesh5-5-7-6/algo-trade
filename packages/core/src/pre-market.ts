import { z } from "zod";
import { TimestampSchema } from "./primitives.js";
import { heavyweightBreadth } from "./heavyweights.js";
import type { OvernightMove } from "./day-context.js";

/**
 * The pre-market check (PLAN.md 20.11, from the operator's
 * pre-market-checklist skill, 2026-11-30): four readings of the market's
 * mood before the open, each a signal and never a prediction.
 *
 * 1. Global: the US indices' overnight close-to-close moves (20.9). The skill
 *    reads US futures; FYERS carries none and the Yahoo exception covers the
 *    closes only, so futures wait on an operator decision.
 * 2. India VIX against the skill's line of 15.
 * 3. The gap: the skill reads GIFT Nifty, which FYERS does not carry. The
 *    index's current-month future has a pre-open session; its matched price
 *    against the future's own previous close is the same reading without
 *    the futures premium in it.
 * 4. Breadth: the index's heavyweights up against down. The skill reads all
 *    of NSE's advances and declines; FYERS has no breadth endpoint, and the
 *    heavyweights are what moves the index.
 *
 * Display only: nothing in the order path reads it.
 */

/** The skill's rule of thumb: India VIX above it is higher volatility. */
export const PRE_MARKET_VIX_LINE = 15;
/** A gap smaller than this, in percent, is a flat open (~26 NIFTY points). */
export const PRE_MARKET_FLAT_PCT = 0.1;

const DateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** One FYERS quote as the check reads it. */
export interface PreMarketQuote {
  last: number;
  prevClose: number;
}

export const UsReadingSchema = z.object({
  usDate: DateKey,
  spxChangePct: z.number(),
  ndxChangePct: z.number(),
  verdict: z.enum(["POSITIVE", "SELLING_PRESSURE", "MIXED"]),
});

export const VixReadingSchema = z.object({
  level: z.number().positive(),
  changePct: z.number(),
  verdict: z.enum(["HIGHER_VOLATILITY", "LOWER_VOLATILITY"]),
});

export const GapReadingSchema = z.object({
  underlying: z.string().min(1),
  future: z.string().min(1),
  futureLast: z.number().positive(),
  futurePrevClose: z.number().positive(),
  /** The future's move from its previous close, in percent. */
  gapPct: z.number(),
  indexPrevClose: z.number().positive().nullable(),
  /** The index's previous close moved by the gap: where it may open. */
  impliedOpen: z.number().positive().nullable(),
  /**
   * NO_PREOPEN_PRICE: the future still shows exactly its previous close —
   * no matched pre-open price had reached the quote.
   */
  verdict: z.enum(["GAP_UP", "GAP_DOWN", "FLAT", "NO_PREOPEN_PRICE"]),
});

export const BreadthReadingSchema = z.object({
  underlying: z.string().min(1),
  total: z.number().int().nonnegative(),
  up: z.number().int().nonnegative(),
  down: z.number().int().nonnegative(),
  flat: z.number().int().nonnegative(),
  verdict: z.enum(["BUYERS_STRONG", "SELLERS_STRONG", "EVEN"]),
});

export const PreMarketCheckSchema = z.object({
  /** The IST trading date. */
  date: DateKey,
  at: TimestampSchema,
  /** Before 09:15 the prices are the pre-open's; after, the open's. */
  basis: z.enum(["PRE_OPEN", "AT_OPEN"]),
  us: UsReadingSchema.nullable(),
  vix: VixReadingSchema.nullable(),
  gaps: z.array(GapReadingSchema),
  breadth: z.array(BreadthReadingSchema),
  overall: z.object({
    bullish: z.number().int().nonnegative(),
    bearish: z.number().int().nonnegative(),
    /** ALIGNED_*: every directional reading agrees (two at least). */
    verdict: z.enum(["ALIGNED_BULLISH", "ALIGNED_BEARISH", "MIXED", "TOO_FEW"]),
  }),
  /** What could not be read, and why. */
  notes: z.array(z.string().min(1)),
});
export type PreMarketCheck = z.infer<typeof PreMarketCheckSchema>;
export type GapReading = z.infer<typeof GapReadingSchema>;
export type BreadthReading = z.infer<typeof BreadthReadingSchema>;

export interface PreMarketInput {
  date: string;
  at: number;
  /** Minute of the IST day: before 09:15 is the pre-open. */
  istMinute: number;
  overnight: OvernightMove | null;
  /** Why there is no overnight reading, when it is not simply unkept. */
  overnightNote?: string;
  vix: PreMarketQuote | null;
  indices: ReadonlyArray<{
    underlying: string;
    /** The index's own quote, for its previous close. */
    index: PreMarketQuote | null;
    future: { symbol: string; quote: PreMarketQuote | null } | null;
  }>;
  /** Heavyweight quotes by symbol. */
  heavyweights: ReadonlyMap<string, PreMarketQuote>;
}

const OPEN_MINUTE = 9 * 60 + 15;
const pct = (last: number, prev: number): number =>
  ((last - prev) / prev) * 100;

export function buildPreMarketCheck(input: PreMarketInput): PreMarketCheck {
  const notes: string[] = [];

  let us: PreMarketCheck["us"] = null;
  if (input.overnight === null)
    notes.push(
      input.overnightNote ?? "no US overnight close is kept for today",
    );
  else {
    const { spxChangePct: spx, ndxChangePct: ndx } = input.overnight;
    us = {
      usDate: input.overnight.usDate,
      spxChangePct: spx,
      ndxChangePct: ndx,
      verdict:
        spx > 0 && ndx > 0
          ? "POSITIVE"
          : spx < 0 && ndx < 0
            ? "SELLING_PRESSURE"
            : "MIXED",
    };
  }

  let vix: PreMarketCheck["vix"] = null;
  if (input.vix === null || !(input.vix.last > 0))
    notes.push("FYERS gave no India VIX quote");
  else
    vix = {
      level: input.vix.last,
      changePct:
        input.vix.prevClose > 0 ? pct(input.vix.last, input.vix.prevClose) : 0,
      verdict:
        input.vix.last > PRE_MARKET_VIX_LINE
          ? "HIGHER_VOLATILITY"
          : "LOWER_VOLATILITY",
    };

  const gaps: GapReading[] = [];
  const breadth: BreadthReading[] = [];
  for (const entry of input.indices) {
    const q = entry.future?.quote ?? null;
    if (entry.future === null)
      notes.push(`no current-month ${entry.underlying} future in the master`);
    else if (q === null || !(q.last > 0) || !(q.prevClose > 0))
      notes.push(`FYERS gave no quote for ${entry.future.symbol}`);
    else {
      const gapPct = pct(q.last, q.prevClose);
      const indexPrev =
        entry.index !== null && entry.index.prevClose > 0
          ? entry.index.prevClose
          : null;
      gaps.push({
        underlying: entry.underlying,
        future: entry.future.symbol,
        futureLast: q.last,
        futurePrevClose: q.prevClose,
        gapPct,
        indexPrevClose: indexPrev,
        impliedOpen: indexPrev === null ? null : indexPrev * (1 + gapPct / 100),
        verdict:
          q.last === q.prevClose
            ? "NO_PREOPEN_PRICE"
            : gapPct >= PRE_MARKET_FLAT_PCT
              ? "GAP_UP"
              : gapPct <= -PRE_MARKET_FLAT_PCT
                ? "GAP_DOWN"
                : "FLAT",
      });
    }

    const read = heavyweightBreadth(entry.underlying, input.heavyweights);
    if (read === null)
      notes.push(`too few ${entry.underlying} heavyweight quotes for breadth`);
    else
      breadth.push({
        underlying: entry.underlying,
        total: read.total,
        up: read.up,
        down: read.down,
        flat: read.flat,
        verdict:
          read.up > read.down
            ? "BUYERS_STRONG"
            : read.down > read.up
              ? "SELLERS_STRONG"
              : "EVEN",
      });
  }

  const signs = [
    us?.verdict === "POSITIVE"
      ? 1
      : us?.verdict === "SELLING_PRESSURE"
        ? -1
        : 0,
    ...gaps.map((g) =>
      g.verdict === "GAP_UP" ? 1 : g.verdict === "GAP_DOWN" ? -1 : 0,
    ),
    ...breadth.map((b) =>
      b.verdict === "BUYERS_STRONG"
        ? 1
        : b.verdict === "SELLERS_STRONG"
          ? -1
          : 0,
    ),
  ];
  const bullish = signs.filter((s) => s > 0).length;
  const bearish = signs.filter((s) => s < 0).length;
  return {
    date: input.date,
    at: input.at,
    basis: input.istMinute < OPEN_MINUTE ? "PRE_OPEN" : "AT_OPEN",
    us,
    vix,
    gaps,
    breadth,
    overall: {
      bullish,
      bearish,
      verdict:
        bullish + bearish < 2
          ? "TOO_FEW"
          : bearish === 0
            ? "ALIGNED_BULLISH"
            : bullish === 0
              ? "ALIGNED_BEARISH"
              : "MIXED",
    },
    notes,
  };
}

/** True once every gap has a real pre-open (or open) price and VIX is read. */
export function preMarketComplete(check: PreMarketCheck): boolean {
  return (
    check.vix !== null &&
    check.gaps.length > 0 &&
    check.gaps.every((g) => g.verdict !== "NO_PREOPEN_PRICE")
  );
}

const signed = (n: number, digits = 2): string =>
  `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(digits)}`;
const grouped = (n: number): string =>
  n.toLocaleString("en-IN", { maximumFractionDigits: 0 });

const US_WORDS = {
  POSITIVE: "positive sentiment",
  SELLING_PRESSURE: "selling pressure",
  MIXED: "mixed",
} as const;
const GAP_WORDS = {
  GAP_UP: "possible gap-up",
  GAP_DOWN: "possible gap-down",
  FLAT: "flat open",
  NO_PREOPEN_PRICE: "no pre-open price yet",
} as const;
const BREADTH_WORDS = {
  BUYERS_STRONG: "buyers strong",
  SELLERS_STRONG: "sellers strong",
  EVEN: "even",
} as const;
const OVERALL_WORDS = {
  ALIGNED_BULLISH: "the readings agree: bullish",
  ALIGNED_BEARISH: "the readings agree: bearish",
  MIXED: "the readings point different ways",
  TOO_FEW: "too few directional readings to compare",
} as const;

/**
 * The check as plain lines — the Telegram message and the dashboard's text
 * are the same words.
 */
export function describePreMarketCheck(check: PreMarketCheck): string[] {
  const lines: string[] = [];
  lines.push(
    check.us === null
      ? "US overnight: not available"
      : `US overnight (${check.us.usDate}): S&P ${signed(check.us.spxChangePct)}%, Nasdaq ${signed(check.us.ndxChangePct)}% → ${US_WORDS[check.us.verdict]}`,
  );
  lines.push(
    check.vix === null
      ? "India VIX: not available"
      : `India VIX: ${check.vix.level.toFixed(2)} (${check.vix.verdict === "HIGHER_VOLATILITY" ? "above" : "below"} ${String(PRE_MARKET_VIX_LINE)}) → ${check.vix.verdict === "HIGHER_VOLATILITY" ? "higher" : "lower"} volatility`,
  );
  for (const g of check.gaps) {
    const name = g.underlying === "BANKNIFTY" ? "BANK NIFTY" : g.underlying;
    const open =
      g.impliedOpen === null || g.indexPrevClose === null
        ? ""
        : `, ~${grouped(g.impliedOpen)} vs ${grouped(g.indexPrevClose)} close (${signed(g.impliedOpen - g.indexPrevClose, 0)} pts)`;
    lines.push(
      `${name} gap (future ${check.basis === "PRE_OPEN" ? "pre-open" : "at the open"}): ${signed(g.gapPct)}%${open} → ${GAP_WORDS[g.verdict]}`,
    );
  }
  for (const b of check.breadth) {
    const name = b.underlying === "BANKNIFTY" ? "BANK NIFTY" : b.underlying;
    lines.push(
      `${name} heavyweights: ${String(b.up)} up, ${String(b.down)} down, ${String(b.flat)} flat of ${String(b.total)} → ${BREADTH_WORDS[b.verdict]}`,
    );
  }
  lines.push(`Overall: ${OVERALL_WORDS[check.overall.verdict]}.`);
  return lines;
}
