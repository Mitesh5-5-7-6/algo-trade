import { describe, expect, it } from "vitest";
import type { Position } from "@neelkanth/core";
import {
  expiryCloseTs,
  optionTermsOf,
  planExpirySettlements,
  settlementValue,
} from "./expiry-settlement.js";

/** 23 Nov 2026 15:40 IST — the expiry FYERS stamps on a BANK NIFTY monthly. */
const EXPIRY = Date.UTC(2026, 10, 23, 10, 10);
const CLOSE = Date.UTC(2026, 10, 23, 10, 0); // 15:30 IST

const position = (over: Partial<Position> = {}): Position => ({
  positionId: "pos_bn",
  symbol: "NSE:BANKNIFTY26NOV62700CE",
  strategyId: "str_bn",
  side: "LONG",
  qty: 90,
  avgEntryPrice: 414.91,
  status: "OPEN",
  realizedPnl: 0,
  unrealizedPnl: 0,
  openedAt: Date.UTC(2026, 10, 19, 8, 5),
  mode: "paper",
  ...over,
});

describe("expiry settlement (PLAN.md 14.32)", () => {
  it("reads underlying, strike and side from monthly and weekly symbols", () => {
    expect(optionTermsOf("NSE:BANKNIFTY26NOV62700CE")).toEqual({
      underlying: "BANKNIFTY",
      index: "NSE:NIFTYBANK-INDEX",
      strike: 62_700,
      optionType: "CE",
    });
    expect(optionTermsOf("NSE:NIFTY26D0125850PE")).toEqual({
      underlying: "NIFTY",
      index: "NSE:NIFTY50-INDEX",
      strike: 25_850,
      optionType: "PE",
    });
    expect(optionTermsOf("NSE:NIFTY50-INDEX")).toBeNull();
    expect(optionTermsOf("NSE:RELIANCE-EQ")).toBeNull();
    expect(optionTermsOf("NSE:NIFTY26DECFUT")).toBeNull();
  });

  it("values a call and a put on the index close, ₹0 out of the money", () => {
    expect(settlementValue("CE", 62_700, 62_609.2)).toBe(0);
    expect(settlementValue("CE", 62_500, 62_609.2)).toBe(109.2);
    expect(settlementValue("PE", 62_700, 62_609.2)).toBe(90.8);
    expect(settlementValue("PE", 62_500, 62_609.2)).toBe(0);
  });

  it("settles the 19 Nov BANK NIFTY call at 0, in the book and the orders alike", async () => {
    const { settlements, skipped } = await planExpirySettlements({
      now: Date.UTC(2026, 10, 30, 12, 0),
      mode: "paper",
      positions: [position()],
      ports: {
        expiryOf: () => Promise.resolve(EXPIRY),
        indexCloseOn: () => Promise.resolve(62_609.2),
      },
    });
    expect(skipped).toEqual([]);
    expect(settlements).toHaveLength(1);
    const s = settlements[0];
    expect(s?.value).toBe(0);
    expect(s?.order).toMatchObject({
      orderId: "expiry:pos_bn",
      side: "SELL",
      qty: 90,
      status: "FILLED",
      exitReason: "EXPIRY",
      filledPrice: 0,
      filledAt: CLOSE,
      charges: 0,
      slippage: 0,
    });
    // Reconciliation compares exactly these fields: they must agree.
    expect(s?.book).toMatchObject({
      clientOrderId: s?.order.orderId,
      brokerOrderId: s?.order.brokerOrderId,
      status: "FILLED",
      filledPrice: 0,
      filledQty: 90,
      filledAt: CLOSE,
      charges: 0,
      slippage: 0,
    });
    expect(s?.fill).toMatchObject({
      exitReason: "EXPIRY",
      filledPrice: 0,
      qty: 90,
    });
  });

  it("waits for the expiry's own close, and skips what it cannot value", async () => {
    const plan = (
      now: number,
      over: { expiry?: number | null; close?: number | null },
    ) =>
      planExpirySettlements({
        now,
        mode: "paper",
        positions: [
          position(),
          position({ positionId: "pos_eq", symbol: "NSE:SBIN-EQ" }),
        ],
        ports: {
          expiryOf: () =>
            Promise.resolve(over.expiry === undefined ? EXPIRY : over.expiry),
          indexCloseOn: () =>
            Promise.resolve(over.close === undefined ? 62_000 : over.close),
        },
      });
    expect((await plan(EXPIRY - 60_000, {})).settlements).toHaveLength(0);
    const unknown = await plan(EXPIRY + 60_000, { expiry: null });
    expect(unknown.skipped[0]?.reason).toMatch(/expiry is not known/);
    const noClose = await plan(EXPIRY + 60_000, { close: null });
    expect(noClose.skipped[0]?.reason).toMatch(
      /no NSE:NIFTYBANK-INDEX close is stored for 2026-11-23/,
    );
    // The stock is not an option: never touched.
    expect(unknown.skipped).toHaveLength(1);
  });

  it("writes no paper book entry in live mode — the exchange settles there", async () => {
    const { settlements } = await planExpirySettlements({
      now: EXPIRY + 3_600_000,
      mode: "live",
      positions: [position({ mode: "live" })],
      ports: {
        expiryOf: () => Promise.resolve(EXPIRY),
        indexCloseOn: () => Promise.resolve(62_800),
      },
    });
    expect(settlements[0]?.book).toBeNull();
    expect(settlements[0]?.value).toBe(100);
  });

  it("closes on the expiry's own date at 15:30 IST", () => {
    expect(expiryCloseTs(EXPIRY)).toBe(CLOSE);
  });
});
