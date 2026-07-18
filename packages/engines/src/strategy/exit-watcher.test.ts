import { describe, expect, it } from "vitest";
import type { SessionPhase, Signal } from "@neelkanth/core";
import { ExitWatcher } from "./exit-watcher.js";

function makeWatcher(overrides: { session?: () => SessionPhase } = {}) {
  const persisted: Signal[] = [];
  const handedOff: Signal[] = [];
  const published: string[] = [];
  const errors: unknown[] = [];
  let failNextHandoff = false;
  let id = 0;
  const watcher = new ExitWatcher({
    persistSignal: (signal) => {
      persisted.push(signal);
      return Promise.resolve();
    },
    publish: (name) => {
      published.push(name);
      return Promise.resolve();
    },
    handoff: (signal) => {
      if (failNextHandoff) {
        failNextHandoff = false;
        return Promise.reject(new Error("risk down"));
      }
      handedOff.push(signal);
      return Promise.resolve();
    },
    nextSignalId: () => `sig_x${String(++id)}`,
    session: overrides.session ?? (() => "open"),
    onError: (error) => errors.push(error),
  });
  return {
    watcher,
    persisted,
    handedOff,
    published,
    errors,
    failNext: () => {
      failNextHandoff = true;
    },
  };
}

const entrySignal = (overrides: Partial<Signal> = {}): Signal => ({
  signalId: "sig_entry",
  strategyId: "str_1",
  symbol: "NSE:X-EQ",
  side: "BUY",
  confidence: 0.8,
  qtyProposal: 10,
  stopLoss: 95,
  target: 110,
  reason: "entry",
  contextSnapshot: {
    price: 100,
    indicators: {},
    session: "open",
    sentiment: 0,
  },
  ts: 1,
  ...overrides,
});

const openPosition = (qty = 10, side: "LONG" | "SHORT" = "LONG") => ({
  symbol: "NSE:X-EQ",
  strategyId: "str_1",
  side,
  qty,
  avgEntryPrice: 100,
  status: "OPEN" as const,
  realizedPnl: 0,
  ts: 2,
});

describe("ExitWatcher (plan/15 §5)", () => {
  it("stays dormant until the position is confirmed OPEN", async () => {
    const { watcher, handedOff } = makeWatcher();
    watcher.armFromSignal(entrySignal());
    await watcher.onPrice("NSE:X-EQ", 90, 3); // below stop, but no position yet
    expect(handedOff).toHaveLength(0);
  });

  it("emits a SELL exit when a LONG's stop is breached, exactly once", async () => {
    const { watcher, persisted, handedOff, published } = makeWatcher();
    watcher.armFromSignal(entrySignal());
    watcher.onPositionUpdated(openPosition());

    await watcher.onPrice("NSE:X-EQ", 94.5, 3);
    expect(handedOff).toHaveLength(1);
    const exit = handedOff[0];
    expect(exit?.side).toBe("SELL");
    expect(exit?.qtyProposal).toBe(10);
    expect(exit?.confidence).toBe(1);
    expect(exit?.reason).toContain("stop-loss hit");
    expect(persisted).toHaveLength(1); // recorded like any signal
    expect(published).toEqual(["SIGNAL_CREATED"]);

    // The burst: further breaching prices must not double-fire.
    await watcher.onPrice("NSE:X-EQ", 94, 4);
    expect(handedOff).toHaveLength(1);
  });

  it("emits the exit on target hit", async () => {
    const { watcher, handedOff } = makeWatcher();
    watcher.armFromSignal(entrySignal());
    watcher.onPositionUpdated(openPosition());
    await watcher.onPrice("NSE:X-EQ", 111, 3);
    expect(handedOff[0]?.reason).toContain("target hit");
  });

  it("mirrors the comparison for SHORT positions", async () => {
    const { watcher, handedOff } = makeWatcher();
    // Short entry: stop ABOVE (105), target BELOW (90).
    watcher.armFromSignal(
      entrySignal({ side: "SELL", stopLoss: 105, target: 90 }),
    );
    watcher.onPositionUpdated(openPosition(10, "SHORT"));

    await watcher.onPrice("NSE:X-EQ", 104, 3); // inside both levels
    expect(handedOff).toHaveLength(0);
    await watcher.onPrice("NSE:X-EQ", 105.5, 4); // stop breached upward
    expect(handedOff[0]?.side).toBe("BUY");
    expect(handedOff[0]?.reason).toContain("stop-loss hit");
  });

  it("a trailing updateStop tightens the level that fires", async () => {
    const { watcher, handedOff } = makeWatcher();
    watcher.armFromSignal(entrySignal({ target: undefined }));
    watcher.onPositionUpdated(openPosition());

    watcher.updateStop("str_1", "NSE:X-EQ", 99); // ratcheted up from 95
    await watcher.onPrice("NSE:X-EQ", 98.5, 3); // above old stop, below new
    expect(handedOff).toHaveLength(1);
    expect(handedOff[0]?.reason).toContain("99");
  });

  it("disarms when the position closes", async () => {
    const { watcher, handedOff } = makeWatcher();
    watcher.armFromSignal(entrySignal());
    watcher.onPositionUpdated(openPosition());
    watcher.onPositionUpdated({ ...openPosition(0), status: "CLOSED", qty: 0 });
    await watcher.onPrice("NSE:X-EQ", 90, 3);
    expect(handedOff).toHaveLength(0);
  });

  it("holds fire while the session is not open (risk would block the exit)", async () => {
    let phase: SessionPhase = "closed";
    const { watcher, handedOff } = makeWatcher({ session: () => phase });
    watcher.armFromSignal(entrySignal());
    watcher.onPositionUpdated(openPosition());

    await watcher.onPrice("NSE:X-EQ", 90, 3);
    expect(handedOff).toHaveLength(0); // still armed, not lost

    phase = "open";
    await watcher.onPrice("NSE:X-EQ", 90, 4);
    expect(handedOff).toHaveLength(1);
  });

  it("restores the watch when the emit fails, so the next price retries", async () => {
    const { watcher, handedOff, errors, failNext } = makeWatcher();
    watcher.armFromSignal(entrySignal());
    watcher.onPositionUpdated(openPosition());

    failNext();
    await watcher.onPrice("NSE:X-EQ", 94, 3);
    expect(handedOff).toHaveLength(0);
    expect(errors).toHaveLength(1);

    await watcher.onPrice("NSE:X-EQ", 94, 4); // retry succeeds
    expect(handedOff).toHaveLength(1);
  });

  it("hydrate re-attaches an open position after restart", async () => {
    const { watcher, handedOff } = makeWatcher();
    watcher.hydrate([
      {
        positionId: "pos_1",
        symbol: "NSE:X-EQ",
        strategyId: "str_1",
        side: "LONG",
        qty: 10,
        avgEntryPrice: 100,
        status: "OPEN",
        realizedPnl: 0,
        unrealizedPnl: 0,
        openedAt: 1,
        mode: "paper",
      },
    ]);
    watcher.armFromSignal(entrySignal()); // levels re-armed from stored signal
    await watcher.onPrice("NSE:X-EQ", 94, 3);
    expect(handedOff).toHaveLength(1);
  });
});
