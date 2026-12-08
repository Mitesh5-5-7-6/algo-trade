import { describe, expect, it } from "vitest";
import { IST_OFFSET_MS, optionPrice, yearsToExpiry } from "@neelkanth/core";
import {
  goldenCrossGate,
  goldenCrossTrades,
  GOLDEN_CROSS_SPEC,
  nextExpiryClose,
  OPTION_CHARGES,
  shuffledDrawdowns,
  sweepSpecs,
  toInterval,
  tradeMetrics,
  type GoldenCrossSpec,
  type LabTradeResult,
  type MinuteBar,
} from "./golden-cross-lab.js";

/** Epoch ms of an IST time; 2026-12-03 is a Thursday, its next expiry Tue 8 Dec. */
const at = (hhmm: string, day = 3, month = 12): number => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return Date.UTC(2026, month - 1, day, h, m) - IST_OFFSET_MS;
};
const MIN = 60_000;

/** Bars of `minutes` each from `from`, one per close; open = previous close. */
function bars(from: number, closes: number[], minutes = 3): MinuteBar[] {
  return closes.map((close, i) => {
    const open = i === 0 ? close : (closes[i - 1] ?? close);
    return {
      ts: from + i * minutes * MIN,
      open,
      high: Math.max(open, close),
      low: Math.min(open, close),
      close,
    };
  });
}

/** EMA 1 is the close; EMA 2 lags it: a close jumping above the flat line is a cross up. */
const spec = (over: Partial<GoldenCrossSpec> = {}): GoldenCrossSpec => ({
  ...GOLDEN_CROSS_SPEC,
  fast: 1,
  slow: 2,
  slippagePoints: 0,
  ...over,
});

const premium = (
  type: "CE" | "PE",
  spot: number,
  strike: number,
  now: number,
  vol = GOLDEN_CROSS_SPEC.iv,
) =>
  optionPrice({
    optionType: type,
    spot,
    strike,
    years: yearsToExpiry(nextExpiryClose(now, "NIFTY"), now),
    vol,
  });

