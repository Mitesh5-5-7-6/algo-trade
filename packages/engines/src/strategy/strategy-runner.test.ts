import { describe, expect, it } from "vitest";
import { z } from "zod";
import type {
  DerivativeTarget,
  Instrument,
  MarketContext,
  Position,
  SessionContext,
  Signal,
  StrategyConfig,
  StrategyVerdict,
} from "@neelkanth/core";
import { strategyVersionOf } from "@neelkanth/core";
import type { EventName } from "@neelkanth/contracts";
import {
  StrategyRegistry,
  type SignalResolution,
  type StrategyDefinition,
} from "@neelkanth/strategies";
import { StrategyRunner } from "./strategy-runner.js";
import type { StrategyPorts } from "./ports.js";

const EmptyParams = z.object({});

function def(
  type: string,
  analyze: (c: MarketContext) => StrategyVerdict,
  required: StrategyDefinition<
    unknown,
    unknown
  >["requiredIndicators"] = () => [],
): StrategyDefinition<Record<string, never>, Record<string, never>> {
  return {
    type,
    paramsSchema: EmptyParams,
    interval: () => "5m",
    requiredIndicators: required,
    warmupBars: () => 0,
    init: () => ({}),
    analyze,
  };
}

const buy: StrategyVerdict = {
  side: "BUY",
  confidence: 1,
  qtyProposal: 10,
  stopLoss: 90,
  target: 130,
  reason: "test buy",
};

