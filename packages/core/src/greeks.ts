import { z } from "zod";
import { TimestampSchema } from "./primitives.js";

/**
 * Option Greeks for a bought index option (PLAN.md 14.29, operator decision
 * 2026-11-30): how its premium answers the index moving (delta, gamma), time
 * passing (theta) and implied volatility changing (vega).
 *
 * Black-Scholes on the index spot. FYERS's option chain carries no IV, so it
 * is read back from the contract's own premium (`impliedVolatility`) — the
 * same model both ways, which keeps the Greeks consistent with the price the
 * operator actually sees. Two simplifications, both small next to the
 * bid/ask on an index option: no dividend yield, and a flat interest rate.
 *
 * Display only. Nothing in the order path reads these numbers.
 */

/** India's short-dated government rate, roughly; intraday Greeks barely move with it. */
export const RISK_FREE_RATE = 0.065;

const DAY_MS = 86_400_000;
const YEAR_MS = 365 * DAY_MS;
/** One minute: keeps the formulas finite in an expiry's last moments. */
const MIN_YEARS = 60_000 / YEAR_MS;
/** The widest IV searched, 500% a year — far past any index option. */
const MAX_VOL = 5;
const MIN_VOL = 0.001;

export type OptionSide = "CE" | "PE";

/** What identifies the option: its side, strike and expiry (epoch ms). */
export interface OptionTerms {
  optionType: OptionSide;
  strike: number;
  expiry: number;
}

/** Calendar time to expiry in years, never below one minute. */
export function yearsToExpiry(expiry: number, now: number): number {
  return Math.max(MIN_YEARS, (expiry - now) / YEAR_MS);
}

/** Standard normal density. */
function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

