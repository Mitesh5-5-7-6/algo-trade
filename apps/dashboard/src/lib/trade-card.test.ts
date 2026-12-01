import { describe, expect, it } from "vitest";
import {
  bareSymbol,
  cardCheckpoints,
  cardTime,
  describeBasis,
  indexName,
  isTestSubject,
  rupeeLevels,
  price,
  signed,
  thetaCoverPoints,
  type CardLive,
  type TradeCard,
} from "./trade-card";

const card = (over: Partial<TradeCard> = {}): TradeCard => ({
  signalId: "sig_1",
  strategyId: "str_orb",
  strategyName: "BANK NIFTY ORB",
  ts: Date.UTC(2026, 10, 18, 5, 0),
  basis: "INDEX_SUGGESTED",
  underlying: "NSE:NIFTYBANK-INDEX",
  direction: "BULLISH",
  contract: "NSE:BANKNIFTY26NOV62100CE",
  optionType: "CE",
  strike: 62_100,
  expiry: null,
  lotSize: 30,
  action: "BUY",
  entry: 410,
  stopLoss: 360,
  target: 510,
  stopPoints: 50,
  targetPoints: 100,
  rewardRisk: 2,
  estimated: true,
  assumedDelta: 0.5,
  index: { entry: 62_100, stopLoss: 62_000, target: 62_300 },
  reason: "close above the opening-range high",
  note: null,
  ...over,
});

describe("the trade card on the dashboard", () => {
  it("formats prices, times and symbols", () => {
    expect(price(62_100)).toBe("62,100");
    expect(price(410.5)).toBe("410.5");
    expect(price(null)).toBe("—");
    expect(cardTime(Date.UTC(2026, 10, 18, 5, 0))).toBe("10:30");
    expect(bareSymbol("NSE:BANKNIFTY26NOV62100CE")).toBe(
      "BANKNIFTY26NOV62100CE",
    );
  });

  it("says where the numbers come from", () => {
    expect(describeBasis(card())).toBe(
      "Suggested ATM option; SL and target estimated from the index at delta 0.5",
    );
    expect(describeBasis(card({ estimated: false, assumedDelta: null }))).toBe(
      "Suggested ATM option; its premium is unknown",
    );
    expect(describeBasis(card({ basis: "OPTION_STRATEGY" }))).toBe(
      "The option strategy's own order",
    );
  });
});

describe("live state on the dashboard (2026-11-20)", () => {
  it("says how old a price is", async () => {
    const { age } = await import("./trade-card");
    const now = 1_000_000_000;
    expect(age(now - 5_000, now)).toBe("5s ago");
    expect(age(now - 180_000, now)).toBe("3m ago");
    expect(age(now - 22 * 3_600_000, now)).toBe("22h ago");
    expect(age(null, now)).toBe("no price yet");
  });

  it("places a price between stop and target, for long and short alike", async () => {
    const { progress } = await import("./trade-card");
    expect(progress(500, 300, 700)).toBe(0.5);
    expect(progress(800, 300, 700)).toBe(1); // past the target: full
    expect(progress(200, 300, 700)).toBe(0); // past the stop: empty
    expect(progress(62_400, 62_600, 62_200)).toBe(0.5); // a short
    expect(progress(500, null, 700)).toBeNull();
  });

  it("names how a trade ended", async () => {
    const { describeExit } = await import("./trade-card");
    expect(describeExit("TAKE_PROFIT")).toBe("Target hit");
    expect(describeExit("SESSION_CLOSE")).toBe("Squared off at 15:12");
    expect(describeExit(null)).toBe("Closed");
  });
});

/**
 * The three-part target on the card (PLAN.md 14.17), on the operator's own
 * example: NIFTY 25750 PE bought at 218.01, final target 348.72.
 */
