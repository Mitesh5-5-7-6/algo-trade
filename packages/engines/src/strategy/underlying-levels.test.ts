import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  SignalSchema,
  type Candle,
  type Instrument,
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
 * A plan set on the index, carried onto the option bought (PLAN.md 14.48.5,
 * design D5): where the runner resolves and prices the contract — the first
 * point the premium is known — the verdict's `underlyingLevels` become the
 * signal's premium stop and target, by the option's Greeks at the candle's
 * close. The case is the PC run's own: 2026-12-07, the 12:55 candle's PE,
 * index 25,763.8, premium 61.5 → stop 53.2, T2 80.65.
 */

const INDEX = "NSE:NIFTY50-INDEX";
/** 2026-12-07 12:55 IST: the candle closes 13:00. */
const TS = Date.UTC(2026, 11, 7, 7, 25);
const SPOT = 25_763.8;
const PE: Instrument = {
  symbol: "NSE:NIFTY26D0825700PE",
  kind: "OPTION",
  lotSize: 65,
  tickSize: 0.05,
  underlying: "NIFTY",
  expiry: 1_796_724_000_000,
  strike: 25_700,
  optionType: "PE",
};
const PLAN = {
  stop: 25_786.69,
  target: 25_718.02,
  marks: [25_740.91, 25_695.13],
};
const bearish: StrategyVerdict = {
  side: "SELL",
  confidence: 0.4,
  underlyingLevels: PLAN,
  reason: "the book's rule buys",
};

function def(
  type: string,
  verdict: StrategyVerdict,
  derivative: boolean,
): StrategyDefinition<Record<string, never>, Record<string, never>> {
  return {
    type,
    paramsSchema: z.object({}),
    interval: () => "5m",
    requiredIndicators: () => [],
    warmupBars: () => 0,
    init: () => ({}),
    analyze: () => verdict,
    ...(derivative
      ? {
          derivative: () => ({
            underlying: "NIFTY",
            kind: "OPTION" as const,
            strikeOffset: 1,
          }),
        }
      : {}),
  };
}

function harness(opts: {
  verdict?: StrategyVerdict;
  derivative?: boolean;
  contract?: Instrument | null;
  premium?: number | null;
}) {
  const signals: Signal[] = [];
  const handoffs: Signal[] = [];
  const errors: { error: unknown; context: Record<string, unknown> }[] = [];
  const registry = new StrategyRegistry();
  registry.register(
    def("INDEX_PLAN", opts.verdict ?? bearish, opts.derivative ?? true),
  );
  const ports: StrategyPorts = {
    readSession: () =>
      Promise.resolve({
        phase: "open",
        minutesSinceOpen: 220,
        sessionOpenTs: TS - 220 * 60_000,
      }),
    readCandleWindow: (_symbol, _interval, count) =>
      Promise.resolve(
        Array.from({ length: count }, (_, i) =>
          bar(TS - (count - 1 - i) * 300_000),
        ),
      ),
    readPosition: () => Promise.resolve(null),
    readSentiment: () => Promise.resolve(0),
    resolveContract: () => (opts.contract === undefined ? PE : opts.contract),
    readPrice: () => (opts.premium === undefined ? 61.5 : opts.premium),
    persistSignal(signal) {
      signals.push(signal);
      return Promise.resolve();
    },
    publish: () => Promise.resolve(),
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
    onError: (error, context) => errors.push({ error, context }),
  });
  return { runner, signals, handoffs, errors };
}

function bar(ts: number): Candle {
  return {
    symbol: INDEX,
    interval: "5m",
    source: "LIVE_TICK",
    open: SPOT,
    high: SPOT,
    low: SPOT,
    close: SPOT,
    volume: 0,
    ts,
  };
}

const config: StrategyConfig = {
  strategyId: "str_book_pe",
  ownerId: "u",
  type: "INDEX_PLAN",
  name: "INDEX_PLAN",
  params: {},
  symbols: [INDEX],
  enabled: true,
  status: "active",
  createdAt: 0,
  updatedAt: 0,
};

