import { describe, expect, it } from "vitest";
import {
  UNKNOWN_MARKET_VIEW,
  type Instrument,
  type MarketBias,
  type MarketView,
  type Position,
  type RiskDecision,
  type RiskLimits,
  type RiskLog,
  type RecentLosses,
  type RiskRules,
  type SessionPhase,
  type Signal,
} from "@neelkanth/core";
import type { EventName } from "@neelkanth/contracts";
import { RiskEngine } from "./risk-engine.js";
import { DailyLossLedger } from "./daily-loss-ledger.js";
import type { PortfolioSnapshot, RiskPorts } from "./ports.js";

const GLOBAL: RiskLimits = {
  maxDailyLoss: 5000,
  maxPositionSize: 100,
  maxCapitalPerTrade: 50000,
  maxOpenPositions: 5,
  maxExposure: 0.8,
  // With the default signal (price 100, stop 95 → ₹5/unit) and ₹100k
  // allocated, the risk budget is ₹1,000 → 200 units before any cap.
  riskPerTrade: 0.01,
};

function view(bias: MarketBias): MarketView {
  return { ...UNKNOWN_MARKET_VIEW, bias, detail: `test ${bias}` };
}

interface State {
  session: SessionPhase;
  dailyLoss: number;
  openCount: number;
  position: Position | null;
  inflight: boolean;
  portfolio: PortfolioSnapshot;
  /** Which strategy the engine asked the capital of. */
  portfolioAskedFor?: string | undefined;
  /** Past the intraday square-off time. */
  entriesClosed?: boolean;
  global: RiskLimits;
  override: RiskRules | null;
  failReadSession: boolean;
  failReadDailyLoss?: boolean | Error;
  marketView: MarketView;
  instrument: Instrument | null;
  /** The applied lessons' verdict (PLAN.md 14.28); absent = none in scope. */
  lesson?: { blocked: boolean; detail: string } | null;
  lessonAsked?: number;
  /** Today's streak and the week's loss (PLAN.md 14.42); absent = no port. */
  recent?: RecentLosses | Error;
}

function harness(init: Partial<State> = {}) {
  const state: State = {
    session: "open",
    dailyLoss: 0,
    openCount: 0,
    position: null,
    inflight: false,
    portfolio: {
      allocatedCapital: 100_000,
      investedValue: 0,
      availableCapital: 100_000,
    },
    global: GLOBAL,
    override: null,
    failReadSession: false,
    failReadDailyLoss: false,
    marketView: UNKNOWN_MARKET_VIEW, // NEUTRAL — blocks nothing
    instrument: null, // equity by symbol suffix → lot size 1
    ...init,
  };
  const logs: RiskLog[] = [];
  const events: { name: EventName; payload: unknown }[] = [];
  const errors: unknown[] = [];

  const ports: RiskPorts = {
    readSession: () =>
      state.failReadSession
        ? Promise.reject(new Error("redis down"))
        : Promise.resolve(state.session),
    readDailyRealizedLoss: () =>
      state.failReadDailyLoss
        ? Promise.reject(
            state.failReadDailyLoss instanceof Error
              ? state.failReadDailyLoss
              : new Error(
                  "daily-loss ledger not hydrated — the day's realized loss is unknown",
                ),
          )
        : Promise.resolve(state.dailyLoss),
    readOpenPositionCount: () => Promise.resolve(state.openCount),
    readPosition: () => Promise.resolve(state.position),
    hasInflightIntent: () => Promise.resolve(state.inflight),
    readPortfolio: (strategyId) => {
      state.portfolioAskedFor = strategyId;
      return Promise.resolve(state.portfolio);
    },
    entriesClosed: () => state.entriesClosed ?? false,
    readGlobalLimits: () => Promise.resolve(state.global),
    readStrategyOverride: () => Promise.resolve(state.override),
    readMarketView: () => state.marketView,
    readLessonVerdict: () => {
      state.lessonAsked = (state.lessonAsked ?? 0) + 1;
      return state.lesson ?? null;
    },
    readInstrument: () => state.instrument,
    persistRiskLog: (log) => {
      logs.push(log);
      return Promise.resolve();
    },
    publish: (name, payload) => {
      events.push({ name, payload });
      return Promise.resolve();
    },
    ...(state.recent === undefined
      ? {}
      : {
          readRecentLosses: () =>
            state.recent instanceof Error
              ? Promise.reject(state.recent)
              : Promise.resolve(state.recent ?? { streak: 0, weekLoss: 0 }),
        }),
  };
  const engine = new RiskEngine({
    ports,
    onError: (error) => errors.push(error),
  });
  return { engine, state, logs, events, errors };
}

