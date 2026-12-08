import { describe, expect, it } from "vitest";
import {
  buildEvent,
  EVENT_NAMES,
  EVENT_PAYLOAD_SCHEMAS,
  eventChannel,
  marketCandleChannel,
  marketTickChannel,
  parseEvent,
} from "./index.js";

describe("event catalog (plan/09 §6)", () => {
  // 15 since ORDER_REJECTED joined the catalog: a broker refusal used to be
  // learned and discarded in the same function call, leaving a REJECTED row
  // that explained nothing. 21 since task 16.3 made six logged-only states
  // events (feed silent/recovered, trading halted/resumed, token
  // missing/restored) so the operator can be told; 22 since TRADE_CARD
  // (2026-11-18), the approved entry as a card; 23 since PRE_MARKET_CHECK
  // (PLAN.md 20.11), the morning's check; 24 since EVENT_REMINDER (PLAN.md
  // 20.12), a timed event 15 minutes away. The count is asserted literally so
  // adding an event is always a deliberate edit here, never a silent one.
  it("contains exactly the 24 catalogued events, no duplicates", () => {
    expect(EVENT_NAMES).toHaveLength(24);
    expect(new Set(EVENT_NAMES).size).toBe(24);
  });

  it("an event reminder names the event, its time and how far off it is (20.12)", () => {
    const reminder = {
      date: "2026-12-04",
      time: "10:00",
      kind: "RBI_POLICY",
      title: "RBI MPC policy decision",
      timeBasis: "USUAL",
      minutesTo: 15,
      source: "https://www.rbi.org.in/x",
      mode: "paper",
    } as const;
    expect(EVENT_PAYLOAD_SCHEMAS.EVENT_REMINDER.parse(reminder)).toEqual(
      reminder,
    );
    for (const bad of [
      { ...reminder, time: "10am" },
      { ...reminder, kind: "ELECTION" },
      { ...reminder, minutesTo: -1 },
    ])
      expect(EVENT_PAYLOAD_SCHEMAS.EVENT_REMINDER.safeParse(bad).success).toBe(
        false,
      );
  });

  it("has a payload schema for every event name", () => {
    for (const name of EVENT_NAMES) {
      expect(EVENT_PAYLOAD_SCHEMAS[name]).toBeDefined();
    }
  });
});

describe("envelope (plan/09 §3)", () => {
  const fill = {
    orderId: "ord_1",
    strategyId: "str_1",
    symbol: "NSE:RELIANCE-EQ",
    side: "BUY",
    qty: 10,
    filledPrice: 3001.2,
    slippage: 1.2,
    charges: 23.5,
    filledAt: 1_730_000_000_000,
    mode: "paper",
    ts: 1_730_000_000_000,
  } as const;

  it("builds a validated event carrying the correlation id", () => {
    const event = buildEvent("ORDER_FILLED", fill, "sig_1");
    expect(event.name).toBe("ORDER_FILLED");
    expect(event.correlationId).toBe("sig_1");
    expect(event.payload.filledPrice).toBe(3001.2);
  });

  it("round-trips through the wire and back", () => {
    const wire = JSON.parse(
      JSON.stringify(buildEvent("ORDER_FILLED", fill, "sig_1")),
    ) as unknown;
    const parsed = parseEvent(wire);
    expect(parsed.name).toBe("ORDER_FILLED");
  });

  it("rejects an unknown event name at the boundary", () => {
    expect(() =>
      parseEvent({ name: "ORDER_TELEPORTED", ts: 1, payload: {} }),
    ).toThrow();
  });

  it("rejects a catalogued event whose payload is malformed", () => {
    expect(() =>
      parseEvent({
        name: "ORDER_FILLED",
        ts: 1_730_000_000_000,
        payload: { ...fill, qty: -10 },
      }),
    ).toThrow();
  });

  it("refuses to build an event with an out-of-clamp sentiment (the firewall shape, plan/20 §3)", () => {
    expect(() =>
      buildEvent("SIGNAL_CREATED", {
        signalId: "sig_1",
        strategyId: "str_1",
        symbol: "NSE:RELIANCE-EQ",
        side: "BUY",
        confidence: 0.7,
        contextSnapshot: {
          price: 3000,
          indicators: {},
          session: "open",
          sentiment: 2, // outside [-1, 1]
        },
        ts: 1_730_000_000_000,
      }),
    ).toThrow();
  });
});

describe("channel builders (plan/08 §3, plan/25 §3)", () => {
  it("produces namespace-prefixed channel names", () => {
    expect(eventChannel("ORDER_FILLED")).toBe("events:ORDER_FILLED");
    expect(marketTickChannel("NSE:INFY-EQ")).toBe("market:tick:NSE:INFY-EQ");
    expect(marketCandleChannel("NSE:INFY-EQ", "5m")).toBe(
      "market:candle:NSE:INFY-EQ:5m",
    );
  });
});

/**
 * Task 2.5, limit L4 (design §5.7): a fill names the signal behind it.
 *
 * Without it the Trade's `entrySignalId` / `exitSignalId` could never be
 * populated, and `Signal → Trade` was reachable only through the order — the
 * join Q4 refuses for `strategyVersion`, because orders can be pruned.
 */
describe("ORDER_FILLED names the signal behind it (§2.5)", () => {
  it("keeps signalId through the wire and back", () => {
    const wire = JSON.parse(
      JSON.stringify(
        buildEvent("ORDER_FILLED", {
          orderId: "ord_1",
          signalId: "sig_9",
          strategyId: "str_1",
          symbol: "NSE:RELIANCE-EQ",
          side: "BUY",
          qty: 10,
          filledPrice: 3001.2,
          slippage: 0,
          charges: 0,
          filledAt: 1_730_000_000_000,
          mode: "paper",
          ts: 1_730_000_000_000,
        }),
      ),
    ) as unknown;
    const parsed = parseEvent(wire);
    expect(parsed.payload).toMatchObject({ signalId: "sig_9" });
  });
});
