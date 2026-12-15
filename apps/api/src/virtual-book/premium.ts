import { carryOntoPremium, OPTION_TICK } from "@neelkanth/core";
import type { Side } from "./settings.js";

/** One option contract the book can buy. */
export interface OptionContract {
  symbol: string;
  strike: number;
  /** Expiry, epoch ms: 15:30 IST of the expiry day. */
  expiry: number;
  optionType: Side;
  lotSize: number;
}

/** A plan carried onto the option's premium by its Greeks at the entry. */
export interface PremiumPlan {
  /** Implied volatility, percent a year, read back from the entry premium. */
  iv: number;
  delta: number;
  gamma: number;
  entry: number;
  stop: number;
  t1: number;
  t2: number;
  t3: number;
}

/**
 * The index's stop and targets as premiums (design §6.1 step 6): each is
 * `P + Δ·d + ½Γ·d²`, d the index level less the spot, to the 0.05 tick.
 * Null when no IV can be read from the premium, a level falls under a tick,
 * or the levels are not in order — stop < entry < T1 < T2 < T3 — which a
 * far stop gives once the curve turns past |Δ|/Γ.
 *
 * `carryOntoPremium` in core, which the paper strategy's runner uses too
 * (PLAN.md 14.48.5), so the PC run and the paper strategy carry a plan alike.
 */
export function premiumPlan(
  contract: OptionContract,
  market: { spot: number; premium: number; at: number },
  index: { stop: number; t1: number; t2: number; t3: number },
): PremiumPlan | null {
  const carried = carryOntoPremium(
    {
      optionType: contract.optionType,
      strike: contract.strike,
      expiry: contract.expiry,
    },
    market,
    { stop: index.stop, target: index.t2, marks: [index.t1, index.t3] },
    OPTION_TICK,
  );
  if (carried === null) return null;
  // Nearest first, so T1 then T3; and T2 between them, as before the move.
  const [t1, t3] = carried.marks;
  if (t1 === undefined || t3 === undefined) return null;
  if (!(t1 < carried.target && carried.target < t3)) return null;
  return {
    iv: carried.iv,
    delta: carried.delta,
    gamma: carried.gamma,
    entry: carried.entry,
    stop: carried.stop,
    t1,
    t2: carried.target,
    t3,
  };
}

/** FYERS's weekly month codes: 1–9, then O, N, D. */
const MONTHS: Record<string, number> = {
  "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8, "9": 9,
  O: 10, N: 11, D: 12,
};

/**
 * A weekly NIFTY option's terms from its FYERS symbol,
 * `NSE:NIFTY{YY}{M}{DD}{strike}{CE|PE}` — used where no symbol master
 * holds the contract any more (a past day's stored bars). Null for a monthly
 * symbol (`NSE:NIFTY26DEC…`), whose expiry day the symbol does not carry.
 */
export function parseWeeklyOption(
  symbol: string,
  lotSize: number,
): OptionContract | null {
  const match = /^NSE:NIFTY(\d{2})([1-9OND])(\d{2})(\d+)(CE|PE)$/.exec(symbol);
  if (match === null) return null;
  const [, yy, m, dd, strike, type] = match;
  const month = MONTHS[m ?? ""];
  if (month === undefined) return null;
  const date = `20${yy ?? ""}-${String(month).padStart(2, "0")}-${dd ?? ""}`;
  const expiry = Date.parse(`${date}T15:30:00+05:30`);
  // A day the month does not have (the 32nd, 30 February) rolls over.
  if (
    !Number.isFinite(expiry) ||
    new Date(expiry + 19_800_000).toISOString().slice(0, 10) !== date
  )
    return null;
  return {
    symbol,
    strike: Number(strike),
    expiry,
    optionType: type as Side,
    lotSize,
  };
}
