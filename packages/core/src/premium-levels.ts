import { z } from "zod";
import { greeksSnapshot, type OptionTerms } from "./greeks.js";

/**
 * A plan set on the index, carried onto an option's premium (PLAN.md 14.48,
 * virtual book design §6.1 step 6, paper strategy design D5).
 *
 * Each level is `P + Δ·d + ½Γ·d²` — P the premium paid, d the index level less
 * the spot, Δ and Γ the option's at P — to the tick. One function, used by the
 * PC run (`apps/api/src/virtual-book/premium.ts`) and by the Strategy Runner
 * where it prices the contract, so the two cannot carry a plan differently.
 */

export const PremiumLevelsSchema = z.object({
  /** The index level the premium was read against. */
  spot: z.number().positive(),
  /** Implied volatility, percent a year, read back from the premium. */
  iv: z.number().positive(),
  delta: z.number().min(-1).max(1),
  gamma: z.number().nonnegative(),
  /** The premium the levels are carried from. */
  entry: z.number().positive(),
  stop: z.number().positive(),
  target: z.number().positive(),
  /** The plan's other levels (the virtual book's T1, T3), nearest first. */
  marks: z.array(z.number().positive()),
});
export type PremiumLevels = z.infer<typeof PremiumLevelsSchema>;

/** NSE's option tick. */
export const OPTION_TICK = 0.05;

/**
 * The index's stop, target and marks as premiums, or null when they cannot be
 * traded: no IV can be read from the premium, the stop falls under a tick, or
 * the levels are not in order — stop < entry, and every target (the target
 * and the marks, nearest the spot first) above the entry and above the one
 * before it. A far stop or target breaks the order once the curve turns past
 * |Δ|/Γ, and a level on the wrong side of the spot breaks it at once.
 */
export function carryOntoPremium(
  terms: OptionTerms,
  market: { spot: number; premium: number; at: number },
  index: {
    stop: number;
    target: number;
    marks?: readonly number[] | undefined;
  },
  tick: number = OPTION_TICK,
): PremiumLevels | null {
  const snap = greeksSnapshot(terms, market);
  if (snap === null) return null;
  const toTick = (price: number): number =>
    Math.round(Math.round(price / tick) * tick * 100) / 100;
  const at = (level: number): number => {
    const d = level - market.spot;
    return toTick(market.premium + snap.delta * d + 0.5 * snap.gamma * d * d);
  };
  const stop = at(index.stop);
  if (!(stop >= tick && stop < market.premium)) return null;

  // Nearest the spot first: the order a favourable move reaches them in.
  const distance = (level: number) => Math.abs(level - market.spot);
  const targets = [index.target, ...(index.marks ?? [])].sort(
    (a, b) => distance(a) - distance(b),
  );
  let below = market.premium;
  for (const level of targets) {
    const premium = at(level);
    if (!(premium > below)) return null;
    below = premium;
  }
  return {
    spot: market.spot,
    iv: snap.iv,
    delta: snap.delta,
    gamma: snap.gamma,
    entry: market.premium,
    stop,
    target: at(index.target),
    marks: (index.marks ?? [])
      .slice()
      .sort((a, b) => distance(a) - distance(b))
      .map(at),
  };
}