function signal(overrides: Partial<Signal> = {}): Signal {
  return {
    signalId: "sig_1",
    strategyId: "str_1",
    symbol: "NSE:X-EQ",
    side: "BUY",
    confidence: 1,
    qtyProposal: 10,
    // Sizing is risk-based, so a stop is a required input, not decoration.
    stopLoss: 95,
    reason: "test",
    contextSnapshot: {
      price: 100,
      indicators: {},
      session: "open",
      sentiment: 0,
    },
    ts: 1000,
    ...overrides,
  };
}

/**
 * The reason string off a blocked decision, narrowed.
 *
 * `expect.stringContaining` inside `toMatchObject` types as `any`, which the
 * lint rules reject — and rightly: it also silently passes if the decision
 * shape changes. Narrowing first asserts the block AND gives a typed reason.
 */
function blockedReason(decision: RiskDecision): string {
  if (decision.decision !== "blocked") {
    throw new Error(`expected a block, got ${decision.decision}`);
  }
  return decision.reason;
}

const longPosition: Position = {
  positionId: "pos_1",
  symbol: "NSE:X-EQ",
  strategyId: "str_1",
  side: "LONG",
  qty: 10,
  avgEntryPrice: 100,
  status: "OPEN",
  realizedPnl: 0,
  unrealizedPnl: 0,
  openedAt: 0,
  mode: "paper",
};

describe("RiskEngine — approval & logging (plan/14 §7)", () => {
  it("approves a clean signal and logs the decision with all checks", async () => {
    const h = harness();
    const decision = await h.engine.validate(signal());
    expect(decision.decision).toBe("approved");
    // An entry adds risk: the kill switch must still stop it (task 14.9).
    expect(decision).not.toHaveProperty("reducing");
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]?.decision).toBe("approved");
    expect(h.logs[0]?.checks.map((c) => c.check)).toEqual([
      "session",
      "duplicate",
      "marketBias",
      "dailyLoss",
      "positionSize",
    ]);
    expect(h.events).toHaveLength(0); // no RISK_BLOCKED on approval
  });
});

describe("RiskEngine — check 1 session (plan/14 §4.1)", () => {
  it("blocks when the market is not open, even for an exit", async () => {
    const h = harness({ session: "closed", position: longPosition });
    const decision = await h.engine.validate(signal({ side: "SELL" }));
    expect(decision).toMatchObject({
      decision: "blocked",
      failedCheck: "session",
    });
    // Only the session check ran — it's first and absolute (plan/14 §4).
    expect(h.logs[0]?.checks).toHaveLength(1);
    expect(h.events[0]?.name).toBe("RISK_BLOCKED");
  });
});

describe("RiskEngine — check 2 duplicate (plan/14 §4.2)", () => {
  it("blocks an equivalent in-flight intent", async () => {
    const h = harness({ inflight: true });
    const decision = await h.engine.validate(signal());
    expect(decision).toMatchObject({
      decision: "blocked",
      failedCheck: "duplicate",
    });
  });
});

describe("RiskEngine — check 3 daily loss (plan/14 §4.3)", () => {
  it("blocks a risk-increasing signal at the limit (boundary: loss ≥ limit)", async () => {
    const h = harness({ dailyLoss: 5000 });
    const decision = await h.engine.validate(signal());
    expect(decision).toMatchObject({
      decision: "blocked",
      failedCheck: "dailyLoss",
    });
  });

  it("approves just under the limit", async () => {
    // ₹1 of the ₹5,000 left, and since PLAN.md 14.42 the stop must fit in
    // it: a ₹0.50 stop allows 2 shares (a ₹5 one would be refused).
    const h = harness({ dailyLoss: 4999 });
    expect(
      await h.engine.validate(
        signal({ stopLoss: 99.5, qtyProposal: undefined }),
      ),
    ).toEqual({ decision: "approved", cappedQty: 2 });
  });

  it("NEVER blocks an exit on the loss limit (asymmetry, plan/14 §5)", async () => {
    const h = harness({ dailyLoss: 999_999, position: longPosition });
    const decision = await h.engine.validate(signal({ side: "SELL" }));
    expect(decision.decision).toBe("approved");
    const dailyCheck = h.logs[0]?.checks.find((c) => c.check === "dailyLoss");
    expect(dailyCheck?.detail).toContain("exempt");
  });
});

