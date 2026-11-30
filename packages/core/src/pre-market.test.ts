import { describe, expect, it } from "vitest";
import {
  buildPreMarketCheck,
  describePreMarketCheck,
  preMarketComplete,
  type PreMarketInput,
} from "./pre-market.js";
import { INDEX_HEAVYWEIGHTS } from "./heavyweights.js";

const AT = Date.UTC(2026, 11, 1, 3, 43); // 09:13 IST
const quotesOf = (
  symbols: readonly string[],
  changePct: (i: number) => number,
): Map<string, { prevClose: number; last: number }> =>
  new Map(
    symbols.map((s, i) => [
      s,
      { prevClose: 100, last: 100 * (1 + changePct(i) / 100) },
    ]),
  );

const input = (over: Partial<PreMarketInput> = {}): PreMarketInput => ({
  date: "2026-12-01",
  at: AT,
  istMinute: 9 * 60 + 13,
  overnight: {
    date: "2026-12-01",
    usDate: "2026-11-30",
    spxChangePct: 0.8,
    ndxChangePct: 1.1,
    source: "yahoo-chart",
  },
  vix: { last: 13.4, prevClose: 13.1 },
  indices: [
    {
      underlying: "NIFTY",
      index: { last: 25_900, prevClose: 25_900 },
      future: {
        symbol: "NSE:NIFTY26DECFUT",
        quote: { last: 26_090, prevClose: 26_000 },
      },
    },
  ],
  // Every NIFTY heavyweight up 0.5%.
  heavyweights: quotesOf(INDEX_HEAVYWEIGHTS.NIFTY, () => 0.5),
  ...over,
});

describe("the pre-market check (PLAN.md 20.11)", () => {
  it("reads the four signals the skill names, and says when they agree", () => {
    const check = buildPreMarketCheck(input());
    expect(check.basis).toBe("PRE_OPEN");
    expect(check.us?.verdict).toBe("POSITIVE");
    expect(check.vix?.verdict).toBe("LOWER_VOLATILITY");
    // The future's own previous close, not the index's: no futures premium.
    expect(check.gaps[0]?.gapPct).toBeCloseTo(0.3462, 3);
    expect(check.gaps[0]?.impliedOpen).toBeCloseTo(25_989.65, 1);
    expect(check.gaps[0]?.verdict).toBe("GAP_UP");
    expect(check.breadth[0]).toMatchObject({
      up: 11,
      down: 0,
      verdict: "BUYERS_STRONG",
    });
    expect(check.overall).toEqual({
      bullish: 3,
      bearish: 0,
      verdict: "ALIGNED_BULLISH",
    });
    expect(check.notes).toEqual([]);
    expect(preMarketComplete(check)).toBe(true);
  });

  it("calls a split US session mixed, VIX above 15 higher volatility, a tiny move flat", () => {
    const check = buildPreMarketCheck(
      input({
        overnight: {
          date: "2026-12-01",
          usDate: "2026-11-30",
          spxChangePct: 0.4,
          ndxChangePct: -0.2,
          source: "yahoo-chart",
        },
        vix: { last: 16.2, prevClose: 15.8 },
        indices: [
          {
            underlying: "NIFTY",
            index: null,
            future: { symbol: "F", quote: { last: 26_010, prevClose: 26_000 } },
          },
        ],
      }),
    );
    expect(check.us?.verdict).toBe("MIXED");
    expect(check.vix?.verdict).toBe("HIGHER_VOLATILITY");
    expect(check.gaps[0]?.verdict).toBe("FLAT");
    expect(check.gaps[0]?.impliedOpen).toBeNull();
  });

  it("says when no pre-open price reached the future's quote, and is then incomplete", () => {
    const check = buildPreMarketCheck(
      input({
        indices: [
          {
            underlying: "NIFTY",
            index: { last: 25_900, prevClose: 25_900 },
            future: { symbol: "F", quote: { last: 26_000, prevClose: 26_000 } },
          },
        ],
      }),
    );
    expect(check.gaps[0]?.verdict).toBe("NO_PREOPEN_PRICE");
    expect(preMarketComplete(check)).toBe(false);
  });

  it("names what it could not read, and does not call two readings a trend", () => {
    const check = buildPreMarketCheck(
      input({
        overnight: null,
        vix: null,
        indices: [{ underlying: "NIFTY", index: null, future: null }],
        heavyweights: new Map(),
        istMinute: 9 * 60 + 16,
      }),
    );
    expect(check.basis).toBe("AT_OPEN");
    expect(check.overall.verdict).toBe("TOO_FEW");
    expect(check.notes).toEqual([
      "no US overnight close is kept for today",
      "FYERS gave no India VIX quote",
      "no current-month NIFTY future in the master",
      "too few NIFTY heavyweight quotes for breadth",
    ]);
  });

  it("calls readings that disagree mixed", () => {
    const check = buildPreMarketCheck(
      input({ heavyweights: quotesOf(INDEX_HEAVYWEIGHTS.NIFTY, () => -0.4) }),
    );
    expect(check.overall).toEqual({ bullish: 2, bearish: 1, verdict: "MIXED" });
  });

  it("describes itself in the skill's plain words", () => {
    expect(describePreMarketCheck(buildPreMarketCheck(input()))).toEqual([
      "US overnight (2026-11-30): S&P +0.80%, Nasdaq +1.10% → positive sentiment",
      "India VIX: 13.40 (below 15) → lower volatility",
      "NIFTY gap (future pre-open): +0.35%, ~25,990 vs 25,900 close (+90 pts) → possible gap-up",
      "NIFTY heavyweights: 11 up, 0 down, 0 flat of 11 → buyers strong",
      "Overall: the readings agree: bullish.",
    ]);
  });
});
