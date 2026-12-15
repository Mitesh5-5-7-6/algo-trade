import { describe, expect, it } from "vitest";
import {
  UNKNOWN_MARKET_VIEW,
  VIRTUAL_BOOK_RISK,
  riskBookNamed,
  type Instrument,
  type MarketView,
  type Position,
  type RiskBook,
  type RiskBookState,
  type RiskDecision,
  type RiskLog,
  type Signal,
} from "@neelkanth/core";
import { computeCharges } from "@neelkanth/broker";
import { RiskEngine } from "./risk-engine.js";
import type { RiskPorts } from "./ports.js";

/**
 * A risk book (PLAN.md 14.48 D2): the virtual book's strategies are held to
 * their own ₹40,000, ₹1,000 a trade with charges, one lot, one open per side
 * and a two-loss day — never to the global guards, which never see them.
 */

const OPTION: Instrument = {
  symbol: "NSE:NIFTY26D0825950PE",
  kind: "OPTION",
  lotSize: 65,
  tickSize: 0.05,
  underlying: "NIFTY",
  expiry: Date.UTC(2026, 11, 8, 10),
  strike: 25_950,
  optionType: "PE",
};

const FRESH: RiskBookState = {
  strategyOpenPositions: 0,
  investedValue: 0,
  realizedToday: 0,
  losingTradesToday: 0,
};

function harness(
  opts: {
    book?: RiskBook | null | Error;
    state?: RiskBookState | Error | "absent";
    dailyLoss?: number;
    streak?: number;
    marketView?: MarketView;
    position?: Position | null;
    instrument?: Instrument | null;
  } = {},
) {
  const logs: RiskLog[] = [];
  const asked = { dailyLoss: 0, recent: 0, portfolio: 0, openCount: 0 };
  const state = opts.state;
  const ports: RiskPorts = {
    readSession: () => Promise.resolve("open"),
    readDailyRealizedLoss: () => {
      asked.dailyLoss += 1;
      return Promise.resolve(opts.dailyLoss ?? 0);
    },
    readRecentLosses: () => {
      asked.recent += 1;
      return Promise.resolve({ streak: opts.streak ?? 0, weekLoss: 0 });
    },
    readOpenPositionCount: () => {
      asked.openCount += 1;
      return Promise.resolve(0);
    },
    readPosition: () => Promise.resolve(opts.position ?? null),
    hasInflightIntent: () => Promise.resolve(false),
    readPortfolio: () => {
      asked.portfolio += 1;
      return Promise.resolve({
        allocatedCapital: 20_000,
        investedValue: 0,
        availableCapital: 20_000,
      });
    },
    readGlobalLimits: () =>
      Promise.resolve({
        maxDailyLoss: 1_000,
        maxPositionSize: 1_000,
        maxCapitalPerTrade: 20_000,
        maxOpenPositions: 5,
        maxExposure: 1,
        riskPerTrade: 0.01,
        maxLossStreak: 3,
      }),
    readStrategyOverride: () => Promise.resolve(null),
    readMarketView: () => opts.marketView ?? UNKNOWN_MARKET_VIEW,
    readInstrument: () =>
      opts.instrument === undefined ? OPTION : opts.instrument,
    persistRiskLog: (log) => {
      logs.push(log);
      return Promise.resolve();
    },
    publish: () => Promise.resolve(),
    readRiskBook: () => {
      const book = opts.book === undefined ? VIRTUAL_BOOK_RISK : opts.book;
      if (book instanceof Error) throw book;
      return book;
    },
    ...(state === "absent"
      ? {}
      : {
          readRiskBookState: () =>
            state instanceof Error
              ? Promise.reject(state)
              : Promise.resolve(state ?? FRESH),
        }),
  };
  const engine = new RiskEngine({ ports, onError: () => undefined });
  return { engine, logs, asked };
}

/** A bought put: premium 120, stop 108 — ₹780 a lot at the stop, before charges. */
function signal(over: Partial<Signal> = {}): Signal {
  return {
    signalId: "sig_1",
    strategyId: "str_book_pe",
    symbol: OPTION.symbol,
    underlyingSymbol: "NSE:NIFTY50-INDEX",
    side: "BUY",
    confidence: 0.4,
    stopLoss: 108,
    target: 150,
    reason: "the book's rule buys",
    contextSnapshot: { price: 120, indicators: {}, session: "open", sentiment: 0 },
    ts: 1_000,
    ...over,
  };
}

const lossAtStop = (price: number, stop: number, qty: number) =>
  (price - stop) * qty +
  computeCharges(price, qty, "BUY", VIRTUAL_BOOK_RISK.charges) +
  computeCharges(stop, qty, "SELL", VIRTUAL_BOOK_RISK.charges);

function reason(d: RiskDecision): string {
  if (d.decision !== "blocked") throw new Error(`expected a block, got ${d.decision}`);
  return d.reason;
}

