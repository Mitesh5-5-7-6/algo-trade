import { describe, expect, it } from "vitest";
import { parseWeeklyOption, premiumPlan } from "./premium.js";

/** 2026-12-07 13:00 IST: the 12:55 candle's close. */
const AT = 1_796_628_600_000;

describe("parseWeeklyOption", () => {
  it("reads strike, side and the 15:30 IST expiry of a weekly NIFTY symbol", () => {
    expect(parseWeeklyOption("NSE:NIFTY26D0825700PE", 65)).toEqual({
      symbol: "NSE:NIFTY26D0825700PE",
      strike: 25_700,
      expiry: 1_796_724_000_000,
      optionType: "PE",
      lotSize: 65,
    });
    expect(parseWeeklyOption("NSE:NIFTY2611325800CE", 65)).toMatchObject({
      strike: 25_800,
      optionType: "CE",
      expiry: Date.parse("2026-01-13T15:30:00+05:30"),
    });
    expect(parseWeeklyOption("NSE:NIFTY26O0625800CE", 65)?.expiry).toBe(
      Date.parse("2026-10-06T15:30:00+05:30"),
    );
  });

  it("monthly and malformed symbols are not read", () => {
    expect(parseWeeklyOption("NSE:NIFTY26DEC25700CE", 65)).toBeNull();
    expect(parseWeeklyOption("NSE:NIFTY50-INDEX", 65)).toBeNull();
    expect(parseWeeklyOption("NSE:NIFTY26D3225700CE", 65)).toBeNull();
  });
});

describe("premiumPlan", () => {
  const contract = {
    symbol: "NSE:NIFTY26D0825700PE",
    strike: 25_700,
    expiry: 1_796_724_000_000,
    optionType: "PE" as const,
    lotSize: 65,
  };

  it("the 2026-12-07 12:55 PE: Greeks levels as the premium check found them", () => {
    const plan = premiumPlan(
      contract,
      { spot: 25_763.8, premium: 61.5, at: AT },
      { stop: 25_786.69, t1: 25_740.91, t2: 25_718.02, t3: 25_695.13 },
    );
    expect(plan).not.toBeNull();
    expect(plan?.entry).toBe(61.5);
    expect(plan?.stop).toBe(53.2);
    expect(plan?.t2).toBe(80.65);
    expect(plan?.iv).toBeCloseTo(16.27, 1);
    expect(plan?.delta).toBeCloseTo(-0.381, 3);
    expect(plan?.t1).toBeGreaterThan(61.5);
    expect(plan?.t3).toBeGreaterThan(80.65);
    for (const level of [plan?.stop, plan?.t1, plan?.t2, plan?.t3])
      expect(Math.round((level ?? 0) * 20) / 20).toBe(level);
  });

  it("a premium with no IV is refused", () => {
    // Under the put's intrinsic value: no volatility prices it.
    expect(
      premiumPlan(
        { ...contract, strike: 25_900 },
        { spot: 25_763.8, premium: 100, at: AT },
        { stop: 25_786.69, t1: 25_740.91, t2: 25_718.02, t3: 25_695.13 },
      ),
    ).toBeNull();
  });

  it("levels that cannot be traded are refused", () => {
    // Δ·d + ½Γ·d² turns back up past d = |Δ|/Γ ≈ 231 points: a stop 500
    // points off reads a premium above the entry, which no stop can be.
    expect(
      premiumPlan(
        contract,
        { spot: 25_763.8, premium: 61.5, at: AT },
        { stop: 26_263.8, t1: 25_263.8, t2: 24_763.8, t3: 24_263.8 },
      ),
    ).toBeNull();
  });
});