describe("skill 3's golden cross lab (PLAN.md 14.45)", () => {
  it("builds 3-minute bars from 1-minute ones, aligned to the 09:15 open", () => {
    const one = bars(at("09:15"), [10, 12, 11, 13, 9, 14], 1);
    expect(toInterval(one, 3)).toEqual([
      { ts: at("09:15"), open: 10, high: 12, low: 10, close: 11 },
      { ts: at("09:18"), open: 11, high: 14, low: 9, close: 14 },
    ]);
  });

  it("finds the nearest expiry's 15:30 close — NIFTY's Tuesday, the same day on an expiry", () => {
    expect(nextExpiryClose(at("10:00"), "NIFTY")).toBe(at("15:30", 8));
    expect(nextExpiryClose(at("10:00", 8), "NIFTY")).toBe(at("15:30", 8));
    expect(nextExpiryClose(at("10:00"), "BANKNIFTY")).toBe(at("15:30", 29));
  });

  it("buys a call 200 points in the money at the next bar's open after a cross up closes", () => {
    const b = bars(at("10:00"), [25_000, 25_000, 25_000, 25_100, 25_110]);
    const [t] = goldenCrossTrades(b, spec());
    expect(t?.optionType).toBe("CE");
    expect(t?.signalAt).toBe(at("10:09"));
    expect(t?.entryAt).toBe(at("10:12"));
    expect(t?.strike).toBe(24_900); // 25,100 − 200
    expect(t?.entryPremium).toBeCloseTo(
      premium("CE", 25_100, 24_900, at("10:12")),
      6,
    );
  });

  it("buys a put 200 points in the money after a cross down", () => {
    const b = bars(at("10:00"), [25_000, 25_000, 25_000, 24_900, 24_890]);
    const [t] = goldenCrossTrades(b, spec());
    expect(t?.optionType).toBe("PE");
    expect(t?.strike).toBe(25_100); // 24,900 + 200
  });

  it("takes the target in premium points; when one bar reaches stop and target, the stop", () => {
    const up = bars(at("10:00"), [25_000, 25_000, 25_000, 25_100, 25_100]);
    const entryBar = up[4];
    if (entryBar === undefined) throw new Error("fixture");
    // A bar rising 80 index points: a ~0.75 delta call gains well over 40.
    const target = [
      ...up,
      { ...entryBar, ts: at("10:15"), high: 25_180, close: 25_150 },
    ];
    const hit = goldenCrossTrades(target, spec())[0];
    expect(hit?.exitReason).toBe("TARGET");
    expect(hit?.exitPremium).toBeCloseTo((hit?.entryPremium ?? 0) + 40, 9);

    const both = [
      ...up,
      {
        ...entryBar,
        ts: at("10:15"),
        high: 25_180,
        low: 25_020,
        close: 25_100,
      },
    ];
    const stop = goldenCrossTrades(both, spec())[0];
    expect(stop?.exitReason).toBe("STOP");
    expect(stop?.exitPremium).toBeCloseTo((stop?.entryPremium ?? 0) - 20, 9);
  });

  it("squares off at 15:15's open and takes no entry from 15:15", () => {
    const late = bars(at("15:03"), [25_000, 25_000, 25_010, 25_012, 25_011]);
    const [t] = goldenCrossTrades(late, spec());
    expect(t?.entryAt).toBe(at("15:12"));
    expect(t?.exitReason).toBe("TIME");
    expect(t?.exitAt).toBe(at("15:15"));

    const tooLate = bars(at("15:06"), [25_000, 25_000, 25_010, 25_012]);
    expect(goldenCrossTrades(tooLate, spec())).toEqual([]);
  });

  it("takes at most the day's cap of trades, and one at a time", () => {
    // Up, down, up crosses on one morning; each trade stopped quickly.
    const day = bars(
      at("10:00"),
      [
        25_000, 25_000, 25_000, 25_100, 25_020, 24_900, 24_980, 25_100, 25_020,
        24_900,
      ],
    );
    const capped = goldenCrossTrades(day, spec({ maxTradesPerDay: 1 }));
    expect(capped).toHaveLength(1);
    const all = goldenCrossTrades(day, spec());
    expect(all.length).toBeGreaterThan(1);
    for (let i = 1; i < all.length; i += 1)
      expect(all[i]?.entryAt ?? 0).toBeGreaterThanOrEqual(
        all[i - 1]?.exitAt ?? 0,
      );
  });

  it("never looks ahead: trades closed by a time are the same when later bars are removed", () => {
    const closes = Array.from(
      { length: 120 },
      (_, i) =>
        25_000 + Math.round(60 * Math.sin(i / 4) + 25 * Math.cos(i / 1.7)),
    );
    const full = bars(at("09:15"), closes);
    const s = spec({ fast: 3, slow: 7 });
    const cut = at("12:00");
    const closedBy = (ts: LabTradeResult[]) => ts.filter((t) => t.exitAt < cut);
    expect(
      closedBy(
        goldenCrossTrades(
          full.filter((b) => b.ts < cut),
          s,
        ),
      ),
    ).toEqual(closedBy(goldenCrossTrades(full, s)));
  });

  it("nets each trade of slippage and the option charges on a lot", () => {
    const b = bars(at("10:00"), [25_000, 25_000, 25_000, 25_100, 25_110]);
    const [t] = goldenCrossTrades(b, spec({ slippagePoints: 0.5 }));
    if (t === undefined) throw new Error("no trade");
    const lot = GOLDEN_CROSS_SPEC.lotSize;
    expect(t.gross).toBeCloseTo((t.exitPremium - t.entryPremium) * lot, 6);
    expect(t.slippage).toBeCloseTo(2 * 0.5 * lot, 9);
    expect(t.charges).toBeGreaterThan(40); // two ₹20 orders, then taxes
    expect(t.net).toBeCloseTo(t.gross - t.slippage - t.charges, 9);
    expect(OPTION_CHARGES.sttPct).toBe(0.001);
  });

  it("reports win rate, realised reward to risk, profit factor, drawdown, streak and time under water", () => {
    const t = (net: number, session: string): LabTradeResult =>
      ({
        net,
        gross: net + 50,
        charges: 40,
        slippage: 10,
        risk: 100,
        session,
      }) as LabTradeResult;
    const m = tradeMetrics([
      t(300, "a"),
      t(-100, "a"),
      t(-100, "b"),
      t(-100, "b"),
      t(150, "c"),
      t(200, "d"),
    ]);
    expect(m.trades).toBe(6);
    expect(m.winRate).toBeCloseTo(0.5, 9);
    expect(m.averageWin).toBeCloseTo(650 / 3, 9);
    expect(m.averageLoss).toBeCloseTo(100, 9);
    expect(m.realisedRR).toBeCloseTo(650 / 3 / 100, 9);
    expect(m.profitFactor).toBeCloseTo(650 / 300, 9);
    expect(m.net).toBe(350);
    expect(m.costs).toBe(300);
    expect(m.expectancyR).toBeCloseTo(350 / 6 / 100, 9);
    expect(m.maxDrawdown).toBe(300);
    expect(m.longestLosingStreak).toBe(3);
    expect(m.longestUnderwaterTrades).toBe(4); // −100 ×3, +150, then a new high
  });

  it("reshuffles the trade order into a deterministic range of drawdowns", () => {
    const nets = [300, -100, -100, -100, 150, 200, -250, 80];
    const a = shuffledDrawdowns(nets, 500, 7);
    expect(a).toEqual(shuffledDrawdowns(nets, 500, 7));
    expect(a.p5).toBeLessThanOrEqual(a.p50);
    expect(a.p50).toBeLessThanOrEqual(a.p95);
    expect(a.p95).toBeLessThanOrEqual(550); // every loss in a row
    expect(shuffledDrawdowns([10, 20], 50, 1)).toEqual({
      p5: 0,
      p50: 0,
      p95: 0,
    });
  });

  it("moves each setting 30% either way, one at a time", () => {
    const variants = sweepSpecs(GOLDEN_CROSS_SPEC);
    const of = (name: string) =>
      variants.filter((v) => v.param === name).map((v) => v.value);
    expect(of("fast")).toEqual([7, 13]);
    expect(of("slow")).toEqual([21, 39]);
    expect(of("stopPoints")).toEqual([14, 26]);
    expect(of("targetPoints")).toEqual([28, 52]);
    expect(of("itmPoints")).toEqual([150, 250]); // to the 50-point strike grid
    expect(of("maxTradesPerDay")).toEqual([4, 8]);
    expect(of("iv")).toEqual([
      GOLDEN_CROSS_SPEC.iv * 0.7,
      GOLDEN_CROSS_SPEC.iv * 1.3,
    ]);
    for (const v of variants) expect(v.spec.fast).toBeLessThan(v.spec.slow);
  });

  it("passes the gate only on enough trades, the profit factor, most months profitable and a drawdown inside the reserve", () => {
    const good = {
      trades: 60,
      profitFactor: 1.4,
      maxDrawdown: 1_500,
    };
    const months = [100, 200, -50, 300];
    expect(goldenCrossGate(good, months, 20_000).verdict).toBe("HOLDS");
    expect(
      goldenCrossGate({ ...good, profitFactor: 1.2 }, months, 20_000).failed,
    ).toEqual(["profit factor ≥ 1.3"]);
    expect(goldenCrossGate(good, [100, -1, -2, 300], 20_000).failed).toEqual([
      "most months profitable",
    ]);
    expect(
      goldenCrossGate({ ...good, maxDrawdown: 2_001 }, months, 20_000).failed,
    ).toEqual(["drawdown ≤ 10% of capital"]);
    expect(
      goldenCrossGate({ ...good, trades: 29 }, months, 20_000).failed,
    ).toEqual(["at least 30 trades"]);
  });
});