function harness(
  opts: {
    minConfidence?: number;
    maxErrors?: number;
    recordNotReady?: boolean;
  } = {},
) {
  const registry = new StrategyRegistry();
  registry.register(def("ALWAYS_BUY", () => buy));
  registry.register(
    def("HOLDER", () => ({
      side: "HOLD",
      confidence: 0,
      reason: "waiting",
    })),
  );
  registry.register(
    def(
      "NEEDS_EMA",
      () => buy,
      () => [{ kind: "ema", period: 5 }],
    ),
  );
  registry.register(
    def("LOW_CONF", () => ({
      side: "BUY",
      confidence: 0.2,
      reason: "weak",
    })),
  );
  registry.register(
    def("THROWS", () => {
      throw new Error("strategy blew up");
    }),
  );
  // Phase 3 D1: a strategy that closes what is held rather than proposing the
  // opposite side. HOLD is what it returns for "not an entry".
  registry.register(
    def("EXITER", () => ({
      side: "HOLD",
      confidence: 1,
      exit: true,
      reason: "done with this one",
    })),
  );
  // The same exit, written the way EMA and RSI write theirs: naming the side
  // that would close a long. Audit A2 — while flat, that side must not open.
  registry.register(
    def("EXIT_SELLER", () => ({
      side: "SELL",
      confidence: 1,
      exit: true,
      reason: "done with this one",
    })),
  );
  // Analyses one series, trades a contract derived from another — the split
  // the derivative path exists to handle.
  registry.register({
    ...def("OPTION_BUYER", () => ({
      side: "BUY",
      confidence: 1,
      stopLossPct: 0.3,
      targetPct: 0.6,
      reason: "index breakout",
    })),
    derivative: () => ({
      underlying: "NIFTY",
      kind: "OPTION" as const,
      strikeOffset: 0,
    }),
  });

  // The bearish half: its verdict says SELL, meaning "buy a put", and it keeps
  // what it is told about its proposals so a test can see the side it hears.
  const outcomes: SignalResolution[] = [];
  registry.register({
    ...def("OPTION_PUT_BUYER", () => ({
      side: "SELL",
      confidence: 1,
      stopLossPct: 0.3,
      targetPct: 0.6,
      reason: "index breakdown",
    })),
    derivative: () => ({
      underlying: "NIFTY",
      kind: "OPTION" as const,
      strikeOffset: 0,
    }),
    onSignalOutcome: (_state, resolution) => outcomes.push(resolution),
  });
  // A future has no call/put split: selling one IS the bearish trade.
  registry.register({
    ...def("FUTURE_SELLER", () => ({
      side: "SELL",
      confidence: 1,
      stopLoss: 25_100,
      reason: "index breakdown",
    })),
    derivative: () => ({
      underlying: "NIFTY",
      kind: "FUTURE" as const,
      strikeOffset: 0,
    }),
  });
  registry.register(
    def("TRAILER", () => ({
      side: "HOLD",
      confidence: 0,
      stopLoss: 105, // a trailing-stop update riding on a HOLD (plan/15 §5)
      reason: "trend intact — trailing",
    })),
  );

  const signals: Signal[] = [];
  const events: { name: EventName; payload: unknown }[] = [];
  const handoffs: Signal[] = [];
  const errors: { error: unknown; context: Record<string, unknown> }[] = [];
  const provisioned: { symbol: string; specs: unknown }[] = [];
  const stopUpdates: [string, string, number][] = [];
  let session: SessionContext = {
    phase: "open",
    minutesSinceOpen: 30,
    sessionOpenTs: 0,
  };
  let position: Position | null = null;
  /** Contract the fake master resolves to; null means "cannot be resolved". */
  let contract: Instrument | null = null;
  /** Price the fake feed reports for the resolved contract. */
  let contractPrice: number | null = null;
  const resolved: { target: DerivativeTarget; side: string; spot: number }[] =
    [];

  const ports: StrategyPorts = {
    readSession: () => Promise.resolve(session),
    readCandleWindow: () => Promise.resolve([]),
    readPosition: () => Promise.resolve(position),
    readSentiment: () => Promise.resolve(0),
    resolveContract: (target, side, spot) => {
      resolved.push({ target, side, spot });
      return contract;
    },
    readPrice: () => contractPrice,
    persistSignal(signal) {
      signals.push(signal);
      return Promise.resolve();
    },
    publish(name, payload) {
      events.push({ name, payload });
      return Promise.resolve();
    },
  };

  let idSeq = 0;
  const runner = new StrategyRunner({
    registry,
    ports,
    ...(opts.recordNotReady === undefined
      ? {}
      : { recordNotReady: opts.recordNotReady }),
    provisionIndicators: (symbol, _interval, specs) => {
      provisioned.push({ symbol, specs });
      return Promise.resolve();
    },
    handoff: (signal) => {
      handoffs.push(signal);
      return Promise.resolve();
    },
    updateStop: (strategyId, symbol, stopLoss) => {
      stopUpdates.push([strategyId, symbol, stopLoss]);
    },
    nextSignalId: () => {
      idSeq += 1;
      return `sig_${String(idSeq)}`;
    },
    ...(opts.minConfidence === undefined
      ? {}
      : { minConfidence: opts.minConfidence }),
    ...(opts.maxErrors === undefined ? {} : { maxErrors: opts.maxErrors }),
    onError: (error, context) => errors.push({ error, context }),
  });

  return {
    runner,
    signals,
    events,
    handoffs,
    errors,
    provisioned,
    resolved,
    outcomes,
    stopUpdates,
    setSession: (s: SessionContext) => (session = s),
    setPosition: (p: Position | null) => (position = p),
    setContract: (c: Instrument | null, price: number | null) => {
      contract = c;
      contractPrice = price;
    },
  };
}

function config(type: string, symbols = ["NSE:X-EQ"]): StrategyConfig {
  return {
    strategyId: `str_${type}`,
    ownerId: "u",
    type,
    name: type,
    params: {},
    symbols,
    enabled: true,
    status: "active",
    createdAt: 0,
    updatedAt: 0,
  };
}