async function decide(h: ReturnType<typeof harness>): Promise<void> {
  await h.runner.enable(config);
  h.runner.onCandleClosed(bar(TS));
  await h.runner.onIndicatorsUpdated({
    symbol: INDEX,
    interval: "5m",
    indicators: {},
    ts: TS,
  });
}

describe("underlying levels carried onto the premium (PLAN.md 14.48.5)", () => {
  it("buys the put with the plan's stop and T2 as premiums, the Greeks kept", async () => {
    const h = harness({});
    await decide(h);
    expect(h.errors).toEqual([]);
    expect(h.handoffs).toHaveLength(1);
    const signal = h.handoffs[0];
    expect(SignalSchema.parse(signal)).toEqual(signal);
    expect(signal).toMatchObject({
      symbol: PE.symbol,
      underlyingSymbol: INDEX,
      side: "BUY",
      stopLoss: 53.2,
      target: 80.65,
      contextSnapshot: { price: 61.5 },
    });
    expect(signal?.premiumLevels).toMatchObject({
      spot: SPOT,
      entry: 61.5,
      stop: 53.2,
      target: 80.65,
    });
    expect(signal?.premiumLevels?.delta).toBeCloseTo(-0.381, 3);
    const [t1 = 0, t3 = 0] = signal?.premiumLevels?.marks ?? [];
    expect(t1).toBeGreaterThan(61.5);
    expect(t1).toBeLessThan(80.65);
    expect(t3).toBeGreaterThan(80.65);
  });

  it("records a HOLD, and hands nothing to risk, when the levels do not carry", async () => {
    // A stop 500 points off: past the curve's turn, a premium above the entry.
    const h = harness({
      verdict: {
        ...bearish,
        underlyingLevels: {
          stop: 26_263.8,
          target: 24_763.8,
          marks: [25_263.8, 24_263.8],
        },
      },
    });
    await decide(h);
    expect(h.handoffs).toEqual([]);
    expect(h.signals).toHaveLength(1);
    expect(h.signals[0]).toMatchObject({ side: "HOLD", symbol: INDEX });
    expect(h.signals[0]?.reason).toBe(
      `the plan's levels do not carry onto ${PE.symbol} at 61.5: the book's rule buys`,
    );
    expect(h.signals[0]?.premiumLevels).toBeUndefined();
    // The market's answer, as the PC run skips it — not a fault.
    expect(h.errors).toEqual([]);
  });

  it("refuses a contract that is not an option: no Greeks carry the plan", async () => {
    const future: Instrument = {
      symbol: "NSE:NIFTY26DECFUT",
      kind: "FUTURE",
      lotSize: 65,
      tickSize: 0.1,
      underlying: "NIFTY",
      expiry: PE.expiry,
    };
    const h = harness({ contract: future, premium: 25_800 });
    await decide(h);
    expect(h.handoffs).toEqual([]);
    expect(h.signals[0]?.reason).toMatch(/^the plan's levels do not carry onto NSE:NIFTY26DECFUT/);
  });

  it("still reports a contract it cannot have as a fault", async () => {
    const h = harness({ premium: null });
    await decide(h);
    expect(h.handoffs).toEqual([]);
    expect(h.signals[0]?.reason).toBe(
      "contract unresolved or unpriced: the book's rule buys",
    );
    expect(h.errors).toHaveLength(1);
  });

  it("takes them as they are for a strategy that trades what it analysed", async () => {
    const h = harness({
      derivative: false,
      verdict: {
        side: "BUY",
        confidence: 1,
        underlyingLevels: { stop: 25_700, target: 25_900 },
        reason: "a plain buy",
      },
    });
    await decide(h);
    expect(h.handoffs[0]).toMatchObject({
      symbol: INDEX,
      stopLoss: 25_700,
      target: 25_900,
    });
    expect(h.handoffs[0]?.premiumLevels).toBeUndefined();
  });

  it("leaves a verdict without them as before: its own stop, as a fraction of the premium", async () => {
    const h = harness({
      verdict: {
        side: "SELL",
        confidence: 1,
        stopLossPct: 0.2,
        reason: "a percentage stop",
      },
    });
    await decide(h);
    expect(h.handoffs[0]?.stopLoss).toBeCloseTo(49.2, 6);
    expect(h.handoffs[0]?.premiumLevels).toBeUndefined();
  });
});
