import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  MarketContextSchema,
  SignalSchema,
  type Candle,
  type MarketContext,
  type SetupOdds,
  type SetupOddsQuestion,
  type Signal,
  type StrategyConfig,
  type StrategyVerdict,
} from "@neelkanth/core";
import {
  StrategyRegistry,
  type StrategyDefinition,
} from "@neelkanth/strategies";
import { StrategyRunner } from "./strategy-runner.js";
import type { StrategyPorts } from "./ports.js";

/**
 * The runner's road to the Time Machine (PLAN.md 14.48, design D1): a
 * strategy names its plans, the runner asks their odds within a bound, and
 * `analyze` sees the answers — or the candle is recorded as undecided, never
 * decided on a guess.
 */

const SYMBOL = "NSE:NIFTY50-INDEX";
/** 2026-12-14 10:00 IST: the candle closes 10:05. */
const TS = Date.UTC(2026, 11, 14, 4, 30);
const FIVE_MIN = 300_000;

const buy: StrategyVerdict = {
  side: "BUY",
  confidence: 1,
  stopLoss: 90,
  target: 130,
  reason: "plain buy",
};

const odds = (targetFirst: number): SetupOdds => ({
  replays: 10_000,
  targetFirst,
  stopFirst: 10_000 - targetFirst,
  neither: 0,
  verdict: "NEAR_BREAK_EVEN",
  fingerprint: `fp_${String(targetFirst)}`,
});

function def(
  type: string,
  analyze: (c: MarketContext) => StrategyVerdict,
  extra: Partial<StrategyDefinition<Record<string, never>, Record<string, never>>> = {},
): StrategyDefinition<Record<string, never>, Record<string, never>> {
  return {
    type,
    paramsSchema: z.object({}),
    interval: () => "5m",
    requiredIndicators: () => [],
    warmupBars: () => 0,
    init: () => ({}),
    analyze,
    ...extra,
  };
}

function harness(
  opts: {
    readSetupOdds?: StrategyPorts["readSetupOdds"];
    setupOddsTimeoutMs?: number;
    oddsPlans?: (c: MarketContext) => ReturnType<
      NonNullable<StrategyDefinition<unknown, unknown>["oddsPlans"]>
    >;
  } = {},
) {
  const seen: { type: string; context: MarketContext }[] = [];
  const signals: Signal[] = [];
  const handoffs: Signal[] = [];
  const errors: { error: unknown; context: Record<string, unknown> }[] = [];
  const windows: number[] = [];

  const registry = new StrategyRegistry();
  const plansOf =
    opts.oddsPlans ??
    ((c: MarketContext) => [
      {
        key: "CE",
        side: "LONG" as const,
        entry: c.candle.close,
        stop: c.candle.close - 10,
        target: c.candle.close + 20,
      },
      {
        key: "PE",
        side: "SHORT" as const,
        entry: c.candle.close,
        stop: c.candle.close + 10,
        target: c.candle.close - 20,
      },
    ]);
  registry.register(
    def(
      "ODDS_BUYER",
      (c) => {
        seen.push({ type: "ODDS_BUYER", context: c });
        const ce = c.setupOdds?.CE;
        return ce !== undefined && ce.odds.targetFirst / ce.odds.replays >= 0.3
          ? { ...buy, reason: "the odds favour the call" }
          : { side: "HOLD", confidence: 0, reason: "the odds do not favour it" };
      },
      { requiresSetupOdds: () => true, oddsPlans: (c) => plansOf(c) },
    ),
  );
  registry.register(
    def("PLAIN", (c) => {
      seen.push({ type: "PLAIN", context: c });
      return buy;
    }),
  );
  registry.register(
    def(
      "WIDE",
      (c) => {
        seen.push({ type: "WIDE", context: c });
        return { side: "HOLD", confidence: 0, reason: "looking" };
      },
      { contextBars: () => 150 },
    ),
  );
  registry.register(
    def("PLANS_THROW", () => buy, {
      requiresSetupOdds: () => true,
      oddsPlans: () => {
        throw new Error("plans blew up");
      },
    }),
  );

  const ports: StrategyPorts = {
    readSession: () =>
      Promise.resolve({
        phase: "open",
        minutesSinceOpen: 45,
        sessionOpenTs: TS - 45 * 60_000,
      }),
    readCandleWindow: (_symbol, _interval, count) => {
      windows.push(count);
      return Promise.resolve(
        Array.from({ length: count }, (_, i) => bar(100, TS - (count - 1 - i) * FIVE_MIN)),
      );
    },
    readPosition: () => Promise.resolve(null),
    readSentiment: () => Promise.resolve(0),
    resolveContract: () => null,
    readPrice: () => null,
    persistSignal(signal) {
      signals.push(signal);
      return Promise.resolve();
    },
    publish: () => Promise.resolve(),
    ...(opts.readSetupOdds === undefined
      ? {}
      : { readSetupOdds: opts.readSetupOdds }),
  };

  let id = 0;
  const runner = new StrategyRunner({
    registry,
    ports,
    provisionIndicators: () => Promise.resolve(),
    handoff: (signal) => {
      handoffs.push(signal);
      return Promise.resolve();
    },
    nextSignalId: () => `sig_${String((id += 1))}`,
    ...(opts.setupOddsTimeoutMs === undefined
      ? {}
      : { setupOddsTimeoutMs: opts.setupOddsTimeoutMs }),
    onError: (error, context) => errors.push({ error, context }),
  });
  return { runner, seen, signals, handoffs, errors, windows };
}