const candle = (close: number, ts = 1000) => ({
  symbol: "NSE:X-EQ",
  interval: "5m" as const,
  source: "LIVE_TICK" as const,
  open: close,
  high: close,
  low: close,
  close,
  volume: 1,
  ts,
});
const indicators = (values: Record<string, number>, ts = 1000) => ({
  symbol: "NSE:X-EQ",
  interval: "5m",
  indicators: values,
  ts,
});

async function fireBar(
  h: ReturnType<typeof harness>,
  close: number,
  values: Record<string, number> = {},
  ts = 1000,
) {
  h.runner.onCandleClosed(candle(close, ts));
  await h.runner.onIndicatorsUpdated(indicators(values, ts));
}

describe("StrategyRunner enable/disable (plan/15 §4)", () => {
  it("provisions indicators on enable and throws on an unknown type", async () => {
    const h = harness();
    await h.runner.enable(config("NEEDS_EMA"));
    expect(h.provisioned).toHaveLength(1);
    expect(h.provisioned[0]?.specs).toEqual([{ kind: "ema", period: 5 }]);

    await expect(h.runner.enable(config("GHOST"))).rejects.toThrow(
      /unknown strategy type/,
    );
  });

  it("stops running a disabled strategy", async () => {
    const h = harness();
    await h.runner.enable(config("ALWAYS_BUY"));
    h.runner.disable("str_ALWAYS_BUY");
    await fireBar(h, 150);
    expect(h.signals).toHaveLength(0);
  });
});

describe("StrategyRunner decision path (plan/15 §4, §6)", () => {
  it("records a BUY, emits SIGNAL_CREATED, and hands off synchronously", async () => {
    const h = harness();
    await h.runner.enable(config("ALWAYS_BUY"));
    await fireBar(h, 150);

    expect(h.signals).toHaveLength(1);
    expect(h.signals[0]?.side).toBe("BUY");
    expect(h.signals[0]?.contextSnapshot.price).toBe(150);
    expect(h.events.filter((e) => e.name === "SIGNAL_CREATED")).toHaveLength(1);
    expect(h.handoffs).toHaveLength(1);
  });

  it("records a HOLD but never forwards it (plan/15 §4)", async () => {
    const h = harness();
    await h.runner.enable(config("HOLDER"));
    await fireBar(h, 150);
    expect(h.signals).toHaveLength(1);
    expect(h.signals[0]?.side).toBe("HOLD");
    expect(h.handoffs).toHaveLength(0);
  });

  it("records but does not forward a sub-threshold signal (plan/15 §6)", async () => {
    const h = harness({ minConfidence: 0.5 });
    await h.runner.enable(config("LOW_CONF"));
    await fireBar(h, 150);
    expect(h.signals).toHaveLength(1);
    expect(h.handoffs).toHaveLength(0);
  });
});

describe("StrategyRunner gating (plan/15 §4, plan/18 §4)", () => {
  it("does not analyze until required indicators are ready, recording nothing by default", async () => {
    const h = harness();
    await h.runner.enable(config("NEEDS_EMA"));
    await fireBar(h, 150, {}); // ema5 absent → skipped; a replay's record is unchanged
    expect(h.signals).toHaveLength(0);
    await fireBar(h, 150, { ema5: 148 }, 2000); // ready
    expect(h.signals).toHaveLength(1);
  });

  it("says what it is waiting for when asked to, as the live runtime does (2026-11-18)", async () => {
    const h = harness({ recordNotReady: true });
    await h.runner.enable(config("NEEDS_EMA"));
    await fireBar(h, 150, {}); // ema5 absent → a HOLD naming it, no analysis
    expect(h.signals).toMatchObject([
      { side: "HOLD", reason: "indicators not ready: ema5" },
    ]);
    expect(h.handoffs).toHaveLength(0);
    await fireBar(h, 150, { ema5: 148 }, 2000); // ready
    expect(h.signals).toHaveLength(2);
    expect(h.signals[1]?.reason).not.toMatch(/not ready/);
  });

  it("does not decide when the market is not open", async () => {
    const h = harness();
    await h.runner.enable(config("ALWAYS_BUY"));
    h.setSession({ phase: "closed", minutesSinceOpen: -10, sessionOpenTs: 0 });
    await fireBar(h, 150);
    expect(h.signals).toHaveLength(0);
  });

  it("ignores an indicator update that doesn't match the cached bar", async () => {
    const h = harness();
    await h.runner.enable(config("ALWAYS_BUY"));
    h.runner.onCandleClosed(candle(150, 1000));
    await h.runner.onIndicatorsUpdated(indicators({}, 9999)); // ts mismatch
    expect(h.signals).toHaveLength(0);
  });
});