describe("the card's T1 / T2 / T3", () => {
  const option = card({
    basis: "OPTION_STRATEGY",
    underlying: "NSE:NIFTY50-INDEX",
    contract: "NSE:NIFTY26D0125750PE",
    entry: 217.95,
    stopLoss: 163.46,
    target: 348.72,
    index: null,
  });

  it("splits the way from the buy price to the target in equal thirds", () => {
    const levels = cardCheckpoints({
      ...option,
      live: {
        state: "OPEN",
        symbol: "NSE:NIFTY26D0125750PE",
        qty: 325,
        avgEntryPrice: 218.01,
        ltp: 230,
        ltpAt: 1,
        unrealizedPnl: 0,
        stopLoss: 163.46,
        target: 348.72,
        stale: false,
      },
    });
    expect(levels?.t1).toBeCloseTo(261.58, 2);
    expect(levels?.t2).toBeCloseTo(305.15, 2);
    expect(levels?.t3).toBe(348.72);
    expect(levels?.stopAtEntry).toBe(false);
  });

  it("says when the stop has moved to the buy price after T1", () => {
    const levels = cardCheckpoints({
      ...option,
      live: {
        state: "OPEN",
        symbol: "NSE:NIFTY26D0125750PE",
        qty: 325,
        avgEntryPrice: 218.01,
        ltp: 265,
        ltpAt: 1,
        unrealizedPnl: 0,
        stopLoss: 218.01,
        target: 348.72,
        stale: false,
      },
    });
    expect(levels?.stopAtEntry).toBe(true);
  });

  it("uses the card's own numbers before the order fills, and needs a target", () => {
    expect(cardCheckpoints(option)?.t3).toBe(348.72);
    expect(cardCheckpoints({ ...option, target: null })).toBeNull();
  });
});
describe("the card's stop side and rules (14.19)", () => {
  const option = card({
    basis: "OPTION_STRATEGY",
    underlying: "NSE:NIFTY50-INDEX",
    contract: "NSE:NIFTY26D0125750PE",
    entry: 218.01,
    stopLoss: 163.46,
    target: 348.72,
    index: null,
  });
  const live = (stopLoss: number, target = 348.72) => ({
    ...option,
    live: {
      state: "OPEN" as const,
      symbol: "NSE:NIFTY26D0125750PE",
      qty: 325,
      avgEntryPrice: 218.01,
      ltp: 230,
      ltpAt: 1,
      unrealizedPnl: 0,
      stopLoss,
      target,
      stale: false,
    },
  });

  it("shows SL1 and SL2 while the stop is below the buy price", () => {
    const levels = cardCheckpoints(live(163.46));
    expect(levels?.sl1).toBeCloseTo(199.83, 2);
    expect(levels?.sl2).toBeCloseTo(181.64, 2);
    expect(levels?.stopAtEntry).toBe(false);
  });

  it("drops SL1 / SL2 once the stop moved above the buy price, then above T1", () => {
    const afterT1 = cardCheckpoints(live(222.37));
    expect(afterT1?.sl1).toBeNull();
    expect(afterT1?.stopAtEntry).toBe(true);
    expect(afterT1?.stopPastT1).toBe(false);
    expect(cardCheckpoints(live(265.94))?.stopPastT1).toBe(true);
  });

  it("names a rebound trade and keeps the strategy's own thirds", () => {
    const levels = cardCheckpoints(live(163.46, 261.58));
    expect(levels?.rebound).toBe(true);
    expect(levels?.t3).toBe(348.72);
    expect(levels?.t1).toBeCloseTo(261.58, 2);
  });
});
describe("the Greeks block's helpers (PLAN.md 14.29)", () => {
  it("signs a number with a real minus sign and never shows -0", () => {
    expect(signed(12.4)).toBe("+12.40");
    expect(signed(-3.14159, 1)).toBe("−3.1");
    expect(signed(-0.001)).toBe("0.00");
  });

  it("turns theta into the index move a day that covers it", () => {
    expect(thetaCoverPoints(-14, 0.56)).toBeCloseTo(25, 6);
    expect(thetaCoverPoints(-14, -0.44)).toBeCloseTo(31.818, 2); // a put
    expect(thetaCoverPoints(-2, 0.01)).toBeNull(); // far out of the money
  });
});