function bar(close: number, ts = TS): Candle {
  return {
    symbol: SYMBOL,
    interval: "5m",
    source: "LIVE_TICK",
    open: close,
    high: close,
    low: close,
    close,
    volume: 0,
    ts,
  };
}

function config(type: string): StrategyConfig {
  return {
    strategyId: `str_${type}`,
    ownerId: "u",
    type,
    name: type,
    params: {},
    symbols: [SYMBOL],
    enabled: true,
    status: "active",
    createdAt: 0,
    updatedAt: 0,
  };
}

function fire(h: ReturnType<typeof harness>, close: number, ts = TS) {
  h.runner.onCandleClosed(bar(close, ts));
  return h.runner.onIndicatorsUpdated({
    symbol: SYMBOL,
    interval: "5m",
    indicators: {},
    ts,
  });
}

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe("StrategyRunner setup odds (PLAN.md 14.48)", () => {
  it("asks each plan's odds at the candle's IST close and analyses with the answers", async () => {
    const asked: SetupOddsQuestion[] = [];
    const h = harness({
      readSetupOdds: (q) => {
        asked.push(q);
        return Promise.resolve(odds(q.key === "CE" ? 3_500 : 2_000));
      },
    });
    await h.runner.enable(config("ODDS_BUYER"));
    await fire(h, 24_000);

    expect(asked).toEqual([
      { key: "CE", side: "LONG", entry: 24_000, stop: 23_990, target: 24_020, symbol: SYMBOL, date: "2026-12-14", time: "10:05" },
      { key: "PE", side: "SHORT", entry: 24_000, stop: 24_010, target: 23_980, symbol: SYMBOL, date: "2026-12-14", time: "10:05" },
    ]);
    const context = h.seen[0]?.context;
    expect(MarketContextSchema.safeParse(context).success).toBe(true);
    expect(context?.setupOdds?.CE).toEqual({ question: asked[0], odds: odds(3_500) });
    expect(context?.setupOdds?.PE?.odds.targetFirst).toBe(2_000);

    // The decision, and the odds it stood on, kept on the signal.
    expect(h.signals).toHaveLength(1);
    const signal = h.signals[0];
    expect(SignalSchema.safeParse(signal).success).toBe(true);
    expect(signal?.side).toBe("BUY");
    expect(signal?.contextSnapshot.setupOdds?.CE?.odds.fingerprint).toBe("fp_3500");
    expect(h.handoffs).toHaveLength(1);
  });

  it("records the candle undecided, and never analyses it, with no odds source", async () => {
    const h = harness();
    await h.runner.enable(config("ODDS_BUYER"));
    await fire(h, 24_000);
    expect(h.seen).toHaveLength(0);
    expect(h.signals).toMatchObject([
      { side: "HOLD", reason: "undecided: no odds source: the research service is not configured" },
    ]);
    expect(h.signals[0]?.contextSnapshot.setupOdds).toBeUndefined();
    expect(h.handoffs).toHaveLength(0);
    expect(h.errors[0]?.context).toMatchObject({ where: "setupOdds" });
  });

  it("records the service's refusal in its words", async () => {
    const h = harness({
      readSetupOdds: (q) =>
        q.key === "PE"
          ? Promise.reject(new Error("odds: the research service answered 429"))
          : Promise.resolve(odds(4_000)),
    });
    await h.runner.enable(config("ODDS_BUYER"));
    await fire(h, 24_000);
    expect(h.seen).toHaveLength(0);
    expect(h.signals).toMatchObject([
      { side: "HOLD", reason: "undecided: odds: the research service answered 429" },
    ]);
    expect(h.handoffs).toHaveLength(0);
  });

  it("gives up at the bound rather than wait on a service that does not answer", async () => {
    const h = harness({
      readSetupOdds: () => new Promise<SetupOdds>(() => undefined),
      setupOddsTimeoutMs: 30,
    });
    await h.runner.enable(config("ODDS_BUYER"));
    await fire(h, 24_000);
    expect(h.seen).toHaveLength(0);
    expect(h.signals).toMatchObject([
      { side: "HOLD", reason: "undecided: the research service did not answer within 0.03 s" },
    ]);
    expect(h.handoffs).toHaveLength(0);
  });

  it("names the bound in seconds", async () => {
    const h = harness({
      readSetupOdds: () => new Promise<SetupOdds>(() => undefined),
      setupOddsTimeoutMs: 250,
    });
    await h.runner.enable(config("ODDS_BUYER"));
    await fire(h, 24_000);
    expect(h.signals[0]?.reason).toBe(
      "undecided: the research service did not answer within 0.25 s",
    );
  });

  it("refuses an answer with no odds in it", async () => {
    const h = harness({
      readSetupOdds: () =>
        Promise.resolve({ ...odds(4_000), replays: 0 }),
    });
    await h.runner.enable(config("ODDS_BUYER"));
    await fire(h, 24_000);
    expect(h.seen).toHaveLength(0);
    expect(h.signals).toMatchObject([
      { side: "HOLD", reason: "undecided: the research service's answer for CE held no odds" },
    ]);
  });

  it("does not hold up a strategy that asks nothing while the odds are asked", async () => {
    const pending = deferred<SetupOdds>();
    const h = harness({ readSetupOdds: () => pending.promise });
    // Enabled first, decided last.
    await h.runner.enable(config("ODDS_BUYER"));
    await h.runner.enable(config("PLAIN"));
    const run = fire(h, 24_000);
    await tick();
    expect(h.seen.map((s) => s.type)).toEqual(["PLAIN"]);
    expect(h.handoffs).toHaveLength(1);

    pending.resolve(odds(3_500));
    await run;
    expect(h.seen.map((s) => s.type)).toEqual(["PLAIN", "ODDS_BUYER"]);
    expect(h.handoffs).toHaveLength(2);
  });

  it("asks two strategies' odds together, and decides them in turn", async () => {
    const pending = deferred<SetupOdds>();
    const asked: string[] = [];
    const h = harness({
      readSetupOdds: (q) => {
        asked.push(q.key);
        return pending.promise;
      },
    });
    await h.runner.enable(config("ODDS_BUYER"));
    await h.runner.enable({
      ...config("ODDS_BUYER"),
      strategyId: "str_ODDS_BUYER_2",
    });
    const run = fire(h, 24_000);
    await tick();
    // Every plan of both asked before any answer came back.
    expect(asked).toEqual(["CE", "PE", "CE", "PE"]);
    pending.resolve(odds(3_500));
    await run;
    expect(h.handoffs.map((s) => s.strategyId)).toEqual([
      "str_ODDS_BUYER",
      "str_ODDS_BUYER_2",
    ]);
  });

  it("records a candle that closes while the last one is still being asked", async () => {
    const pending = deferred<SetupOdds>();
    const h = harness({ readSetupOdds: () => pending.promise });
    await h.runner.enable(config("ODDS_BUYER"));
    const first = fire(h, 24_000);
    await tick();
    await fire(h, 24_050, TS + FIVE_MIN);
    expect(h.signals).toMatchObject([
      { side: "HOLD", reason: "undecided: the previous candle's odds are still being asked" },
    ]);

    pending.resolve(odds(3_500));
    await first;
    expect(h.signals.map((s) => s.side)).toEqual(["HOLD", "BUY"]);
  });

  it("analyses with no odds and asks nothing when no plan can be set", async () => {
    let asked = 0;
    const h = harness({
      readSetupOdds: () => {
        asked += 1;
        return Promise.resolve(odds(3_500));
      },
      oddsPlans: () => [],
    });
    await h.runner.enable(config("ODDS_BUYER"));
    await fire(h, 24_000);
    expect(asked).toBe(0);
    expect(h.seen[0]?.context.setupOdds).toEqual({});
    expect(h.signals).toMatchObject([{ side: "HOLD", reason: "the odds do not favour it" }]);
  });

  it("counts a throw from the plans as a strategy error", async () => {
    const h = harness({ readSetupOdds: () => Promise.resolve(odds(3_500)) });
    await h.runner.enable(config("PLANS_THROW"));
    await fire(h, 24_000);
    expect(h.signals).toHaveLength(0);
    expect(h.errors[0]?.context).toMatchObject({ where: "oddsPlans", strategyId: "str_PLANS_THROW" });
  });

  it("refuses two plans with one key", async () => {
    const h = harness({
      readSetupOdds: () => Promise.resolve(odds(3_500)),
      oddsPlans: () => [
        { key: "CE", side: "LONG", entry: 100, stop: 90, target: 120 },
        { key: "CE", side: "LONG", entry: 100, stop: 95, target: 110 },
      ],
    });
    await h.runner.enable(config("ODDS_BUYER"));
    await fire(h, 24_000);
    expect(h.seen).toHaveLength(0);
    expect(h.errors[0]?.context).toMatchObject({ where: "oddsPlans" });
  });
});

describe("StrategyRunner context bars (PLAN.md 14.48)", () => {
  it("reads the window it always read when no strategy asks for more", async () => {
    const h = harness();
    await h.runner.enable(config("PLAIN"));
    await fire(h, 24_000);
    expect(h.windows).toEqual([50]);
    expect(h.seen[0]?.context.candles).toHaveLength(50);
  });

  it("gives the strategy that asks for more its bars, and every other the same as before", async () => {
    const h = harness();
    await h.runner.enable(config("PLAIN"));
    await h.runner.enable(config("WIDE"));
    await fire(h, 24_000);
    expect(h.windows).toEqual([150]);
    const plain = h.seen.find((s) => s.type === "PLAIN")?.context.candles;
    const wide = h.seen.find((s) => s.type === "WIDE")?.context.candles;
    expect(wide).toHaveLength(150);
    expect(plain).toHaveLength(50);
    // The newest 50: the same bars a 50-bar read returns.
    expect(plain?.[0]?.ts).toBe(TS - 49 * FIVE_MIN);
    expect(plain?.at(-1)?.ts).toBe(TS);
  });
});