/**
 * Standard normal cumulative distribution — Abramowitz & Stegun 26.2.17,
 * absolute error below 7.5e-8, far inside a premium's 0.05 tick.
 */
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const poly =
    t *
    (0.31938153 +
      t *
        (-0.356563782 +
          t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const tail = normPdf(x) * poly;
  return x >= 0 ? 1 - tail : tail;
}

interface PricingInput {
  optionType: OptionSide;
  spot: number;
  strike: number;
  /** Years to expiry. */
  years: number;
  /** Volatility as a fraction a year (0.12 = 12%). */
  vol: number;
  rate?: number;
}

function d1d2(input: PricingInput): { d1: number; d2: number } {
  const rate = input.rate ?? RISK_FREE_RATE;
  const root = input.vol * Math.sqrt(input.years);
  const d1 =
    (Math.log(input.spot / input.strike) +
      (rate + (input.vol * input.vol) / 2) * input.years) /
    root;
  return { d1, d2: d1 - root };
}

/** The Black-Scholes premium. */
export function optionPrice(input: PricingInput): number {
  const rate = input.rate ?? RISK_FREE_RATE;
  const { d1, d2 } = d1d2(input);
  const discountedStrike = input.strike * Math.exp(-rate * input.years);
  return input.optionType === "CE"
    ? input.spot * normCdf(d1) - discountedStrike * normCdf(d2)
    : discountedStrike * normCdf(-d2) - input.spot * normCdf(-d1);
}

export interface Greeks {
  /** Premium change for a 1-point index move (a put's is negative). */
  delta: number;
  /** Delta's change for a 1-point index move. */
  gamma: number;
  /** Premium change over one calendar day, everything else held (negative for a buyer). */
  thetaPerDay: number;
  /** Premium change for a 1-point change in IV (12% → 13%). */
  vega: number;
}

export function optionGreeks(input: PricingInput): Greeks {
  const rate = input.rate ?? RISK_FREE_RATE;
  const { d1, d2 } = d1d2(input);
  const rootT = Math.sqrt(input.years);
  const discountedStrike = input.strike * Math.exp(-rate * input.years);
  const decay = (-input.spot * normPdf(d1) * input.vol) / (2 * rootT);
  const thetaPerYear =
    input.optionType === "CE"
      ? decay - rate * discountedStrike * normCdf(d2)
      : decay + rate * discountedStrike * normCdf(-d2);
  return {
    delta: input.optionType === "CE" ? normCdf(d1) : normCdf(d1) - 1,
    gamma: normPdf(d1) / (input.spot * input.vol * rootT),
    thetaPerDay: thetaPerYear / 365,
    vega: (input.spot * normPdf(d1) * rootT) / 100,
  };
}

/**
 * The volatility at which the model price equals `premium`, as a fraction a
 * year; null when there is none to read — the premium at or below what the
 * option is worth with no time value left, or above anything the model can
 * reach. Bisection: the price rises with volatility, so it cannot miss.
 */
export function impliedVolatility(
  input: Omit<PricingInput, "vol"> & { premium: number },
): number | null {
  const rate = input.rate ?? RISK_FREE_RATE;
  const discountedStrike = input.strike * Math.exp(-rate * input.years);
  const floor =
    input.optionType === "CE"
      ? Math.max(0, input.spot - discountedStrike)
      : Math.max(0, discountedStrike - input.spot);
  if (!(input.premium > floor)) return null;
  const at = (vol: number): number => optionPrice({ ...input, vol });
  let low = MIN_VOL;
  let high = MAX_VOL;
  if (at(high) < input.premium || at(low) > input.premium) return null;
  for (let i = 0; i < 100 && high - low > 1e-7; i += 1) {
    const mid = (low + high) / 2;
    if (at(mid) < input.premium) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

/** One reading of an option's Greeks: what it was priced at, and when. */
export const GreeksSnapshotSchema = z.object({
  at: TimestampSchema,
  /** The index price the reading used. */
  spot: z.number().positive(),
  premium: z.number().positive(),
  /** Implied volatility, percent a year, read back from the premium. */
  iv: z.number().positive(),
  delta: z.number().min(-1).max(1),
  gamma: z.number().nonnegative(),
  thetaPerDay: z.number(),
  vega: z.number().nonnegative(),
  daysToExpiry: z.number().nonnegative(),
});
export type GreeksSnapshot = z.infer<typeof GreeksSnapshotSchema>;

/**
 * The Greeks of `terms` at `spot` and `premium`, or null when no IV can be
 * read from the premium (see `impliedVolatility`) or an input is unusable.
 */
export function greeksSnapshot(
  terms: OptionTerms,
  market: { spot: number; premium: number; at: number; rate?: number },
): GreeksSnapshot | null {
  if (
    !(market.spot > 0) ||
    !(market.premium > 0) ||
    !(terms.strike > 0) ||
    terms.expiry <= market.at
  )
    return null;
  const years = yearsToExpiry(terms.expiry, market.at);
  const base = {
    optionType: terms.optionType,
    spot: market.spot,
    strike: terms.strike,
    years,
    ...(market.rate === undefined ? {} : { rate: market.rate }),
  };
  const vol = impliedVolatility({ ...base, premium: market.premium });
  if (vol === null) return null;
  const greeks = optionGreeks({ ...base, vol });
  return {
    at: market.at,
    spot: market.spot,
    premium: market.premium,
    iv: vol * 100,
    delta: greeks.delta,
    gamma: greeks.gamma,
    thetaPerDay: greeks.thetaPerDay,
    vega: greeks.vega,
    daysToExpiry: (terms.expiry - market.at) / DAY_MS,
  };
}

/**
 * Where a premium's change since the buy came from, in premium points:
 * the index moving, time passing, and IV changing. Each part is the model's
 * price difference with only that input changed, in that order, so the three
 * add up to the whole change.
 */
export const PremiumMoveSchema = z.object({
  index: z.number(),
  time: z.number(),
  volatility: z.number(),
  total: z.number(),
});
export type PremiumMove = z.infer<typeof PremiumMoveSchema>;

export function premiumMove(
  terms: OptionTerms,
  atBuy: GreeksSnapshot,
  now: GreeksSnapshot,
  rate?: number,
): PremiumMove {
  const price = (spot: number, at: number, ivPct: number): number =>
    optionPrice({
      optionType: terms.optionType,
      spot,
      strike: terms.strike,
      years: yearsToExpiry(terms.expiry, at),
      vol: ivPct / 100,
      ...(rate === undefined ? {} : { rate }),
    });
  const start = price(atBuy.spot, atBuy.at, atBuy.iv);
  const indexMoved = price(now.spot, atBuy.at, atBuy.iv);
  const timePassed = price(now.spot, now.at, atBuy.iv);
  const ivChanged = price(now.spot, now.at, now.iv);
  return {
    index: indexMoved - start,
    time: timePassed - indexMoved,
    volatility: ivChanged - timePassed,
    total: now.premium - atBuy.premium,
  };
}

/**
 * A card's Greeks as the API serves them: at the buy, now, and what moved
 * the premium between the two. `note` says what is missing and why.
 */
export const CardGreeksSchema = z.object({
  atBuy: GreeksSnapshotSchema.nullable(),
  now: GreeksSnapshotSchema.nullable(),
  move: PremiumMoveSchema.nullable(),
  note: z.string().min(1).nullable(),
});
export type CardGreeks = z.infer<typeof CardGreeksSchema>;
