import { computeCharges, type ChargeConfig } from "@neelkanth/broker";

/**
 * Option rates (design §6.1 step 10): ₹20 an order flat, STT 0.1% on the
 * sell, exchange 0.03503%, SEBI 0.0001%, GST 18%, stamp 0.003% on the buy.
 * The equity `DEFAULT_CHARGES` undercharge an option by about ₹50 a lot.
 * The same values as the golden-cross lab's `OPTION_CHARGES`, copied rather
 * than imported: that lab is uncommitted work of its own.
 */
export const BOOK_OPTION_CHARGES: ChargeConfig = {
  brokeragePerOrder: 20,
  brokeragePct: 1,
  sttPct: 0.001,
  exchangeTxnPct: 0.0003503,
  sebiPct: 0.000001,
  gstPct: 0.18,
  stampPct: 0.00003,
};

/** A buy of `qty` at `entry` and its sell at `exit`. */
export function roundTripCharges(entry: number, exit: number, qty: number): number {
  return (
    computeCharges(entry, qty, "BUY", BOOK_OPTION_CHARGES) +
    computeCharges(exit, qty, "SELL", BOOK_OPTION_CHARGES)
  );
}

/** The trade's rupees after charges. */
export function netPnl(entry: number, exit: number, qty: number): number {
  return (exit - entry) * qty - roundTripCharges(entry, exit, qty);
}

/**
 * How many lots to buy: the most whose loss at the stop, charges included,
 * stays within `riskBudget`, and whose cost, with the buy's charges, the
 * cash covers. Zero lots says which limit the first lot breaks.
 */
export function lotsFor(input: {
  entry: number;
  stop: number;
  lotSize: number;
  riskBudget: number;
  cash: number;
}): { lots: number; reason: null | "RISK_OVER_BUDGET" | "NO_CASH" } {
  const lossAtStop = (lots: number): number => {
    const qty = lots * input.lotSize;
    return (input.entry - input.stop) * qty + roundTripCharges(input.entry, input.stop, qty);
  };
  const cost = (lots: number): number => {
    const qty = lots * input.lotSize;
    return input.entry * qty + computeCharges(input.entry, qty, "BUY", BOOK_OPTION_CHARGES);
  };
  if (lossAtStop(1) > input.riskBudget) return { lots: 0, reason: "RISK_OVER_BUDGET" };
  if (cost(1) > input.cash) return { lots: 0, reason: "NO_CASH" };
  let lots = 1;
  while (lossAtStop(lots + 1) <= input.riskBudget && cost(lots + 1) <= input.cash) lots += 1;
  return { lots, reason: null };
}
