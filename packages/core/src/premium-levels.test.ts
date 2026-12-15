import { describe, expect, it } from "vitest";
import { greeksSnapshot } from "./greeks.js";
import { carryOntoPremium, PremiumLevelsSchema } from "./premium-levels.js";

/**
 * An index plan carried onto an option's premium (PLAN.md 14.48.5): the PC
 * run's arithmetic, now shared with the Strategy Runner. The case is the PC
 * run's own — 2026-12-07, the 12:55 candle's PE — whose premium check found
 * stop 53.2 and T2 80.65 on a premium of 61.5.
 */

/** 2026-12-07 13:00 IST: the 12:55 candle's close. */
const AT = 1_796_628_600_000;
const PE = { optionType: "PE" as const, strike: 25_700, expiry: 1_796_724_000_000 };
const MARKET = { spot: 25_763.8, premium: 61.5, at: AT };
const PLAN = { stop: 25_786.69, target: 25_718.02, marks: [25_740.91, 25_695.13] };

describe("carryOntoPremium", () => {
  it("carries the stop, the target and the marks by the option's Greeks", () => {
    const levels = carryOntoPremium(PE, MARKET, PLAN);
    expect(levels).not.toBeNull();
    expect(PremiumLevelsSchema.parse(levels)).toEqual(levels);
    expect(levels).toMatchObject({ spot: 25_763.8, entry: 61.5, stop: 53.2, target: 80.65 });
    expect(levels?.iv).toBeCloseTo(16.27, 1);
    expect(levels?.delta).toBeCloseTo(-0.381, 3);

    // Each is P + Δ·d + ½Γ·d², to the 0.05 tick.
    const snap = greeksSnapshot(PE, MARKET);
    const at = (level: number) => {
      const d = level - MARKET.spot;
      const p = MARKET.premium + (snap?.delta ?? 0) * d + 0.5 * (snap?.gamma ?? 0) * d * d;
      return Math.round(Math.round(p / 0.05) * 0.05 * 100) / 100;
    };
    expect(levels?.marks).toEqual([at(25_740.91), at(25_695.13)]);
    expect(levels?.stop).toBe(at(PLAN.stop));
  });

  it("orders the marks nearest the spot first, however they are given", () => {
    const given = carryOntoPremium(PE, MARKET, PLAN);
    const reversed = carryOntoPremium(PE, MARKET, {
      ...PLAN,
      marks: [25_695.13, 25_740.91],
    });
    expect(reversed).toEqual(given);
    const [t1 = 0, t3 = 0] = given?.marks ?? [];
    expect(t1).toBeGreaterThan(61.5);
    expect(t1).toBeLessThan(80.65);
    expect(t3).toBeGreaterThan(80.65);
  });

  it("needs no marks", () => {
    const levels = carryOntoPremium(PE, MARKET, { stop: PLAN.stop, target: PLAN.target });
    expect(levels).toMatchObject({ stop: 53.2, target: 80.65, marks: [] });
  });

  it("refuses a premium no volatility prices", () => {
    // Under the put's intrinsic value.
    expect(
      carryOntoPremium({ ...PE, strike: 25_900 }, { ...MARKET, premium: 100 }, PLAN),
    ).toBeNull();
  });

  it("refuses levels past the curve's turn", () => {
    // Δ·d + ½Γ·d² turns back up past d = |Δ|/Γ ≈ 231 points: a stop 500
    // points off reads a premium above the entry, which no stop can be.
    expect(
      carryOntoPremium(PE, MARKET, {
        stop: 26_263.8,
        target: 24_763.8,
        marks: [25_263.8, 24_263.8],
      }),
    ).toBeNull();
  });

  it("refuses a target on the wrong side of the spot", () => {
    // A put's target above the spot is a premium below the entry.
    expect(
      carryOntoPremium(PE, MARKET, { stop: 25_786.69, target: 25_800 }),
    ).toBeNull();
    // And a stop on the target's side is a premium above it.
    expect(
      carryOntoPremium(PE, MARKET, { stop: 25_740, target: 25_718.02 }),
    ).toBeNull();
  });

  it("refuses a mark that carries no further than the one before", () => {
    // A mark at the target itself reads the same premium: not above it.
    expect(
      carryOntoPremium(PE, MARKET, { ...PLAN, marks: [25_718.02] }),
    ).toBeNull();
  });

  it("refuses a stop that rounds under a tick", () => {
    // A far call at 0.30: its stop carries to 0.15 — a price at the 0.05
    // tick, nothing at a 0.5 one.
    const CE = { optionType: "CE" as const, strike: 26_200, expiry: PE.expiry };
    const cheap = { ...MARKET, premium: 0.3 };
    const plan = { stop: 25_700, target: 25_850 };
    expect(carryOntoPremium(CE, cheap, plan)).toMatchObject({ stop: 0.15, target: 1.15 });
    expect(carryOntoPremium(CE, cheap, plan, 0.5)).toBeNull();
  });

  it("rounds to the tick it is given", () => {
    const levels = carryOntoPremium(PE, MARKET, PLAN, 0.1);
    for (const level of [levels?.stop, levels?.target, ...(levels?.marks ?? [])])
      expect(Math.round((level ?? 0) * 10) / 10).toBe(level);
  });
});