describe("StrategyRunner isolation (plan/15 §7)", () => {
  it("contains a throwing analyze and auto-disables after repeated failures", async () => {
    const h = harness({ maxErrors: 2 });
    await h.runner.enable(config("THROWS"));

    await fireBar(h, 150, {}, 1000);
    await fireBar(h, 150, {}, 2000);
    expect(h.errors).toHaveLength(2);
    expect(h.errors[1]?.context["errored"]).toBe(true);

    // Now errored: further bars are skipped, no more errors accrue.
    await fireBar(h, 150, {}, 3000);
    expect(h.errors).toHaveLength(2);
    expect(h.signals).toHaveLength(0);
  });
});

describe("StrategyRunner derivative resolution (plan/15 §4, plan/17 §7)", () => {
  const NIFTY_CE: Instrument = {
    symbol: "NSE:NIFTY26SEP25000CE",
    kind: "OPTION",
    lotSize: 65,
    tickSize: 0.05,
    underlying: "NIFTY",
    expiry: 4_000_000_000_000,
    strike: 25_000,
    optionType: "CE",
  };
  const NIFTY_PE: Instrument = {
    ...NIFTY_CE,
    symbol: "NSE:NIFTY26SEP25000PE",
    optionType: "PE",
  };
  const NIFTY_FUT: Instrument = {
    symbol: "NSE:NIFTY26SEPFUT",
    kind: "FUTURE",
    lotSize: 65,
    tickSize: 0.1,
    underlying: "NIFTY",
    expiry: 4_000_000_000_000,
  };

  function derivativeHarness() {
    const h = harness();
    return h;
  }

  it("trades the resolved CONTRACT, priced at the contract — not the index", async () => {
    const h = derivativeHarness();
    h.setContract(NIFTY_CE, 150);
    await h.runner.enable(config("OPTION_BUYER"));
    await fireBar(h, 25_012); // index level

    const signal = h.signals[0];
    expect(signal?.symbol).toBe("NSE:NIFTY26SEP25000CE");
    // The audit trail keeps what was analysed.
    expect(signal?.underlyingSymbol).toBe("NSE:X-EQ");
    // Sizing divides a risk budget by this. The index level would misprice
    // the position by two orders of magnitude.
    expect(signal?.contextSnapshot.price).toBe(150);
    expect(h.handoffs).toHaveLength(1);
  });

  it("resolves percentage stops against the premium, not the index", async () => {
    const h = derivativeHarness();
    h.setContract(NIFTY_CE, 150);
    await h.runner.enable(config("OPTION_BUYER"));
    await fireBar(h, 25_012);

    expect(h.signals[0]?.stopLoss).toBeCloseTo(105, 6); // 150 × (1 − 0.3)
    expect(h.signals[0]?.target).toBeCloseTo(240, 6); // 150 × (1 + 0.6)
  });

  it("passes the index spot and the side to the resolver", async () => {
    const h = derivativeHarness();
    h.setContract(NIFTY_CE, 150);
    await h.runner.enable(config("OPTION_BUYER"));
    await fireBar(h, 25_012);

    expect(h.resolved[0]?.spot).toBe(25_012);
    expect(h.resolved[0]?.side).toBe("BUY");
    expect(h.resolved[0]?.target.underlying).toBe("NIFTY");
  });

  /**
   * An index has no tradable contract, so falling back to the analysed symbol
   * would place an order the broker is certain to reject.
   */
  it("does not forward when the contract cannot be resolved", async () => {
    const h = derivativeHarness();
    h.setContract(null, null);
    await h.runner.enable(config("OPTION_BUYER"));
    await fireBar(h, 25_012);

    expect(h.handoffs).toHaveLength(0);
    // Recorded, so the evaluation is not lost — silence would read as
    // "the strategy never ran".
    expect(h.signals).toHaveLength(1);
    expect(h.signals[0]?.side).toBe("HOLD");
    expect(h.signals[0]?.reason).toContain("contract unresolved");
    expect(h.errors).toHaveLength(1);
  });

  it("does not forward a resolved contract that has no price yet", async () => {
    const h = derivativeHarness();
    h.setContract(NIFTY_CE, null); // resolved, never ticked
    await h.runner.enable(config("OPTION_BUYER"));
    await fireBar(h, 25_012);

    expect(h.handoffs).toHaveLength(0);
    expect(h.signals[0]?.side).toBe("HOLD");
  });

  /**
   * A bearish option verdict picks a PUT and BUYS it. Forwarding the verdict's
   * SELL wrote the put instead: a short whose loss runs to the strike, its percentage
   * stop below the premium — on the profit side of a short.
   */
  it("buys the put a bearish option verdict chose — never sells it", async () => {
    const h = derivativeHarness();
    h.setContract(NIFTY_PE, 120);
    await h.runner.enable(config("OPTION_PUT_BUYER"));
    await fireBar(h, 24_988);

    // The direction still chooses the contract: SELL resolves a put.
    expect(h.resolved[0]?.side).toBe("SELL");
    expect(h.handoffs).toHaveLength(1);
    expect(h.handoffs[0]).toMatchObject({
      symbol: "NSE:NIFTY26SEP25000PE",
      side: "BUY",
    });
    expect(h.handoffs[0]?.exitReason).toBeUndefined();
    // Long premium: the stop is below what was paid, the target above.
    expect(h.handoffs[0]?.stopLoss).toBeCloseTo(84, 6); // 120 × (1 − 0.3)
    expect(h.handoffs[0]?.target).toBeCloseTo(192, 6); // 120 × (1 + 0.6)
  });

  /**
   * The strategy hears back about the direction it proposed. A latch keyed on
   * side — ORB's is — would otherwise move its bullish entry when the put it
   * bought fills.
   */
  it("reports a put's outcome to the strategy as the SELL it proposed", async () => {
    const h = derivativeHarness();
    h.setContract(NIFTY_PE, 120);
    await h.runner.enable(config("OPTION_PUT_BUYER"));
    await fireBar(h, 24_988);

    h.runner.onRiskBlocked({
      signalId: "sig_1",
      strategyId: "str_OPTION_PUT_BUYER",
      symbol: "NSE:NIFTY26SEP25000PE",
      failedCheck: "positionSize",
      reason: "test",
      ts: 1000,
    });
    expect(h.outcomes).toEqual([
      expect.objectContaining({
        signalId: "sig_1",
        side: "SELL",
        status: "REJECTED",
      }),
    ]);
  });

  /** A future has no call/put split, so its bearish verdict stays a SELL. */
  it("still sells a future on a bearish verdict", async () => {
    const h = derivativeHarness();
    h.setContract(NIFTY_FUT, 25_000);
    await h.runner.enable(config("FUTURE_SELLER"));
    await fireBar(h, 24_988);

    expect(h.handoffs[0]).toMatchObject({
      symbol: "NSE:NIFTY26SEPFUT",
      side: "SELL",
    });
  });

  it("reports its derivative targets so the runtime can subscribe them", async () => {
    const h = derivativeHarness();
    await h.runner.enable(config("OPTION_BUYER"));
    expect(h.runner.derivativeTargets()).toEqual([
      {
        symbol: "NSE:X-EQ",
        target: { underlying: "NIFTY", kind: "OPTION", strikeOffset: 0 },
      },
    ]);
  });

  it("leaves an ordinary strategy trading what it analysed", async () => {
    const h = derivativeHarness();
    await h.runner.enable(config("ALWAYS_BUY"));
    await fireBar(h, 150);
    expect(h.signals[0]?.symbol).toBe("NSE:X-EQ");
    expect(h.signals[0]?.underlyingSymbol).toBeUndefined();
    expect(h.resolved).toHaveLength(0);
  });
});