describe("RiskEngine — check 3b applied lessons (PLAN.md 14.28)", () => {
  it("blocks an entry an applied lesson blocks, naming the lesson", async () => {
    const detail =
      "lesson: skip a trade when 60% or more of the heavyweights move against it — 4 of 5 against";
    const h = harness({ lesson: { blocked: true, detail } });
    const decision = await h.engine.validate(signal({ side: "BUY" }));
    expect(decision).toMatchObject({
      decision: "blocked",
      failedCheck: "lesson",
      reason: detail,
    });
    expect(h.logs[0]?.checks.at(-1)).toEqual({
      check: "lesson",
      passed: false,
      detail,
    });
  });

  it("logs a passing lesson and goes on to size the trade", async () => {
    const h = harness({ lesson: { blocked: false, detail: "lesson passed" } });
    expect((await h.engine.validate(signal({ side: "BUY" }))).decision).toBe(
      "approved",
    );
    expect(h.logs[0]?.checks.map((c) => c.check)).toContain("lesson");
  });

  it("never asks about an exit — getting out is always allowed", async () => {
    const h = harness({
      position: longPosition,
      lesson: { blocked: true, detail: "x" },
    });
    const decision = await h.engine.validate(signal({ side: "SELL" }));
    expect(decision).not.toMatchObject({ failedCheck: "lesson" });
    expect(h.state.lessonAsked ?? 0).toBe(0);
  });
});

describe("RiskEngine — check 3 market bias (plan/14 §4)", () => {
  it("blocks a BUY into a bearish market", async () => {
    const h = harness({ marketView: view("BEARISH") });
    const decision = await h.engine.validate(signal({ side: "BUY" }));
    expect(decision).toMatchObject({
      decision: "blocked",
      failedCheck: "marketBias",
    });
  });

  it("blocks a SELL entry into a bullish market", async () => {
    const h = harness({ marketView: view("BULLISH") });
    const decision = await h.engine.validate(signal({ side: "SELL" }));
    expect(decision).toMatchObject({
      decision: "blocked",
      failedCheck: "marketBias",
    });
  });

  it("allows a BUY into a bullish market", async () => {
    const h = harness({ marketView: view("BULLISH") });
    expect((await h.engine.validate(signal({ side: "BUY" }))).decision).toBe(
      "approved",
    );
  });

  /**
   * NEUTRAL means direction and participation disagree. Blocking both sides
   * there would halt trading on ambiguity rather than on evidence.
   */
  it("allows both sides when the market is neutral", async () => {
    const h = harness({ marketView: view("NEUTRAL") });
    expect((await h.engine.validate(signal({ side: "BUY" }))).decision).toBe(
      "approved",
    );
  });

  it("exempts an exit — getting out is allowed against any market", async () => {
    const h = harness({
      position: longPosition,
      marketView: view("BULLISH"), // a SELL would be blocked as an entry
    });
    const decision = await h.engine.validate(signal({ side: "SELL" }));
    expect(decision.decision).toBe("approved");
  });

  /**
   * Every option entry is a BUY (14.8), so the order side alone said
   * "bullish" for a bought put. Paper, 2026-11-23: four put entries were
   * refused as "BUY against a BEARISH market" on a −2% day.
   */
  describe("an option entry is judged by its direction, not its order side", () => {
    const put = {
      symbol: "NSE:NIFTY26NOV25550PE",
      underlyingSymbol: "NSE:NIFTY50-INDEX",
    };
    const call = {
      symbol: "NSE:NIFTY26NOV25550CE",
      underlyingSymbol: "NSE:NIFTY50-INDEX",
    };

    it("allows a bought put into a bearish market", async () => {
      const h = harness({ marketView: view("BEARISH") });
      const decision = await h.engine.validate(signal({ ...put, side: "BUY" }));
      // Later checks (F&O sizing needs the contract) are not this test's
      // business; the market-bias check must pass and must not be the block.
      expect(decision).not.toMatchObject({ failedCheck: "marketBias" });
      const check = h.logs[0]?.checks.find((c) => c.check === "marketBias");
      expect(check?.passed).toBe(true);
    });

    it("blocks a bought put into a bullish market", async () => {
      const h = harness({ marketView: view("BULLISH") });
      const decision = await h.engine.validate(signal({ ...put, side: "BUY" }));
      expect(decision).toMatchObject({
        decision: "blocked",
        failedCheck: "marketBias",
      });
    });

    it("still blocks a bought call into a bearish market", async () => {
      const h = harness({ marketView: view("BEARISH") });
      const decision = await h.engine.validate(
        signal({ ...call, side: "BUY" }),
      );
      expect(decision).toMatchObject({
        decision: "blocked",
        failedCheck: "marketBias",
      });
    });

    it("never reads an equity ending in PE as a put", async () => {
      const h = harness({ marketView: view("BEARISH") });
      const decision = await h.engine.validate(
        signal({ symbol: "NSE:ACMEPE", side: "BUY" }),
      );
      expect(decision).toMatchObject({
        decision: "blocked",
        failedCheck: "marketBias",
      });
    });
  });

  it("records the market read on the log even when it passes", async () => {
    const h = harness({ marketView: view("BULLISH") });
    await h.engine.validate(signal({ side: "BUY" }));
    const check = h.logs[0]?.checks.find((c) => c.check === "marketBias");
    expect(check?.passed).toBe(true);
    expect(check?.detail).toContain("BULLISH");
  });
});

