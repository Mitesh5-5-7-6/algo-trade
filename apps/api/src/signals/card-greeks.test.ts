import { describe, expect, it } from "vitest";
import {
  optionPrice,
  yearsToExpiry,
  type Signal,
  type TradeCard,
} from "@neelkanth/core";
import {
  cardGreeks,
  cardWithGreeks,
  estimateDelta,
  greeksAtBuy,
} from "./card-greeks.js";

const DAY = 86_400_000;
const ts = Date.UTC(2026, 10, 30, 4, 5); // 09:35 IST
const expiry = ts + 8 * DAY;
const premiumAt = (spot: number, at: number, vol: number): number =>
  optionPrice({
    optionType: "CE",
    spot,
    strike: 25850,
    years: yearsToExpiry(expiry, at),
    vol,
  });

const card = (over: Partial<TradeCard> = {}): TradeCard => ({
  signalId: "sig_1",
  strategyId: "strat_1",
  strategyName: "NIFTY Momentum",
  ts,
  basis: "OPTION_STRATEGY",
  underlying: "NSE:NIFTY50-INDEX",
  direction: "BULLISH",
  contract: "NSE:NIFTY26D0825850CE",
  optionType: "CE",
  strike: 25850,
  expiry,
  lotSize: 65,
  action: "BUY",
  entry: premiumAt(25850, ts, 0.12),
  stopLoss: 150,
  target: 260,
  stopPoints: 50,
  targetPoints: 60,
  rewardRisk: 1.2,
  estimated: false,
  assumedDelta: null,
  index: null,
  reason: "momentum",
  note: null,
  ...over,
});

describe("cardGreeks (PLAN.md 14.29)", () => {
  it("shows the Greeks at the buy and live, and splits the premium's move", () => {
    const later = ts + 2 * 3_600_000;
    const base = card();
    const stored = { ...base, greeksAtBuy: greeksAtBuy(base, 25850, ts) };
    const greeks = cardGreeks({
      card: stored,
      now: later,
      marketOpen: true,
      spot: 25900,
      premium: premiumAt(25900, later, 0.12),
      closed: false,
    });
    expect(greeks?.atBuy?.iv).toBeCloseTo(12, 2);
    expect(greeks?.now?.delta).toBeGreaterThan(greeks?.atBuy?.delta ?? 1);
    expect(greeks?.move?.index).toBeGreaterThan(0);
    expect(greeks?.move?.time).toBeLessThan(0);
    expect(greeks?.note).toBeNull();
  });

  it("works the buy's Greeks out from the stored bars for an older card", () => {
    const greeks = cardGreeks({
      card: card(),
      now: ts + 60_000,
      marketOpen: true,
      spot: 25850,
      premium: premiumAt(25850, ts + 60_000, 0.12),
      spotAtCard: 25850,
      closed: false,
    });
    expect(greeks?.atBuy?.spot).toBe(25850);
    expect(greeks?.atBuy?.at).toBe(ts);
  });

  it("says why the live Greeks are missing", () => {
    const at = (over: {
      marketOpen?: boolean;
      premium?: number | null;
      closed?: boolean;
    }) =>
      cardGreeks({
        card: { ...card(), greeksAtBuy: null },
        now: ts + 60_000,
        marketOpen: over.marketOpen ?? true,
        spot: 25850,
        premium: over.premium === undefined ? 200 : over.premium,
        closed: over.closed ?? false,
      });
    expect(at({ marketOpen: false })?.note).toContain("market is closed");
    expect(at({ premium: null })?.note).toContain("no live premium");
    expect(at({ closed: true })?.note).toContain("trade is closed");
    expect(at({ closed: true })?.note).toContain(
      "no IV could be read from the buy price",
    );
  });

  it("has nothing to show for a card that is not on an option", () => {
    expect(
      cardGreeks({
        card: card({
          optionType: null,
          strike: null,
          expiry: null,
          contract: null,
        }),
        now: ts,
        marketOpen: true,
        spot: 25850,
        premium: null,
        closed: false,
      }),
    ).toBeUndefined();
  });
});

describe("the card's estimates at the contract's own delta (PLAN.md 14.30)", () => {
  // A BANK NIFTY ORB buy at 62,100 (stop 62,000, target 62,300), suggested as
  // the 62,100 call six days out, priced at 18% IV.
  const at = Date.UTC(2026, 10, 18, 5, 0);
  const call = {
    symbol: "NSE:BANKNIFTY26NOV62100CE",
    kind: "OPTION" as const,
    lotSize: 30,
    tickSize: 0.05,
    underlying: "BANKNIFTY",
    expiry: at + 6 * DAY,
    strike: 62_100,
    optionType: "CE" as const,
  };
  const premium = optionPrice({
    optionType: "CE",
    spot: 62_100,
    strike: 62_100,
    years: yearsToExpiry(call.expiry, at),
    vol: 0.18,
  });
  const orb: Signal = {
    signalId: "sig_orb",
    strategyId: "str_orb",
    symbol: "NSE:NIFTYBANK-INDEX",
    side: "BUY",
    confidence: 0.7,
    stopLoss: 62_000,
    target: 62_300,
    reason: "close above the opening-range high",
    contextSnapshot: {
      price: 62_100,
      indicators: {},
      session: "open",
      sentiment: 0,
    },
    ts: at,
  };
  const context = { strategyName: "BANK NIFTY ORB", contract: call, premium };

  it("rebuilds an index strategy's premium stop and target at the real delta", () => {
    const made = cardWithGreeks(orb, context, 62_100, at);
    const delta = made?.delta ?? 0;
    expect(delta).toBeGreaterThan(0.5); // an ATM call's delta is a little over 0.5
    expect(made?.card.assumedDelta).toBe(delta);
    expect(made?.card.stopLoss).toBeCloseTo(premium - 100 * delta, 1);
    expect(made?.card.target).toBeCloseTo(premium + 200 * delta, 1);
    expect(made?.card.greeksAtBuy?.iv).toBeCloseTo(18, 1);
  });

  it("keeps the assumed delta when no IV can be read", () => {
    const made = cardWithGreeks(orb, context, null, at);
    expect(made?.delta).toBeUndefined();
    expect(made?.card.assumedDelta).toBe(0.5);
    expect(made?.card.greeksAtBuy).toBeNull();
  });

  it("uses no delta under 0.05, and a put's as a positive number", () => {
    const snap = (delta: number) => ({
      at,
      spot: 1,
      premium: 1,
      iv: 10,
      delta,
      gamma: 0,
      thetaPerDay: 0,
      vega: 0,
      daysToExpiry: 1,
    });
    expect(estimateDelta(snap(0.03))).toBeUndefined();
    expect(estimateDelta(snap(-0.456))).toBe(0.46);
    expect(estimateDelta(null)).toBeUndefined();
  });
});