describe("strategyVersion travels with the decision (§2.8, Q4)", () => {
  /**
   * A later edit to a strategy must never rewrite what past trades were made
   * by. The version is therefore stamped onto the decision at the moment it is
   * made, and copied forward from there — never joined back to the config,
   * which is the thing that changes.
   */
  it("stamps the enabled config's version onto the signal", async () => {
    const h = harness();
    await h.runner.enable({ ...config("ALWAYS_BUY"), strategyVersion: "v3" });
    await fireBar(h, 150);

    expect(h.handoffs[0]?.strategyVersion).toBe("v3");
    expect(h.signals[0]?.strategyVersion).toBe("v3");
  });

  /**
   * Derived, not left absent (PLAN.md rule 9: every strategy is versioned).
   *
   * This test used to assert "absent stays absent", on the ground that a
   * version nothing declared would be a claim nothing made. But no route ever
   * declares one, so that rule left EVERY decision unversioned. The derived
   * version is computed from the rule actually running — it claims only what
   * the config says — and is labelled `cfg-` so it is never mistaken for a
   * declared one.
   */
  it("derives one from the config when none is declared", async () => {
    const h = harness();
    const enabled = config("ALWAYS_BUY");
    await h.runner.enable(enabled);
    await fireBar(h, 150);

    expect(h.handoffs[0]?.strategyVersion).toBe(strategyVersionOf(enabled));
    expect(h.handoffs[0]?.strategyVersion).toMatch(/^cfg-/);
  });

  /** An edit that changes how it decides is a new version from then on. */
  it("stamps a new version once a params edit is re-enabled", async () => {
    const h = harness();
    const before = config("ALWAYS_BUY");
    await h.runner.enable(before);
    h.runner.disable(before.strategyId);
    await h.runner.enable({ ...before, params: { edited: true } });
    await fireBar(h, 150);

    expect(h.handoffs[0]?.strategyVersion).toMatch(/^cfg-/);
    expect(h.handoffs[0]?.strategyVersion).not.toBe(strategyVersionOf(before));
  });

  /**
   * The instance captures the version at enable time, so a config edited
   * mid-session cannot restate what the running strategy has been deciding as.
   */
  it("keeps the version the instance was enabled with", async () => {
    const h = harness();
    const enabled = { ...config("ALWAYS_BUY"), strategyVersion: "v1" };
    await h.runner.enable(enabled);
    // The operator's object is mutated after the fact — a plausible accident.
    enabled.strategyVersion = "v2";
    await fireBar(h, 150);

    expect(h.handoffs[0]?.strategyVersion).toBe("v1");
  });
});

