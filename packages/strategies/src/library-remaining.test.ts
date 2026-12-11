import { describe, expect, it } from "vitest";
import type {
  Candle,
  CandleInterval,
  MarketContext,
  Position,
  StrategyVerdict,
} from "@neelkanth/core";
import type { StrategyDefinition } from "./contract.js";
import { ohl } from "./ohl.js";
import { vwapPullback } from "./vwap-pullback.js";
import { gapUp } from "./gap-up.js";
import { superTrendStrategy } from "./supertrend-strategy.js";
import { volumeBreakout } from "./volume-breakout.js";
import { createStrategyRegistry } from "./index.js";

const SYM = "NSE:X-EQ";
const DAY = 86_400_000;

/** Full-OHLC context builder — these strategies read open/high/low, not just close. */
function context(opts: {
  open?: number;
  high?: number;
  low?: number;
  close: number;
  volume?: number;
  ts?: number;
  indicators?: Record<string, number>;
  minutesSinceOpen?: number;
  candles?: Candle[];
  position?: Position | null;
  interval?: CandleInterval;
}): MarketContext {
  const interval = opts.interval ?? "5m";
  const candle: Candle = {
    symbol: SYM,
    interval,
    open: opts.open ?? opts.close,
    high: opts.high ?? Math.max(opts.open ?? opts.close, opts.close),
    low: opts.low ?? Math.min(opts.open ?? opts.close, opts.close),
    close: opts.close,
    volume: opts.volume ?? 1,
    ts: opts.ts ?? DAY,
    source: "LIVE_TICK",
  };
  return {
    symbol: SYM,
    interval,
    candle,
    candles: opts.candles ?? [candle],
    indicators: opts.indicators ?? {},
    session: {
      phase: "open",
      minutesSinceOpen: opts.minutesSinceOpen ?? 30,
      sessionOpenTs: 0,
    },
    position: opts.position ?? null,
    sentiment: 0,
  };
}

function run<P, S>(
  def: StrategyDefinition<P, S>,
  rawParams: unknown,
  contexts: MarketContext[],
): StrategyVerdict[] {
  const params = def.paramsSchema.parse(rawParams);
  const state = def.init(params, SYM);
  return contexts.map((c) => def.analyze(c, state));
}