describe("RiskEngine — check 5 risk-based sizing (plan/14 §4.4)", () => {
  /**
   * The headline behaviour: size follows the risk budget, not the strategy's
   * placeholder quantity. ₹100k × 1% = ₹1,000 risked ÷ ₹5 per unit = 200,
   * then capped by maxPositionSize 100.
   */
  it("sizes from the risk budget and the stop distance", async () => {
    const h = harness({ global: { ...GLOBAL, maxPositionSize: 1000 } });
    const decision = await h.engine.validate(
      signal({ qtyProposal: undefined }),
    );
    expect(decision).toEqual({ decision: "approved", cappedQty: 200 });
  });

  it("sizes larger on a tighter stop, for the same rupee risk", async () => {
    // Every other cap lifted, so the risk arithmetic is what binds.
    const h = harness({
      global: {
        ...GLOBAL,
        maxPositionSize: 10_000,
        maxCapitalPerTrade: 1_000_000,
        maxExposure: 1,
      },
    });
    // No qtyProposal — the strategy's placeholder would cap both at 10 and
    // hide the very effect under test.
    const wide = await h.engine.validate(
      signal({ stopLoss: 90, qtyProposal: undefined }), // ₹10/unit
    );
    const tight = await h.engine.validate(
      signal({ stopLoss: 99, qtyProposal: undefined }), // ₹1/unit
    );
    expect(wide).toEqual({ decision: "approved", cappedQty: 100 });
    expect(tight).toEqual({ decision: "approved", cappedQty: 1000 });
  });

  it("always reports the sized quantity, so the order never falls back to the proposal", async () => {
    const h = harness();
    const decision = await h.engine.validate(signal({ qtyProposal: 100 }));
    expect(decision).toEqual({ decision: "approved", cappedQty: 100 });
  });

  it("treats qtyProposal as a ceiling on intent", async () => {
    const h = harness();
    const decision = await h.engine.validate(signal({ qtyProposal: 7 }));
    expect(decision).toEqual({ decision: "approved", cappedQty: 7 });
  });

  it("blocks an entry with no stop — risk would be unnameable", async () => {
    const h = harness();
    const decision = await h.engine.validate(signal({ stopLoss: undefined }));
    expect(decision).toMatchObject({
      decision: "blocked",
      failedCheck: "positionSize",
    });
    expect(blockedReason(decision)).toContain("stop");
  });

  it("blocks when the stop sits exactly on the entry", async () => {
    const h = harness();
    const decision = await h.engine.validate(signal({ stopLoss: 100 }));
    expect(decision).toMatchObject({
      decision: "blocked",
      failedCheck: "positionSize",
    });
  });

  it("caps by per-trade capital", async () => {
    const h = harness({
      global: { ...GLOBAL, maxCapitalPerTrade: 5000 }, // price 100 → 50 units
    });
    const decision = await h.engine.validate(signal({ qtyProposal: 80 }));
    expect(decision).toEqual({ decision: "approved", cappedQty: 50 });
  });

  it("caps by remaining exposure budget", async () => {
    const h = harness({
      portfolio: {
        allocatedCapital: 100_000,
        investedValue: 79_000, // budget = 0.8·100k − 79k = 1000 → 10 units @100
        availableCapital: 21_000,
      },
    });
    const decision = await h.engine.validate(signal({ qtyProposal: 50 }));
    expect(decision).toEqual({ decision: "approved", cappedQty: 10 });
  });

  it("blocks a NEW position when max open positions is reached", async () => {
    const h = harness({ openCount: 5 }); // == maxOpenPositions
    const decision = await h.engine.validate(signal());
    expect(decision).toMatchObject({
      decision: "blocked",
      failedCheck: "positionSize",
    });
  });

  it("sizes a signal against its own strategy's capital (2026-11-18)", async () => {
    const h = harness();
    await h.engine.validate(signal({ strategyId: "str_orb" }));
    expect(h.state.portfolioAskedFor).toBe("str_orb");
  });

  it("refuses a new entry after the square-off time, never an exit (2026-11-18)", async () => {
    const h = harness({ entriesClosed: true });
    expect(await h.engine.validate(signal())).toMatchObject({
      decision: "blocked",
      failedCheck: "session",
      reason: expect.stringMatching(/square-off/) as unknown,
    });
    const exiting = harness({ entriesClosed: true, position: longPosition });
    expect(
      await exiting.engine.validate(
        signal({
          side: "SELL",
          positionId: longPosition.positionId,
          exitReason: "SESSION_CLOSE",
        }),
      ),
    ).toMatchObject({ decision: "approved" });
  });

  it("blocks when there is no capacity at all", async () => {
    const h = harness({
      portfolio: {
        allocatedCapital: 100_000,
        investedValue: 0,
        availableCapital: 50, // < one unit at price 100
      },
    });
    const decision = await h.engine.validate(signal({ qtyProposal: 10 }));
    expect(decision).toMatchObject({
      decision: "blocked",
      failedCheck: "positionSize",
    });
  });

  it("exempts an exit from the size check entirely (plan/14 §5)", async () => {
    const h = harness({
      position: longPosition,
      portfolio: {
        allocatedCapital: 100_000,
        investedValue: 100_000,
        availableCapital: 0,
      },
    });
    // No capacity, but it's an exit — approved anyway.
    const decision = await h.engine.validate(
      signal({ side: "SELL", qtyProposal: 10 }),
    );
    expect(decision.decision).toBe("approved");
  });

  /**
   * Task 14.9: the kill switch lets through only what this says reduces. It
   * is judged from the position held, so an exit-labelled signal with nothing
   * to close is not reducing — it would open a position.
   */
  it("marks an approval reducing only when it closes the position held", async () => {
    const exit = harness({ position: longPosition });
    expect(
      await exit.engine.validate(signal({ side: "SELL", qtyProposal: 10 })),
    ).toEqual({ decision: "approved", reducing: true });

    const flat = harness();
    const entry = await flat.engine.validate(
      signal({ side: "SELL", exitReason: "STOP_LOSS", qtyProposal: 10 }),
    );
    expect(entry).not.toHaveProperty("reducing");

    const adding = harness({ position: longPosition });
    expect(
      await adding.engine.validate(signal({ side: "BUY" })),
    ).not.toHaveProperty("reducing");
  });

  it("honors a stricter per-strategy override", async () => {
    const h = harness({ override: { maxPositionSize: 20 } });
    const decision = await h.engine.validate(signal({ qtyProposal: 80 }));
    expect(decision).toEqual({ decision: "approved", cappedQty: 20 });
  });

  it("honors a stricter per-strategy riskPerTrade", async () => {
    const h = harness({
      global: { ...GLOBAL, maxPositionSize: 1000 },
      override: { riskPerTrade: 0.005 }, // ₹500 ÷ ₹5 = 100
    });
    const decision = await h.engine.validate(
      signal({ qtyProposal: undefined }),
    );
    expect(decision).toEqual({ decision: "approved", cappedQty: 100 });
  });
});