describe("the decision's bar travels with it (§2.1, design §2 drifts 1 and 3)", () => {
  /**
   * The Trade records what its entry decision stood on. The runner is the
   * only component that holds the bar at decision time, so it stamps it, and
   * everything downstream copies it forward — the same road as the version.
   */
  it("stamps the bar's key and source onto the signal", async () => {
    const h = harness();
    await h.runner.enable(config("ALWAYS_BUY"));
    await fireBar(h, 150, {}, 1000);

    expect(h.handoffs[0]?.dataProvenance).toEqual({
      symbol: "NSE:X-EQ",
      interval: "5m",
      barTs: 1000,
      source: "LIVE_TICK",
    });
  });

  it("copies the bar's ingestion and volume flags exactly", async () => {
    const h = harness();
    await h.runner.enable(config("ALWAYS_BUY"));
    h.runner.onCandleClosed({
      ...candle(150),
      source: "BROKER_HISTORICAL",
      ingestionVersion: 2,
      volumeAvailable: true,
      volumeQuality: "SUSPECT",
    });
    await h.runner.onIndicatorsUpdated(indicators({}));

    expect(h.handoffs[0]?.dataProvenance).toMatchObject({
      source: "BROKER_HISTORICAL",
      ingestionVersion: 2,
    });
    expect(h.handoffs[0]?.marketContext).toEqual({
      volumeAvailable: true,
      volumeQuality: "SUSPECT",
    });
  });

  /**
   * A bar that says nothing about its volume yields an EMPTY context, not a
   * defaulted one. Writing "REAL" here would be a claim no component made;
   * absent keeps the candle's own meaning, and `{}` still says "captured".
   */
  it("records an empty context rather than inventing volume flags", async () => {
    const h = harness();
    await h.runner.enable(config("ALWAYS_BUY"));
    await fireBar(h, 150);

    expect(h.handoffs[0]?.marketContext).toEqual({});
  });

  /**
   * A derivative decision is made on the underlying's bar. Provenance names
   * THAT bar — the data the decision rested on — never the traded contract,
   * which has no bar at the decision timestamp to point at.
   */
  it("names the analysed bar, not the traded contract, for a derivative", async () => {
    const h = harness();
    h.setContract(
      {
        symbol: "NSE:NIFTY26SEP25000CE",
        kind: "OPTION",
        lotSize: 65,
        tickSize: 0.05,
        underlying: "NIFTY",
        expiry: 4_000_000_000_000,
        strike: 25_000,
        optionType: "CE",
      },
      150,
    );
    await h.runner.enable(config("OPTION_BUYER"));
    await fireBar(h, 25_012);

    expect(h.signals[0]?.symbol).toBe("NSE:NIFTY26SEP25000CE");
    expect(h.signals[0]?.dataProvenance?.symbol).toBe("NSE:X-EQ");
  });
});

