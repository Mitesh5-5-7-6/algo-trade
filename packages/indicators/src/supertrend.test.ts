import { describe, expect, it } from "vitest";
import type { Candle } from "@neelkanth/core";
import { superTrend } from "./supertrend.js";

/** A bar with a fixed high−low range around the close. */
function bar(close: number, range = 2): Candle {
  return {
    symbol: "T",
    interval: "5m",
    open: close,
    high: close + range / 2,
    low: close - range / 2,
    close,
    volume: 100,
    ts: 0,
  };
}

describe("superTrend (plan/16 §7)", () => {
  it("is not ready until ATR has seeded (period + 1 bars)", () => {
    const ind = superTrend(3, 3);
    expect(ind.warmupBars).toBe(4);
    let state = ind.init();
    state = ind.fold(state, bar(100));
    state = ind.fold(state, bar(101));
    expect(ind.ready(state)).toBe(false);
    expect(ind.read(state)).toBeNull();
    state = ind.fold(state, bar(102)); // 3rd bar → ATR seeds → band exists
    expect(ind.ready(state)).toBe(true);
  });

  it("emits both the line and the direction under drift-proof keys", () => {
    const ind = superTrend(3, 3);
    expect(ind.key).toBe("st3x3");
    let state = ind.init();
    for (const c of [100, 101, 102, 103]) state = ind.fold(state, bar(c));
    const out = ind.read(state);
    expect(out).not.toBeNull();
    expect(out?.["st3x3"]).toBeTypeOf("number");
    expect(out?.["st3x3dir"]).toBe(1); // rising closes → uptrend
  });

  it("tracks an uptrend with the line below price, only ever ratcheting up", () => {
    const ind = superTrend(3, 3);
    let state = ind.init();
    const lines: number[] = [];
    for (const c of [100, 101, 102, 104, 106, 108, 110, 112]) {
      state = ind.fold(state, bar(c));
      const out = ind.read(state);
      if (out !== null) {
        expect(out[ind.key]).toBeLessThan(c); // line stays below price
        expect(out[`${ind.key}dir`]).toBe(1);
        lines.push(out[ind.key] ?? 0);
      }
    }
    // The carry-forward rule: the trailing line never retreats in an uptrend.
    for (let i = 1; i < lines.length; i++) {
      expect(lines[i]).toBeGreaterThanOrEqual(lines[i - 1] ?? 0);
    }
  });

  it("flips to downtrend when the close breaks the lower band, line jumping above price", () => {
    const ind = superTrend(3, 2);
    let state = ind.init();
    for (const c of [100, 101, 102, 103, 104, 105]) {
      state = ind.fold(state, bar(c));
    }
    expect(ind.read(state)?.[`${ind.key}dir`]).toBe(1);

    // A crash far below the trailing band flips the trend (plan/16 §7).
    state = ind.fold(state, bar(80, 6));
    const out = ind.read(state);
    expect(out?.[`${ind.key}dir`]).toBe(-1);
    expect(out?.[ind.key]).toBeGreaterThan(80); // line now ABOVE price
  });

  it("rejects nonsense construction", () => {
    expect(() => superTrend(0, 3)).toThrow();
    expect(() => superTrend(10, 0)).toThrow();
    expect(() => superTrend(2.5, 3)).toThrow();
  });
});