describe("RiskEngine — lot rounding for derivatives (plan/17 §7)", () => {
  const future: Instrument = {
    symbol: "NSE:NIFTY26SEPFUT",
    kind: "FUTURE",
    lotSize: 75,
    tickSize: 0.05,
    underlying: "NIFTY",
    expiry: 4_000_000_000_000,
  };

  it("rounds DOWN to whole lots", async () => {
    const h = harness({
      instrument: future,
      global: { ...GLOBAL, maxPositionSize: 1000 },
    });
    // Risk allows 200 units; 200/75 = 2.67 lots → 2 lots = 150.
    const decision = await h.engine.validate(
      signal({ symbol: future.symbol, qtyProposal: undefined }),
    );
    expect(decision).toEqual({ decision: "approved", cappedQty: 150 });
  });

  it("blocks when a single lot does not fit the budget", async () => {
    const h = harness({
      instrument: { ...future, lotSize: 500 },
      global: { ...GLOBAL, maxPositionSize: 1000 },
    });
    const decision = await h.engine.validate(
      signal({ symbol: future.symbol, qtyProposal: undefined }),
    );
    expect(decision).toMatchObject({
      decision: "blocked",
      failedCheck: "positionSize",
    });
    expect(blockedReason(decision)).toContain("lot");
  });

  /**
   * A wrong multiplier mis-sizes every order and does not fail loudly, so an
   * unknown derivative is refused rather than assumed to be lot size 1.
   */
  it("refuses a non-equity symbol missing from the master", async () => {
    const h = harness({ instrument: null });
    const decision = await h.engine.validate(
      signal({ symbol: "NSE:NIFTY26SEPFUT" }),
    );
    expect(decision).toMatchObject({
      decision: "blocked",
      failedCheck: "positionSize",
    });
    expect(blockedReason(decision)).toContain("symbol master");
  });

  it("still sizes equity at lot 1 when the master is empty", async () => {
    const h = harness({ instrument: null });
    const decision = await h.engine.validate(signal({ symbol: "NSE:X-EQ" }));
    expect(decision.decision).toBe("approved");
  });
});