describe("a strategy can close what it holds (§3.3, D1)", () => {
  const held = (side: "LONG" | "SHORT", qty = 10): Position => ({
    positionId: "pos_held",
    strategyId: "str_EXITER",
    symbol: "NSE:X-EQ",
    side,
    qty,
    avgEntryPrice: 100,
    status: "OPEN",
    realizedPnl: 0,
    unrealizedPnl: 0,
    openedAt: 0,
    mode: "paper",
  });

  /**
   * Before this, the only way out was an opposite-side signal the position
   * engine netted against — indistinguishable from a genuine reversal, which
   * Phase 2 Q1 makes TWO trades: one closed, and a phantom facing the other
   * way. A strategy saying "I am done" must not produce a new position.
   */
  it("emits a closing signal for a LONG, stamped STRATEGY_EXIT", async () => {
    const h = harness();
    h.setPosition(held("LONG"));
    await h.runner.enable(config("EXITER"));
    await fireBar(h, 150);

    expect(h.handoffs).toHaveLength(1);
    expect(h.handoffs[0]).toMatchObject({
      side: "SELL",
      exitReason: "STRATEGY_EXIT",
      positionId: "pos_held",
      qtyProposal: 10,
    });
  });

  it("mirrors for a SHORT", async () => {
    const h = harness();
    h.setPosition(held("SHORT", 7));
    await h.runner.enable(config("EXITER"));
    await fireBar(h, 150);

    expect(h.handoffs[0]).toMatchObject({
      side: "BUY",
      exitReason: "STRATEGY_EXIT",
      qtyProposal: 7,
    });
  });

  /** Q1: the WHOLE position, whatever quantity the verdict proposed. */
  it("closes the whole position, ignoring a proposed quantity", async () => {
    const h = harness();
    h.setPosition(held("LONG", 12));
    await h.runner.enable(config("EXIT_SELLER"));
    await fireBar(h, 150);

    expect(h.handoffs[0]).toMatchObject({ side: "SELL", qtyProposal: 12 });
  });

  /**
   * An exit verdict with nothing held is a strategy asking to close a position
   * that does not exist. It must not become a new entry on the closing side —
   * which is precisely what deriving the side without checking would do.
   */
  it("forwards nothing when there is no position to close", async () => {
    const h = harness();
    h.setPosition(null);
    await h.runner.enable(config("EXITER"));
    await fireBar(h, 150);

    expect(h.handoffs).toEqual([]);
  });

  /**
   * Audit A2: the same, when the verdict names a side. Falling back to that
   * side while flat turned "I am done" into a SHORT entry. It is recorded as
   * a HOLD instead — the strategy did decide, so the evaluation is kept.
   */
  it("does not let an exit that names a side open a position while flat", async () => {
    const h = harness();
    h.setPosition(null);
    await h.runner.enable(config("EXIT_SELLER"));
    await fireBar(h, 150);

    expect(h.handoffs).toEqual([]);
    expect(h.signals[0]).toMatchObject({ side: "HOLD" });
    expect(h.signals[0]?.exitReason).toBeUndefined();
  });

  /** An ordinary HOLD is still inaction, and still never forwarded. */
  it("leaves a plain HOLD alone", async () => {
    const h = harness();
    h.setPosition(held("LONG"));
    await h.runner.enable(config("HOLDER"));
    await fireBar(h, 150);

    expect(h.handoffs).toEqual([]);
  });
});