describe("index holdings on the Positions page (2026-11-30)", () => {
  it("names an index holding in words, and nothing else", () => {
    expect(indexName("NSE:NIFTY50-INDEX")).toBe("NIFTY 50 index");
    expect(indexName("NSE:NIFTYBANK-INDEX")).toBe("BANK NIFTY index");
    expect(indexName("NSE:FINNIFTY-INDEX")).toBe("FINNIFTY index");
    expect(indexName("NSE:NIFTY26D0125850CE")).toBeNull();
  });

  it("knows the Phase 14 test subjects by their id", () => {
    expect(isTestSubject("subject_orb")).toBe(true);
    expect(isTestSubject("str_5477ea59")).toBe(false);
  });
});

describe("the card's levels in rupees (PLAN.md 14.34)", () => {
  // The 1 Dec NIFTY 26000 PE: bought 248.52 × 65, stop 204.23, target 351.52.
  const pe = (live?: CardLive) => ({
    ...card({
      strategyName: "NIFTY Index Option Momentum",
      basis: "OPTION_STRATEGY",
      underlying: "NSE:NIFTY50-INDEX",
      direction: "BEARISH",
      contract: "NSE:NIFTY26D0826000PE",
      optionType: "PE",
      strike: 26_000,
      lotSize: 65,
      entry: 247.55,
      stopLoss: 204.23,
      target: 351.52,
      estimated: false,
      assumedDelta: null,
      index: null,
    }),
    ...(live === undefined ? {} : { live }),
  });
  const open: CardLive = {
    state: "OPEN",
    symbol: "NSE:NIFTY26D0826000PE",
    qty: 65,
    avgEntryPrice: 248.52,
    ltp: 260,
    ltpAt: 1,
    unrealizedPnl: 746,
    stopLoss: 204.23,
    target: 351.52,
    stale: false,
  };

  it("gives the held position's rupees at each level, the stop a loss", () => {
    const r = rupeeLevels(pe(open));
    expect(r?.basis).toBe("POSITION");
    expect(r?.units).toBe(65);
    expect(r?.t1).toBeCloseTo(((351.52 - 248.52) / 3) * 65, 6); // +₹2,231.67
    expect(r?.t3).toBeCloseTo(103 * 65, 6); // +₹6,695
    expect(r?.stop).toBeCloseTo((204.23 - 248.52) * 65, 6); // −₹2,878.85
    expect(r?.sl1).toBeCloseTo(
      r?.stop === null || r?.stop === undefined ? 0 : r.stop / 3,
      6,
    );
    expect(r?.estimated).toBe(false);
  });

  it("before a fill, one lot at the card's own prices", () => {
    const r = rupeeLevels(pe());
    expect(r?.basis).toBe("LOT");
    expect(r?.t3).toBeCloseTo((351.52 - 247.55) * 65, 6);
  });

  it("shows a moved stop as the profit it now locks", () => {
    const r = rupeeLevels(pe({ ...open, stopLoss: 252 }));
    expect(r?.stop).toBeCloseTo((252 - 248.52) * 65, 6);
    expect(r?.sl1).toBeNull();
  });

  it("an index strategy holding the index: its option estimates, a lot", () => {
    const indexCard = {
      ...card(),
      live: {
        state: "OPEN",
        symbol: "NSE:NIFTYBANK-INDEX",
        qty: 1,
        avgEntryPrice: 62_100,
        ltp: 62_150,
        ltpAt: 1,
        unrealizedPnl: 50,
        stopLoss: 62_000,
        target: 62_300,
        stale: false,
      } satisfies CardLive,
    };
    const r = rupeeLevels(indexCard);
    expect(r).toMatchObject({ units: 30, basis: "LOT", estimated: true });
    expect(r?.t3).toBeCloseTo(100 * 30, 6);
    expect(r?.stop).toBeCloseTo(-50 * 30, 6);
  });

  it("nothing for a card with no lot — a stock traded as itself", () => {
    expect(
      rupeeLevels(
        card({ basis: "DIRECT", lotSize: null, contract: "NSE:SBIN-EQ" }),
      ),
    ).toBeNull();
  });
});
