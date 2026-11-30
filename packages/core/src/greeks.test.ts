import { describe, expect, it } from "vitest";
import {
  greeksSnapshot,
  impliedVolatility,
  optionGreeks,
  optionPrice,
  premiumMove,
  yearsToExpiry,
  type OptionTerms,
} from "./greeks.js";

const DAY = 86_400_000;
// The textbook case (Hull): S = K = 100, one year, r = 5%, vol = 20%.
const textbook = { spot: 100, strike: 100, years: 1, vol: 0.2, rate: 0.05 };

describe("option Greeks (PLAN.md 14.29)", () => {
  it("prices the textbook call and put", () => {
    expect(optionPrice({ ...textbook, optionType: "CE" })).toBeCloseTo(
      10.4506,
      3,
    );
    expect(optionPrice({ ...textbook, optionType: "PE" })).toBeCloseTo(
      5.5735,
      3,
    );
  });

  it("gives the textbook Greeks, theta a day and vega a volatility point", () => {
    const call = optionGreeks({ ...textbook, optionType: "CE" });
    expect(call.delta).toBeCloseTo(0.6368, 3);
    expect(call.gamma).toBeCloseTo(0.01876, 4);
    expect(call.vega).toBeCloseTo(0.3752, 3);
    expect(call.thetaPerDay).toBeCloseTo(-6.414 / 365, 4);
    const put = optionGreeks({ ...textbook, optionType: "PE" });
    expect(put.delta).toBeCloseTo(-0.3632, 3);
    expect(put.thetaPerDay).toBeCloseTo(-1.658 / 365, 4);
  });

  it("keeps put-call parity", () => {
    const call = optionPrice({ ...textbook, optionType: "CE" });
    const put = optionPrice({ ...textbook, optionType: "PE" });
    expect(call - put).toBeCloseTo(100 - 100 * Math.exp(-0.05), 6);
  });

  it("reads the IV back from the premium it priced", () => {
    const input = {
      optionType: "PE" as const,
      spot: 25850,
      strike: 25900,
      years: 3 / 365,
    };
    const premium = optionPrice({ ...input, vol: 0.137 });
    expect(impliedVolatility({ ...input, premium })).toBeCloseTo(0.137, 5);
  });

  it("finds no IV in a premium at or below the option's value with no time left", () => {
    // A 25,000 call with the index at 25,850 is worth at least ~850.
    expect(
      impliedVolatility({
        optionType: "CE",
        spot: 25850,
        strike: 25000,
        years: 1 / 365,
        premium: 840,
      }),
    ).toBeNull();
  });

  it("an in-the-money call has more delta than ATM, and ATM more than out-of-the-money", () => {
    const at = (strike: number) =>
      optionGreeks({
        optionType: "CE",
        spot: 25850,
        strike,
        years: 8 / 365,
        vol: 0.12,
      }).delta;
    expect(at(25800)).toBeGreaterThan(at(25850));
    expect(at(25850)).toBeGreaterThan(at(25900));
  });

  it("an expiry-day option loses far more a day than one eight days out", () => {
    const theta = (days: number) =>
      optionGreeks({
        optionType: "CE",
        spot: 25850,
        strike: 25850,
        years: days / 365,
        vol: 0.12,
      }).thetaPerDay;
    expect(theta(1)).toBeLessThan(2 * theta(8));
  });

  it("never lets time to expiry fall below a minute", () => {
    expect(yearsToExpiry(1_000, 2_000)).toBeGreaterThan(0);
  });
});

describe("greeksSnapshot and premiumMove", () => {
  const now = Date.UTC(2026, 10, 30, 4, 5); // 09:35 IST
  const terms: OptionTerms = {
    optionType: "CE",
    strike: 25850,
    expiry: now + 8 * DAY,
  };
  const priced = (spot: number, at: number, vol: number) =>
    optionPrice({
      optionType: "CE",
      spot,
      strike: 25850,
      years: yearsToExpiry(terms.expiry, at),
      vol,
    });

  it("reads delta, theta, vega and IV in percent from a premium", () => {
    const snap = greeksSnapshot(terms, {
      spot: 25850,
      premium: priced(25850, now, 0.12),
      at: now,
    });
    expect(snap).not.toBeNull();
    expect(snap?.iv).toBeCloseTo(12, 3);
    expect(snap?.delta).toBeGreaterThan(0.5);
    expect(snap?.thetaPerDay).toBeLessThan(0);
    expect(snap?.daysToExpiry).toBeCloseTo(8, 6);
  });

  it("has no reading after expiry or without a premium", () => {
    expect(
      greeksSnapshot(terms, {
        spot: 25850,
        premium: 100,
        at: terms.expiry + 1,
      }),
    ).toBeNull();
    expect(
      greeksSnapshot(terms, { spot: 25850, premium: 0, at: now }),
    ).toBeNull();
  });

  it("splits the premium's change into index, time and IV parts that add up", () => {
    const later = now + 3 * 3_600_000;
    const atBuy = greeksSnapshot(terms, {
      spot: 25850,
      premium: priced(25850, now, 0.12),
      at: now,
    });
    const live = greeksSnapshot(terms, {
      spot: 25910,
      premium: priced(25910, later, 0.11),
      at: later,
    });
    if (atBuy === null || live === null) throw new Error("no snapshot");
    const move = premiumMove(terms, atBuy, live);
    expect(move.index).toBeGreaterThan(0); // the index rose: a call gains
    expect(move.time).toBeLessThan(0); // three hours of decay
    expect(move.volatility).toBeLessThan(0); // IV fell a point
    expect(move.index + move.time + move.volatility).toBeCloseTo(move.total, 3);
  });
});