describe("RiskEngine — fail-closed (plan/14 §9)", () => {
  it("blocks and logs when risk state cannot be read", async () => {
    const h = harness({ failReadSession: true });
    const decision = await h.engine.validate(signal());
    expect(decision).toMatchObject({
      decision: "blocked",
      failedCheck: "session",
    });
    expect(decision.decision === "blocked" && decision.reason).toContain(
      "fail closed",
    );
    expect(h.errors).toHaveLength(1);
  });

  it("fails closed on an unknown day when daily loss cannot be read (Task 0.7)", async () => {
    const h = harness({ failReadDailyLoss: true });
    const decision = await h.engine.validate(signal());
    expect(decision).toMatchObject({
      decision: "blocked",
      failedCheck: "dailyLoss",
    });
    expect(decision.decision === "blocked" && decision.reason).toContain(
      "fail closed",
    );
    expect(h.errors).toHaveLength(1);
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]?.decision).toBe("blocked");
    expect(h.logs[0]?.failedCheck).toBe("dailyLoss");
    expect(h.events[0]?.name).toBe("RISK_BLOCKED");
    expect((h.events[0]?.payload as { failedCheck?: string }).failedCheck).toBe(
      "dailyLoss",
    );
  });

  it("still allows exits even when the day is unknown (asymmetry, plan/14 §5)", async () => {
    const h = harness({
      failReadDailyLoss: true,
      position: longPosition,
    });
    const decision = await h.engine.validate(signal({ side: "SELL" }));
    expect(decision.decision).toBe("approved");
    expect(h.errors).toHaveLength(0); // dailyLoss check is exempt for risk-reducing exits
  });

  it("fails closed when wired to a DailyLossLedger that has not been hydrated", async () => {
    const fakePorts = {
      read: () => Promise.resolve(null),
      write: () => Promise.resolve(),
    };
    const ledger = new DailyLossLedger({
      ports: fakePorts,
      onError: () => undefined,
    });
    // Ledger is NOT hydrated.
    const h = harness();
    // Replicate runtime.ts wiring where readDailyRealizedLoss delegates to ledger.lossFrom()
    (h.engine as unknown as { ports: RiskPorts }).ports.readDailyRealizedLoss =
      () => Promise.resolve(ledger.lossFrom(0, "2026-09-24"));

    const decision = await h.engine.validate(signal());
    expect(decision).toMatchObject({
      decision: "blocked",
      failedCheck: "dailyLoss",
    });
    expect(h.errors).toHaveLength(1);
    expect((h.errors[0] as Error).message).toContain("not hydrated");
  });
});