const longPosition: Position = {
  positionId: "pos_1",
  symbol: SYM,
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

const bar = (fields: Partial<Candle> & { close: number }): Candle => ({
  symbol: SYM,
  interval: "5m",
  open: fields.open ?? fields.close,
  high: fields.high ?? fields.close,
  low: fields.low ?? fields.close,
  close: fields.close,
  volume: fields.volume ?? 100,
  ts: fields.ts ?? DAY,
  source: "LIVE_TICK",
});

describe("OHL (plan/16 §1)", () => {
  it("BUYs at first-candle close when open equals the low", () => {
    const [verdict] = run(ohl, {}, [
      context({
        interval: "15m",
        minutesSinceOpen: 15,
        open: 100,
        low: 99.98, // within 5 bps of the open
        high: 101.5,
        close: 101.2,
      }),
    ]);
    expect(verdict?.side).toBe("BUY");
    expect(verdict?.stopLoss).toBeLessThan(100);
    expect(verdict?.target).toBeGreaterThan(101.2);
  });

  it("SELLs when open equals the high (sellers held the open)", () => {
    const [verdict] = run(ohl, {}, [
      context({
        interval: "15m",
        minutesSinceOpen: 15,
        open: 100,
        high: 100.03,
        low: 98.6,
        close: 98.9,
      }),
    ]);
    expect(verdict?.side).toBe("SELL");
    expect(verdict?.stopLoss).toBeGreaterThan(100);
  });

  it("trap: a doji first candle triggers nothing, and later bars never do", () => {
    const verdicts = run(ohl, {}, [
      context({
        interval: "15m",
        minutesSinceOpen: 15,
        open: 100,
        high: 100.6,
        low: 99.4,
        close: 100.05,
      }),
      context({
        interval: "15m",
        minutesSinceOpen: 30,
        open: 99.9,
        low: 99.9,
        close: 101,
      }), // O=L, but not the first candle
    ]);
    expect(verdicts.map((v) => v.side)).toEqual(["HOLD", "HOLD"]);
  });

  it("re-arms for a new session when minutesSinceOpen drops", () => {
    const trigger = () =>
      context({
        interval: "15m",
        minutesSinceOpen: 15,
        open: 100,
        low: 99.99,
        high: 101,
        close: 100.8,
      });
    const verdicts = run(ohl, {}, [
      trigger(),
      context({ interval: "15m", minutesSinceOpen: 30, close: 101 }),
      trigger(), // next day: mso dropped back to 15
    ]);
    expect(verdicts.map((v) => v.side)).toEqual(["BUY", "HOLD", "BUY"]);
  });
});

describe("VWAP pullback (plan/16 §4)", () => {
  const vwap = 100;

  it("BUYs a pullback to VWAP that closes back above (rejection)", () => {
    const previous = bar({ close: 101, ts: DAY - 300_000 });
    const [verdict] = run(vwapPullback, {}, [
      context({
        indicators: { vwap },
        candles: [
          previous,
          bar({ open: 100.8, high: 100.9, low: 100.05, close: 100.5 }),
        ],
        open: 100.8,
        high: 100.9,
        low: 100.05,
        close: 100.5,
      }),
    ]);
    expect(verdict?.side).toBe("BUY");
    expect(verdict?.stopLoss).toBeLessThanOrEqual(99.9);
    expect(verdict?.target).toBeGreaterThan(100.5);
  });

  it("exits a long on a decisive close below VWAP (bias lost)", () => {
    const [verdict] = run(vwapPullback, {}, [
      context({
        indicators: { vwap },
        candles: [bar({ close: 100.2, ts: DAY - 300_000 }), bar({ close: 99.5 })],
        close: 99.5,
        position: longPosition,
      }),
    ]);
    expect(verdict?.side).toBe("SELL");
    expect(verdict?.qtyProposal).toBe(10);
    expect(verdict?.reason).toContain("bias lost");
  });

  it("trap: VWAP-hugging chop (no established bias) stays flat", () => {
    const previous = bar({ close: 100.05, ts: DAY - 300_000 }); // inside the band
    const [verdict] = run(vwapPullback, {}, [
      context({
        indicators: { vwap },
        candles: [previous, bar({ low: 99.95, close: 100.08 })],
        low: 99.95,
        close: 100.08,
      }),
    ]);
    expect(verdict?.side).toBe("HOLD");
  });
});

describe("Gap Up (plan/16 §6)", () => {
  const yesterday = bar({ close: 100, ts: 0 }); // previous IST day
  const firstCandle = {
    ts: DAY,
    minutesSinceOpen: 5,
    open: 101,
    high: 101.5,
    low: 100.95,
    close: 101.3,
  };

  it("qualifies a held gap and BUYs the first-candle-high break on volume", () => {
    const first = context({
      ...firstCandle,
      candles: [yesterday, bar({ ...firstCandle })],
    });
    const breakout = context({
      ts: DAY + 300_000,
      minutesSinceOpen: 10,
      close: 101.8,
      volume: 200,
      indicators: { avgvol20: 100 },
    });
    const verdicts = run(gapUp, {}, [first, breakout]);
    expect(verdicts[0]?.side).toBe("HOLD");
    expect(verdicts[0]?.reason).toContain("qualified");
    expect(verdicts[1]?.side).toBe("BUY");
    expect(verdicts[1]?.stopLoss).toBe(100.95); // the first defended level
  });

  it("trap: a gap already trading below its open is filling — never entered", () => {
    const filling = context({
      ...firstCandle,
      low: 100.2, // broke well below the open
      candles: [yesterday, bar({ ...firstCandle, low: 100.2 })],
    });
    const wouldBreak = context({
      ts: DAY + 300_000,
      minutesSinceOpen: 10,
      close: 101.8,
      volume: 200,
      indicators: { avgvol20: 100 },
    });
    const verdicts = run(gapUp, {}, [filling, wouldBreak]);
    expect(verdicts[0]?.reason).toContain("already filling");
    expect(verdicts[1]?.side).toBe("HOLD");
  });

  it("trap: no volume confirmation blocks the continuation entry", () => {
    const first = context({
      ...firstCandle,
      candles: [yesterday, bar({ ...firstCandle })],
    });
    const lowVolume = context({
      ts: DAY + 300_000,
      minutesSinceOpen: 10,
      close: 101.8,
      volume: 100, // 1× average — no participation
      indicators: { avgvol20: 100 },
    });
    const verdicts = run(gapUp, {}, [first, lowVolume]);
    expect(verdicts[1]?.side).toBe("HOLD");
    expect(verdicts[1]?.reason).toContain("volume");
  });

  it("holds when no qualifying gap exists (0.3% < G)", () => {
    const small = context({
      ts: DAY,
      minutesSinceOpen: 5,
      open: 100.3,
      close: 100.4,
      candles: [yesterday, bar({ ts: DAY, open: 100.3, close: 100.4 })],
    });
    const [verdict] = run(gapUp, {}, [small]);
    expect(verdict?.reason).toContain("no qualifying gap");
  });
});

describe("SuperTrend strategy (plan/16 §7)", () => {
  const ind = (line: number, dir: 1 | -1, atr = 1) => ({
    st10x3: line,
    st10x3dir: dir,
    atr10: atr,
  });

  it("BUYs the down→up flip with the line as the stop", () => {
    const verdicts = run(superTrendStrategy, {}, [
      context({ close: 97, indicators: ind(99, -1) }), // seed
      context({ close: 100, indicators: ind(98, 1) }), // flip up
    ]);
    expect(verdicts[0]?.side).toBe("HOLD");
    expect(verdicts[1]?.side).toBe("BUY");
    expect(verdicts[1]?.stopLoss).toBe(98); // the line IS the stop
    expect(verdicts[1]?.target).toBeUndefined(); // ride until the flip
  });

  it("trails the stop on every bar while the trend holds a long", () => {
    const verdicts = run(superTrendStrategy, {}, [
      context({ close: 100, indicators: ind(98, 1) }), // seed (up)
      context({
        close: 102,
        indicators: ind(99.5, 1),
        position: longPosition,
      }),
    ]);
    expect(verdicts[1]?.side).toBe("HOLD");
    expect(verdicts[1]?.stopLoss).toBe(99.5); // ratcheted line rides the HOLD
  });

  it("exits the long when the trend flips down", () => {
    const verdicts = run(superTrendStrategy, {}, [
      context({ close: 100, indicators: ind(98, 1) }),
      context({
        close: 96,
        indicators: ind(97, -1),
        position: longPosition,
      }),
    ]);
    expect(verdicts[1]?.side).toBe("SELL");
    expect(verdicts[1]?.qtyProposal).toBe(10);
    expect(verdicts[1]?.reason).toContain("exit long");
  });

  it("trap: no flip means no entry, even deep in a trend", () => {
    const verdicts = run(superTrendStrategy, {}, [
      context({ close: 100, indicators: ind(98, 1) }),
      context({ close: 104, indicators: ind(99, 1) }), // still up, no flip
    ]);
    expect(verdicts[1]?.side).toBe("HOLD");
  });
});

describe("Volume Breakout (plan/16 §8)", () => {
  /** 20 consolidation bars (95–105) + the current bar appended by context(). */
  const consolidation = Array.from({ length: 20 }, (_, i) =>
    bar({ high: 105, low: 95, close: 100, ts: DAY + i * 300_000 }),
  );

  it("BUYs a close above resistance on 2× volume, targeting the measured move", () => {
    const [verdict] = run(volumeBreakout, {}, [
      context({
        close: 106,
        low: 104,
        volume: 250,
        indicators: { avgvol20: 100 },
        candles: [...consolidation, bar({ close: 106, low: 104 })],
      }),
    ]);
    expect(verdict?.side).toBe("BUY");
    expect(verdict?.stopLoss).toBe(105); // polarity flip: broken res = support
    expect(verdict?.target).toBe(115); // height 10 projected from res
  });

  it("trap: the identical breakout WITHOUT volume is refused (gate, not bonus)", () => {
    const [verdict] = run(volumeBreakout, {}, [
      context({
        close: 106,
        volume: 150, // 1.5× < the 2× gate
        indicators: { avgvol20: 100 },
        candles: [...consolidation, bar({ close: 106 })],
      }),
    ]);
    expect(verdict?.side).toBe("HOLD");
    expect(verdict?.reason).toContain("volume");
  });

  it("SELLs the breakdown below support with the mirrored measured move", () => {
    const [verdict] = run(volumeBreakout, {}, [
      context({
        close: 94,
        high: 96,
        volume: 300,
        indicators: { avgvol20: 100 },
        candles: [...consolidation, bar({ close: 94, high: 96 })],
      }),
    ]);
    expect(verdict?.side).toBe("SELL");
    expect(verdict?.stopLoss).toBe(95);
    expect(verdict?.target).toBe(85);
  });

  it("holds without enough bars for the levels", () => {
    const [verdict] = run(volumeBreakout, {}, [
      context({
        close: 106,
        volume: 300,
        indicators: { avgvol20: 100 },
        candles: [bar({ close: 100 }), bar({ close: 106 })],
      }),
    ]);
    expect(verdict?.reason).toContain("not enough bars");
  });
});

describe("registry (plan/15 §4)", () => {
  it("exposes the plain-equity strategy library alongside the index-option models", () => {
    const registry = createStrategyRegistry();
    for (const type of [
      "EMA_CROSSOVER",
      "RSI",
      "ORB",
      "OHL",
      "VWAP",
      "GAP_UP",
      "SUPERTREND",
      "VOLUME_BREAKOUT",
    ]) {
      expect(registry.has(type)).toBe(true);
    }
  });
});