/**
 * Task 3.4: the Exit Engine asks the runner for a strategy's exit rules on
 * every closed bar, so the answer is in memory — captured when the instance
 * was enabled, and replaced when an edit re-provisions it.
 */
describe("exit rules come from the enabled config (§3.4)", () => {
  it("returns the rules the strategy was enabled with", async () => {
    const h = harness();
    await h.runner.enable({
      ...config("ALWAYS_BUY"),
      exitRules: { maxHoldMinutes: 30 },
    });

    expect(h.runner.exitRulesFor("str_ALWAYS_BUY")).toEqual({
      maxHoldMinutes: 30,
    });
  });

  it("returns null when none are configured, or the strategy is not running", async () => {
    const h = harness();
    await h.runner.enable(config("ALWAYS_BUY"));

    expect(h.runner.exitRulesFor("str_ALWAYS_BUY")).toBeNull();
    expect(h.runner.exitRulesFor("str_ghost")).toBeNull();
  });
});

describe("StrategyRunner trailing-stop channel (plan/15 §5)", () => {
  const openPosition: Position = {
    positionId: "pos_1",
    symbol: "NSE:X-EQ",
    strategyId: "str_TRAILER",
    side: "LONG",
    qty: 10,
    avgEntryPrice: 100,
    status: "OPEN",
    realizedPnl: 0,
    unrealizedPnl: 0,
    openedAt: 1,
    mode: "paper",
  };

  it("routes a HOLD-with-stopLoss to updateStop while a position is open", async () => {
    const h = harness();
    await h.runner.enable(config("TRAILER"));
    h.setPosition(openPosition);
    await fireBar(h, 110);
    expect(h.stopUpdates).toEqual([["str_TRAILER", "NSE:X-EQ", 105]]);
    expect(h.handoffs).toHaveLength(0); // still a HOLD — nothing goes to risk
  });

  it("ignores the stop when there is no open position", async () => {
    const h = harness();
    await h.runner.enable(config("TRAILER"));
    await fireBar(h, 110);
    expect(h.stopUpdates).toHaveLength(0);
  });
});