describe("RiskEngine — skill 4's loss guards (PLAN.md 14.42)", () => {
  it("pauses new entries for the session after 3 losses in a row", async () => {
    const h = harness({ recent: { streak: 3, weekLoss: 0 } });
    const decision = await h.engine.validate(signal());
    expect(decision).toMatchObject({ failedCheck: "lossStreak" });
    expect(blockedReason(decision)).toContain("3 losses in a row");
  });

  it("lets entries through after 2, logging both guards in order", async () => {
    const h = harness({ recent: { streak: 2, weekLoss: 1000 } });
    const decision = await h.engine.validate(signal());
    expect(decision.decision).toBe("approved");
    expect(h.logs[0]?.checks.map((c) => c.check)).toEqual([
      "session",
      "duplicate",
      "marketBias",
      "dailyLoss",
      "weeklyLoss",
      "lossStreak",
      "positionSize",
    ]);
  });

  it("stops new entries once the week has lost twice the daily limit", async () => {
    // Daily limit ₹5,000, so the week's cap is ₹10,000.
    const h = harness({ recent: { streak: 0, weekLoss: 10_000 } });
    const decision = await h.engine.validate(signal());
    expect(decision).toMatchObject({ failedCheck: "weeklyLoss" });
    expect(blockedReason(decision)).toContain("10000");
  });

  it("holds the operator's own streak and weekly limits when set", async () => {
    const global = { ...GLOBAL, maxLossStreak: 2, maxWeeklyLoss: 7000 };
    const streak = harness({ global, recent: { streak: 2, weekLoss: 0 } });
    expect(await streak.engine.validate(signal())).toMatchObject({
      failedCheck: "lossStreak",
    });
    const week = harness({ global, recent: { streak: 0, weekLoss: 7000 } });
    expect(await week.engine.validate(signal())).toMatchObject({
      failedCheck: "weeklyLoss",
    });
  });

  it("never blocks an exit, however bad the day or the week", async () => {
    const h = harness({
      position: longPosition,
      recent: { streak: 6, weekLoss: 50_000 },
    });
    const decision = await h.engine.validate(signal({ side: "SELL" }));
    expect(decision).toEqual({ decision: "approved", reducing: true });
  });

  it("fails closed when the trade record cannot be read", async () => {
    const h = harness({ recent: new Error("mongo down") });
    const decision = await h.engine.validate(signal());
    expect(decision).toMatchObject({ failedCheck: "weeklyLoss" });
    expect(blockedReason(decision)).toContain("fail closed");
    expect(h.errors).toHaveLength(1);
  });

  it("sizes so the stop cannot lose more than the day's loss room", async () => {
    // ₹4,700 lost of ₹5,000: ₹300 left. ₹5 a share at the stop → 60 shares,
    // where the ₹1,000 risk budget alone would allow 200.
    const h = harness({ dailyLoss: 4_700 });
    const decision = await h.engine.validate(
      signal({ qtyProposal: undefined }),
    );
    expect(decision).toEqual({ decision: "approved", cappedQty: 60 });
    expect(h.logs[0]?.checks.at(-1)?.detail).toContain("loss limit");
  });

  it("nor more than the week's loss room", async () => {
    // ₹9,800 lost of the week's ₹10,000: ₹200 left → 40 shares.
    const h = harness({ recent: { streak: 0, weekLoss: 9_800 } });
    const decision = await h.engine.validate(
      signal({ qtyProposal: undefined }),
    );
    expect(decision).toEqual({ decision: "approved", cappedQty: 40 });
  });

  it("refuses an entry whose single share would lose more than is left", async () => {
    const h = harness({ dailyLoss: 4_998 }); // ₹2 left, ₹5 a share
    const decision = await h.engine.validate(
      signal({ qtyProposal: undefined }),
    );
    expect(decision).toMatchObject({ failedCheck: "positionSize" });
    expect(blockedReason(decision)).toContain("loss limit");
  });
});
