import {
  istDateKey,
  startOfDayIST,
  type Order,
  type Position,
  type TradeMode,
} from "@neelkanth/core";
import type { EventPayload } from "@neelkanth/contracts";
import type { PaperBrokerOrderDoc } from "@neelkanth/db";

/**
 * Settling an option held past its expiry (PLAN.md 14.32).
 *
 * An expired contract never trades again, so a position in one can never be
 * exited the ordinary way: no price arrives, the exit cannot fire, and the
 * position sits open for ever — the BANK NIFTY 62,700 call bought on
 * 19 Nov 2026 did exactly that, and its loss was never booked. The exchange
 * settles an index option at expiry on the index's close: a call is worth
 * close − strike, a put strike − close, and an out-of-the-money one ₹0.
 *
 * The settlement is recorded the way a fill is, in every place a fill is:
 * the paper broker's book and the trading orders carry the same values (so
 * reconciliation agrees with itself), and an ORDER_FILLED with exit reason
 * EXPIRY closes the position and the trade through their own engines.
 * Charges at exercise are not modelled — ₹0 for one that expires worthless.
 */

/** The index each option underlying settles on. */
const SETTLES_ON: Readonly<Record<string, string>> = {
  NIFTY: "NSE:NIFTY50-INDEX",
  BANKNIFTY: "NSE:NIFTYBANK-INDEX",
  FINNIFTY: "NSE:FINNIFTY-INDEX",
  MIDCPNIFTY: "NSE:MIDCPNIFTY-INDEX",
};

/** The exchange's close, 15:30 IST, on an expiry's own date. */
const CLOSE_MINUTE = 15 * 60 + 30;

export interface OptionTermsFromSymbol {
  underlying: string;
  /** The index it settles on. */
  index: string;
  strike: number;
  optionType: "CE" | "PE";
}

/**
 * Underlying, strike and side from an NSE index option symbol — monthly
 * (`NSE:BANKNIFTY26NOV62700CE`) or weekly (`NSE:NIFTY26D0125850CE`: year,
 * month code, day). The expiry is NOT read from it: a monthly symbol does not
 * carry the day, and a holiday moves it.
 */
export function optionTermsOf(symbol: string): OptionTermsFromSymbol | null {
  const m = /^NSE:([A-Z]+)\d{2}(?:[A-Z]{3}|[1-9OND]\d{2})(\d+)(CE|PE)$/.exec(
    symbol,
  );
  if (m === null) return null;
  const [, underlying = "", strike = "", side = ""] = m;
  const index = SETTLES_ON[underlying];
  if (index === undefined) return null;
  return {
    underlying,
    index,
    strike: Number(strike),
    optionType: side as "CE" | "PE",
  };
}

/** What the option is worth at expiry on the index's close, to the paisa. */
export function settlementValue(
  optionType: "CE" | "PE",
  strike: number,
  indexClose: number,
): number {
  const value = optionType === "CE" ? indexClose - strike : strike - indexClose;
  return Math.max(0, Math.round(value * 100) / 100);
}

/** The exchange's close on the expiry's date, epoch ms. */
export function expiryCloseTs(expiry: number): number {
  return startOfDayIST(expiry) + CLOSE_MINUTE * 60_000;
}

export interface ExpirySettlement {
  position: Position;
  /** The expiry the settlement used, epoch ms. */
  expiry: number;
  index: string;
  indexClose: number;
  value: number;
  /** The paper book entry (absent in live: the exchange settles there). */
  book: PaperBrokerOrderDoc | null;
  order: Order;
  fill: EventPayload<"ORDER_FILLED">;
}

export interface ExpirySettlementPorts {
  /** When the position's contract expires, epoch ms, or null when unknown. */
  expiryOf(symbol: string): Promise<number | null>;
  /** The index's last price at or before the close on the expiry date. */
  indexCloseOn(index: string, expiry: number): Promise<number | null>;
}

/**
 * The settlements due now, and what could not be settled and why. Pure in
 * everything but its two lookups; nothing is written here.
 */
export async function planExpirySettlements(input: {
  now: number;
  mode: TradeMode;
  positions: readonly Position[];
  ports: ExpirySettlementPorts;
}): Promise<{
  settlements: ExpirySettlement[];
  skipped: Array<{ positionId: string; symbol: string; reason: string }>;
}> {
  const settlements: ExpirySettlement[] = [];
  const skipped: Array<{ positionId: string; symbol: string; reason: string }> =
    [];
  for (const position of input.positions) {
    if (position.status !== "OPEN" || position.qty <= 0) continue;
    const terms = optionTermsOf(position.symbol);
    if (terms === null) continue; // not an index option
    const expiry = await input.ports.expiryOf(position.symbol);
    if (expiry === null) {
      skipped.push({
        positionId: position.positionId,
        symbol: position.symbol,
        reason: "its expiry is not known (not in the master, no trade card)",
      });
      continue;
    }
    const closeTs = expiryCloseTs(expiry);
    // Settled once the expiry's own session has closed — never before.
    if (input.now < Math.max(expiry, closeTs)) continue;
    const indexClose = await input.ports.indexCloseOn(terms.index, expiry);
    if (indexClose === null) {
      skipped.push({
        positionId: position.positionId,
        symbol: position.symbol,
        reason: `no ${terms.index} close is stored for ${istDateKey(expiry)}`,
      });
      continue;
    }
    const value = settlementValue(terms.optionType, terms.strike, indexClose);
    const orderId = `expiry:${position.positionId}`;
    const side = position.side === "LONG" ? "SELL" : "BUY";
    const reason = `expired ${istDateKey(expiry)}: ${terms.index} closed ${String(indexClose)} against the ${String(terms.strike)} ${terms.optionType}`;
    const order: Order = {
      orderId,
      signalId: orderId,
      strategyId: position.strategyId,
      symbol: position.symbol,
      side,
      qty: position.qty,
      type: "MARKET",
      positionId: position.positionId,
      exitReason: "EXPIRY",
      status: "FILLED",
      mode: input.mode,
      brokerOrderId: orderId,
      slippage: 0,
      charges: 0,
      filledPrice: value,
      filledAt: closeTs,
      createdAt: input.now,
    };
    settlements.push({
      position,
      expiry,
      index: terms.index,
      indexClose,
      value,
      book:
        input.mode === "paper"
          ? {
              clientOrderId: orderId,
              brokerOrderId: orderId,
              symbol: position.symbol,
              side,
              qty: position.qty,
              type: "MARKET",
              status: "FILLED",
              filledPrice: value,
              filledQty: position.qty,
              slippage: 0,
              charges: 0,
              filledAt: closeTs,
              reason,
              recordedAt: input.now,
            }
          : null,
      order,
      fill: {
        orderId,
        signalId: orderId,
        strategyId: position.strategyId,
        symbol: position.symbol,
        side,
        qty: position.qty,
        filledPrice: value,
        slippage: 0,
        charges: 0,
        exitReason: "EXPIRY",
        filledAt: closeTs,
        mode: input.mode,
        ts: input.now,
      },
    });
  }
  return { settlements, skipped };
}
