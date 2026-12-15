import { z } from "zod";

/**
 * A named risk book (PLAN.md 14.48, design 2026-12-15 D2, the operator's
 * decision): a set of strategies held to their own money envelope instead of
 * the global one.
 *
 * The rule elsewhere is that a strategy's limits may only be stricter than
 * the global limits (plan/14 §4, `resolve-limits.ts`). The operator chose,
 * for the virtual book, its own ₹40,000 and its own loss stop, apart from the
 * 16 in everything: so a book is not an override of the global envelope but a
 * second one beside it. The Risk Engine checks a book's strategies against
 * the book alone, with the same fail-closed checks; the 16 are checked as
 * before and never see the book's trades. The kill switch and PAUSE are
 * account-wide and stop both.
 */

/** The broker's charge model, as `@neelkanth/broker`'s `ChargeConfig`. */
export const ChargeRatesSchema = z.object({
  brokeragePerOrder: z.number().nonnegative(),
  brokeragePct: z.number().nonnegative(),
  sttPct: z.number().nonnegative(),
  exchangeTxnPct: z.number().nonnegative(),
  sebiPct: z.number().nonnegative(),
  gstPct: z.number().nonnegative(),
  stampPct: z.number().nonnegative(),
});
export type ChargeRates = z.infer<typeof ChargeRatesSchema>;

export const RiskBookSchema = z.object({
  name: z.string().min(1),
  /** The book's own money, rupees: what its open positions may tie up. */
  capital: z.number().positive(),
  /** The most one trade may lose at its stop, charges included, rupees. */
  riskPerTrade: z.number().positive(),
  /** Lots one trade may buy, at most. */
  maxLotsPerTrade: z.number().int().positive(),
  /** Open positions one of the book's strategies may hold: one per side. */
  maxOpenPerStrategy: z.number().int().positive(),
  /** The book stops for the day once this many of its trades closed at a loss; 0: never. */
  maxLosingTradesPerDay: z.number().int().nonnegative(),
  /** The charges a trade's loss at its stop is counted with. */
  charges: ChargeRatesSchema,
});
export type RiskBook = z.infer<typeof RiskBookSchema>;

/** A book's state now, as the Risk Engine reads it. */
export interface RiskBookState {
  /** Positions the signal's own strategy holds open. */
  strategyOpenPositions: number;
  /** What the book's open positions cost to enter, rupees. */
  investedValue: number;
  /** The book's realized P&L today, after charges, rupees. */
  realizedToday: number;
  /** The book's trades closed today at a net loss. */
  losingTradesToday: number;
}

/**
 * NSE option rates (virtual book design §6.1 step 10): ₹20 an order flat,
 * STT 0.1% on the sell, exchange 0.03503%, SEBI 0.0001%, GST 18%, stamp
 * 0.003% on the buy. The PC run's money book sizes with these.
 */
export const OPTION_CHARGE_RATES: ChargeRates = {
  brokeragePerOrder: 20,
  brokeragePct: 1,
  sttPct: 0.001,
  exchangeTxnPct: 0.0003503,
  sebiPct: 0.000001,
  gstPct: 0.18,
  stampPct: 0.00003,
};

/**
 * The virtual book, as the operator decided (2026-12-08, 14.48): ₹40,000 of
 * its own, ₹1,000 risk a trade with charges, one lot, one open per side (one
 * strategy per side), done for the day after two losing trades.
 */
export const VIRTUAL_BOOK_RISK: RiskBook = {
  name: "VIRTUAL_BOOK",
  capital: 40_000,
  riskPerTrade: 1_000,
  maxLotsPerTrade: 1,
  maxOpenPerStrategy: 1,
  maxLosingTradesPerDay: 2,
  charges: OPTION_CHARGE_RATES,
};

/** Every book a strategy may name, by name. */
export const RISK_BOOKS: Readonly<Record<string, RiskBook>> = {
  [VIRTUAL_BOOK_RISK.name]: VIRTUAL_BOOK_RISK,
};

/** The book a name names; throws on one that does not exist, so it fails closed. */
export function riskBookNamed(name: string): RiskBook {
  const book = RISK_BOOKS[name];
  if (book === undefined) throw new Error(`no risk book named ${name}`);
  return book;
}