describe("RiskEngine — a risk book (PLAN.md 14.48 D2)", () => {
  it("sizes one lot from the book's own money, never the global envelope", async () => {
    const h = harness();
    const d = await h.engine.validate(signal());
    expect(d).toEqual({ decision: "approved", cappedQty: 65 });
    expect(h.logs[0]?.checks.map((c) => c.check)).toEqual([
      "session",
      "duplicate",
      "marketBias",
      "riskBook",
      "positionSize",
    ]);
    // The global guards and the 16's capital are never read for it.
    expect(h.asked).toEqual({ dailyLoss: 0, recent: 0, portfolio: 0, openCount: 0 });
  });

  it("is not stopped by the global day's loss or losing streak", async () => {
    const h = harness({ dailyLoss: 5_000, streak: 9 });
    expect((await h.engine.validate(signal())).decision).toBe("approved");
  });

  it("stops for the day at its own count of losing trades", async () => {
    const one = harness({ state: { ...FRESH, losingTradesToday: 1 } });
    expect((await one.engine.validate(signal())).decision).toBe("approved");
    const two = harness({ state: { ...FRESH, losingTradesToday: 2 } });
    const d = await two.engine.validate(signal());
    expect(d).toMatchObject({ decision: "blocked", failedCheck: "riskBook" });
    expect(reason(d)).toBe("VIRTUAL_BOOK is done for the day: 2 losing trades");
  });

  it("holds one open position per strategy — one per side", async () => {
    const h = harness({ state: { ...FRESH, strategyOpenPositions: 1 } });
    const d = await h.engine.validate(signal());
    expect(d).toMatchObject({ decision: "blocked", failedCheck: "positionSize" });
    expect(reason(d)).toMatch(/already 1 open of 1 for this strategy/);
  });

  it("refuses a lot that loses more than ₹1,000 at the stop with charges", async () => {
    // 15.4 points × 65 = ₹1,001 before charges.
    const h = harness();
    const d = await h.engine.validate(signal({ stopLoss: 104.6 }));
    expect(reason(d)).toMatch(/^VIRTUAL_BOOK: one lot loses ₹\d+ at the stop with charges, over the ₹1000 a trade$/);
    // Just inside once the charges are counted.
    expect(lossAtStop(120, 106, 65)).toBeLessThan(1_000);
    const ok = await harness().engine.validate(signal({ stopLoss: 106 }));
    expect(ok.decision).toBe("approved");
  });

  it("counts the charges: a stop whose points alone fit is refused with them", async () => {
    // 15 points × 65 = ₹975, under ₹1,000 — but not with the round trip's charges.
    expect(15 * 65).toBeLessThan(1_000);
    expect(lossAtStop(120, 105, 65)).toBeGreaterThan(1_000);
    const d = await harness().engine.validate(signal({ stopLoss: 105 }));
    expect(d.decision).toBe("blocked");
  });

  it("refuses a lot its free cash does not cover", async () => {
    const h = harness({ state: { ...FRESH, investedValue: 35_000 } });
    // 120 × 65 = ₹7,800 > ₹40,000 − ₹35,000.
    const d = await h.engine.validate(signal());
    expect(reason(d)).toMatch(/one lot costs ₹78\d\d, more than the ₹5000 the book has free/);
    // Today's realized profit frees cash; a loss ties it.
    const freed = harness({ state: { ...FRESH, investedValue: 35_000, realizedToday: 3_000 } });
    expect((await freed.engine.validate(signal())).decision).toBe("approved");
  });

  it("buys one lot at most, however small the risk", async () => {
    const h = harness();
    expect(await h.engine.validate(signal({ stopLoss: 118 }))).toEqual({
      decision: "approved",
      cappedQty: 65,
    });
  });

  it("still applies the market-bias check, as to every entry", async () => {
    const h = harness({
      marketView: { ...UNKNOWN_MARKET_VIEW, bias: "BULLISH", detail: "test" },
    });
    // A bought put is bearish.
    const d = await h.engine.validate(signal());
    expect(d).toMatchObject({ decision: "blocked", failedCheck: "marketBias" });
  });

  it("fails closed when the book cannot be named or read", async () => {
    const unknown = harness({ book: new Error("no risk book named NOPE") });
    expect(await unknown.engine.validate(signal())).toMatchObject({
      decision: "blocked",
      failedCheck: "riskBook",
    });
    const unread = harness({ state: new Error("trades unreadable") });
    expect(await unread.engine.validate(signal())).toMatchObject({
      decision: "blocked",
      failedCheck: "riskBook",
    });
    const noReader = harness({ state: "absent" });
    expect(await noReader.engine.validate(signal())).toMatchObject({
      decision: "blocked",
      failedCheck: "riskBook",
    });
    const noInstrument = harness({ instrument: null });
    expect(reason(await noInstrument.engine.validate(signal()))).toMatch(/not in the symbol master/);
    const noStop = harness();
    const withoutStop = signal();
    delete withoutStop.stopLoss;
    expect(reason(await noStop.engine.validate(withoutStop))).toMatch(/no stop/);
  });

  it("lets an exit out whatever the book says, even one it cannot read", async () => {
    const held: Position = {
      positionId: "pos_1",
      symbol: OPTION.symbol,
      strategyId: "str_book_pe",
      side: "LONG",
      qty: 65,
      avgEntryPrice: 120,
      status: "OPEN",
      realizedPnl: 0,
      unrealizedPnl: 0,
      openedAt: 0,
      mode: "paper",
    };
    const h = harness({
      position: held,
      book: new Error("no risk book named NOPE"),
      state: { ...FRESH, losingTradesToday: 5 },
    });
    expect(
      await h.engine.validate(signal({ side: "SELL", exitReason: "STOP_LOSS" })),
    ).toEqual({ decision: "approved", reducing: true });
  });

  it("leaves a strategy in no book to the global envelope, as before", async () => {
    const h = harness({ book: null, dailyLoss: 1_000 });
    expect(await h.engine.validate(signal())).toMatchObject({
      decision: "blocked",
      failedCheck: "dailyLoss",
    });
  });
});

describe("risk books (PLAN.md 14.48)", () => {
  it("names the virtual book with the operator's numbers", () => {
    expect(riskBookNamed("VIRTUAL_BOOK")).toMatchObject({
      capital: 40_000,
      riskPerTrade: 1_000,
      maxLotsPerTrade: 1,
      maxOpenPerStrategy: 1,
      maxLosingTradesPerDay: 2,
    });
    expect(() => riskBookNamed("NOPE")).toThrow("no risk book named NOPE");
  });
});
