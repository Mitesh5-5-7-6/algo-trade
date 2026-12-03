import { describe, expect, it } from "vitest";
import {
  CHART_GROUPS,
  chartTime,
  familyOn,
  isPattern,
  mergeTick,
  optionToChart,
  verdictsFor,
} from "./chart";

const T = Date.UTC(2026, 11, 1, 4, 0); // 09:30 IST, a 5m boundary

describe("the live charts' helpers (PLAN.md 14.36)", () => {
  it("shifts time so the axis reads IST", () => {
    expect(chartTime(T)).toBe(T / 1000 + 19_800);
  });

  it("builds the forming bar from ticks and starts a new one each 5 minutes", () => {
    let bar = mergeTick(null, { ltp: 100, ts: T + 1_000 }, T - 300_000);
    expect(bar).toEqual({ ts: T, open: 100, high: 100, low: 100, close: 100 });
    bar = mergeTick(bar, { ltp: 103, ts: T + 60_000 }, T - 300_000);
    bar = mergeTick(bar, { ltp: 98, ts: T + 120_000 }, T - 300_000);
    expect(bar).toEqual({ ts: T, open: 100, high: 103, low: 98, close: 98 });
    const next = mergeTick(bar, { ltp: 99, ts: T + 300_000 }, T - 300_000);
    expect(next).toEqual({
      ts: T + 300_000,
      open: 99,
      high: 99,
      low: 99,
      close: 99,
    });
  });

  it("ignores a tick inside a bar already closed and stored", () => {
    expect(mergeTick(null, { ltp: 100, ts: T + 1_000 }, T)).toBeNull();
  });

  it("switches families on and off by their group, patterns together", () => {
    const on = new Set(["prevDay", "patterns"]);
    expect(familyOn("PREV_DAY", on)).toBe(true);
    expect(familyOn("CAMARILLA", on)).toBe(false);
    expect(familyOn("HAMMER candle", on)).toBe(true);
    expect(isPattern("EMA9 x EMA21 cross")).toBe(true);
    expect(isPattern("SWING_LEVELS")).toBe(false);
  });

  it("labels every group with what the backtest found", () => {
    for (const group of CHART_GROUPS)
      expect(verdictsFor(group).length).toBeGreaterThan(0);
    const group = CHART_GROUPS.find((g) => g.id === "pivots");
    if (group === undefined) throw new Error("no pivots group");
    const pivots = verdictsFor(group);
    expect(pivots.some((v) => v.family === "CPR width")).toBe(true);
  });

  it("charts the open option first, else today's newest option card", () => {
    expect(
      optionToChart(
        [
          { symbol: "NSE:NIFTY50-INDEX", openedAt: 3 },
          { symbol: "NSE:NIFTY26D0826000PE", openedAt: 2 },
        ],
        [
          {
            contract: "NSE:NIFTY26D0825900CE",
            ts: 5,
            basis: "OPTION_STRATEGY",
          },
        ],
      ),
    ).toBe("NSE:NIFTY26D0826000PE");
    expect(
      optionToChart(
        [],
        [
          {
            contract: "NSE:NIFTY26D0825900CE",
            ts: 5,
            basis: "OPTION_STRATEGY",
          },
          {
            contract: "NSE:NIFTY26D0826000PE",
            ts: 9,
            basis: "OPTION_STRATEGY",
          },
          {
            contract: "NSE:BANKNIFTY26DEC64000CE",
            ts: 12,
            basis: "INDEX_SUGGESTED",
          },
        ],
      ),
    ).toBe("NSE:NIFTY26D0826000PE");
    expect(optionToChart([], [])).toBeNull();
  });
});

describe("patterns on the chart (PLAN.md 14.40)", () => {
  it("start switched off, and their legend says what the test found", () => {
    const patterns = CHART_GROUPS.find((g) => g.id === "patterns");
    expect(patterns?.on).toBe(false);
    if (patterns === undefined) throw new Error("no patterns group");
    const first = verdictsFor(patterns)[0];
    expect(first?.proven).toBe(false);
    expect(first?.text).toMatch(/coin flip/);
  });
});

describe("skill 1's chart patterns on the chart (PLAN.md 14.41)", () => {
  const group = CHART_GROUPS.find((g) => g.id === "chartPatterns");

  it("have their own toggle, on, holding all eleven patterns", () => {
    expect(group?.label).toBe("Chart patterns");
    expect(group?.on).toBe(true);
    expect(group?.families).toHaveLength(11);
    expect(familyOn("HEAD_SHOULDERS", new Set(["chartPatterns"]))).toBe(true);
    // The double top moved here from the candle patterns' toggle.
    expect(familyOn("DOUBLE_TOP", new Set(["patterns"]))).toBe(false);
    expect(familyOn("DOUBLE_TOP", new Set(["chartPatterns"]))).toBe(true);
  });

  it("list what the 14.41 test found for each, none proven", () => {
    if (group === undefined) throw new Error("no chart patterns group");
    const v = verdictsFor(group);
    expect(v.map((x) => x.family)).toContain("Head and shoulders");
    expect(v).toHaveLength(12);
    expect(v[0]?.text).toMatch(/random/);
    expect(v.every((x) => !x.proven)).toBe(true);
  });
});
