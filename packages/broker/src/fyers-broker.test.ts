import { describe, expect, it, vi, beforeEach } from "vitest";
import type { BrokerOrderRequest } from "@neelkanth/core";
import { FyersBroker, type FyersBrokerDeps } from "./fyers-broker.js";

/**
 * Unit tests for FyersBroker (plan/19).
 * Since the real FYERS API is external, we mock `fetch` globally and test
 * the request shaping, response normalization, and error handling.
 */

const APP_ID = "T123456";
const ACCESS_TOKEN = "test_token";

interface FyersOrderPayload {
  symbol?: string;
  qty?: number;
  type?: number;
  side?: number;
  limitPrice?: number;
  stopPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  legType?: number;
  orderTag?: string;
  productType?: string;
}

function deps(overrides: Partial<FyersBrokerDeps> = {}): FyersBrokerDeps {
  return {
    appId: APP_ID,
    getToken: () => Promise.resolve(ACCESS_TOKEN),
    ...overrides,
  };
}

const order = (
  overrides: Partial<BrokerOrderRequest> = {},
): BrokerOrderRequest => ({
  clientOrderId: "ord_1",
  symbol: "NSE:RELIANCE-EQ",
  side: "BUY",
  qty: 10,
  type: "MARKET",
  ...overrides,
});

describe("FyersBroker.execute (plan/19 §5)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects when no access token is available", async () => {
    const broker = new FyersBroker(
      deps({ getToken: () => Promise.resolve(null) }),
    );
    const outcome = await broker.execute(order());
    expect(outcome.status).toBe("REJECTED");
    if (outcome.status === "REJECTED") {
      expect(outcome.reason).toMatch(/access token/i);
    }
  });

  it("sends correct payload and returns PENDING on success", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ s: "ok", id: "fyers_123" }),
    });
    vi.stubGlobal("fetch", mockFetch);

    const broker = new FyersBroker(deps());
    const outcome = await broker.execute(order());

    expect(outcome.status).toBe("PENDING");
    if (outcome.status === "PENDING") {
      expect(outcome.brokerOrderId).toBe("fyers_123");
      expect(outcome.clientOrderId).toBe("ord_1");
    }

    // Verify the fetch was called with the right URL and auth header
    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, options] = mockFetch.mock.calls[0] as [string, RequestInit];
    // api-t1 is the live v3 host; api.fyers.in answers every v3 path with a
    // generic 500 (verified 2026-08-20).
    expect(url).toBe("https://api-t1.fyers.in/api/v3/orders/sync");
    expect(options.method).toBe("POST");
    const headers = options.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe(`${APP_ID}:${ACCESS_TOKEN}`);

    // Verify the order payload shape
    const body = JSON.parse(options.body as string) as FyersOrderPayload;
    expect(body.symbol).toBe("NSE:RELIANCE-EQ");
    expect(body.qty).toBe(10);
    expect(body.type).toBe(2); // MARKET = 2
    expect(body.side).toBe(1); // BUY = 1
    expect(body.orderTag).toBe("ord_1");
  });

  it("maps a LIMIT SELL order correctly", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ s: "ok", id: "fyers_456" }),
    });
    vi.stubGlobal("fetch", mockFetch);

    const broker = new FyersBroker(deps());
    await broker.execute(order({ type: "LIMIT", price: 2500, side: "SELL" }));

    const body = JSON.parse(
      (mockFetch.mock.calls[0] as [string, RequestInit])[1].body as string,
    ) as FyersOrderPayload;
    expect(body.type).toBe(1); // LIMIT = 1
    expect(body.side).toBe(-1); // SELL = -1
    expect(body.limitPrice).toBe(2500);
  });

  it("sends a MARKET entry's stop/target as point offsets on INTRADAY", async () => {
    // The regression this locks down: SL+TP used to select productType "BO",
    // which demanded a LIMIT price to subtract from. The Order Manager only
    // ever builds MARKET orders, so every strategy entry — all three attach a
    // stop and a target — was refused here, locally, before a request was
    // made. FYERS v3 takes the legs as offsets on an ordinary INTRADAY order.
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ s: "ok", id: "fyers_legs" }),
    });
    vi.stubGlobal("fetch", mockFetch);

    const broker = new FyersBroker(deps());
    const outcome = await broker.execute(
      order({
        type: "MARKET",
        referencePrice: 100,
        stopLoss: 95,
        takeProfit: 110,
        side: "BUY",
      }),
    );

    expect(outcome.status).toBe("PENDING");
    const body = JSON.parse(
      (mockFetch.mock.calls[0] as [string, RequestInit])[1].body as string,
    ) as FyersOrderPayload;
    expect(body.productType).toBe("INTRADAY");
    expect(body.type).toBe(2); // still a MARKET entry
    expect(body.stopLoss).toBe(5); // 100 - 95, in points
    expect(body.takeProfit).toBe(10); // 110 - 100, in points
    expect(body.legType).toBe(1); // 1 = points
  });

  it("measures the offsets from the limit price when the order has one", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ s: "ok", id: "fyers_lim" }),
    });
    vi.stubGlobal("fetch", mockFetch);

    const broker = new FyersBroker(deps());
    await broker.execute(
      order({ type: "LIMIT", price: 100, stopLoss: 95, side: "BUY" }),
    );

    const body = JSON.parse(
      (mockFetch.mock.calls[0] as [string, RequestInit])[1].body as string,
    ) as FyersOrderPayload;
    expect(body.productType).toBe("INTRADAY");
    expect(body.stopLoss).toBe(5);
    expect(body.takeProfit).toBeUndefined(); // none was asked for
  });

  it("inverts the offsets for a SELL entry", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ s: "ok", id: "fyers_short" }),
    });
    vi.stubGlobal("fetch", mockFetch);

    const broker = new FyersBroker(deps());
    // Short at 100: the stop sits ABOVE at 104, the target BELOW at 92.
    await broker.execute(
      order({
        type: "MARKET",
        referencePrice: 100,
        stopLoss: 104,
        takeProfit: 92,
        side: "SELL",
      }),
    );

    const body = JSON.parse(
      (mockFetch.mock.calls[0] as [string, RequestInit])[1].body as string,
    ) as FyersOrderPayload;
    expect(body.stopLoss).toBe(4);
    expect(body.takeProfit).toBe(8);
  });

  it("sends no leg fields when the order asked for none", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ s: "ok", id: "fyers_bare" }),
    });
    vi.stubGlobal("fetch", mockFetch);

    const broker = new FyersBroker(deps());
    await broker.execute(order({ referencePrice: 100 }));

    const body = JSON.parse(
      (mockFetch.mock.calls[0] as [string, RequestInit])[1].body as string,
    ) as FyersOrderPayload;
    expect(body.stopLoss).toBeUndefined();
    expect(body.takeProfit).toBeUndefined();
    expect(body.legType).toBeUndefined();
  });

  it("refuses, rather than placing an unprotected entry, with no reference price", async () => {
    // Fails closed: dropping the leg would leave a live naked position that
    // the strategy and the risk engine both believe is protected.
    const mockFetch = vi.fn();
    vi.stubGlobal("fetch", mockFetch);

    const broker = new FyersBroker(deps());
    const outcome = await broker.execute(
      order({ stopLoss: 95, takeProfit: 110 }), // no referencePrice
    );

    expect(outcome.status).toBe("REJECTED");
    if (outcome.status === "REJECTED") {
      expect(outcome.reason).toMatch(/referencePrice/);
    }
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("refuses a stop on the wrong side of the entry", async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal("fetch", mockFetch);

    const broker = new FyersBroker(deps());
    // A BUY whose "stop" sits above the entry is not a stop at all.
    const outcome = await broker.execute(
      order({ referencePrice: 100, stopLoss: 105 }),
    );

    expect(outcome.status).toBe("REJECTED");
    if (outcome.status === "REJECTED") {
      expect(outcome.reason).toMatch(/protective side/);
    }
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("returns REJECTED when FYERS API responds with an error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        json: () =>
          Promise.resolve({
            s: "error",
            message: "Insufficient margin",
            code: 1001,
          }),
      }),
    );

    const broker = new FyersBroker(deps());
    const outcome = await broker.execute(order());
    expect(outcome.status).toBe("REJECTED");
    if (outcome.status === "REJECTED") {
      expect(outcome.reason).toBe("Insufficient margin");
      expect(outcome.code).toBe("1001");
    }
  });

  /**
   * Task 14.12. Only FYERS's own answer can say REJECTED. A request that may
   * have reached FYERS and got no readable answer is an UNKNOWN outcome, and
   * execute throws so the Order Manager keeps the order PLACED for reconcile
   * — it used to come back REJECTED, and a fill for that live order was then
   * dropped as arriving after a terminal state.
   */
  it("throws, never REJECTED, when the network fails mid-request", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("ECONNREFUSED")),
    );

    const broker = new FyersBroker(deps());
    await expect(broker.execute(order())).rejects.toThrow(
      /outcome unknown.*ECONNREFUSED/,
    );
  });

  it("abandons a request that outlives its timeout, as an unknown outcome", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => {
              reject(new Error("The operation was aborted due to timeout"));
            });
          }),
      ),
    );

    const broker = new FyersBroker(deps({ requestTimeoutMs: 20 }));
    await expect(broker.execute(order())).rejects.toThrow(/outcome unknown/);
  });

  it("throws on a server error — FYERS may have taken the order", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 502,
        json: () => Promise.resolve({ s: "error", message: "bad gateway" }),
      }),
    );

    const broker = new FyersBroker(deps());
    await expect(broker.execute(order())).rejects.toThrow(
      /outcome unknown.*HTTP 502/,
    );
  });

  it("throws on a body that is not FYERS's JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.reject(new SyntaxError("Unexpected token <")),
      }),
    );

    const broker = new FyersBroker(deps());
    await expect(broker.execute(order())).rejects.toThrow(
      /outcome unknown.*unreadable body/,
    );
  });

  /** FYERS answered and refused: that IS known, and stays REJECTED. */
  it("returns REJECTED when FYERS answers with a refusal", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        json: () =>
          Promise.resolve({ s: "error", code: -50, message: "Invalid qty" }),
      }),
    );

    const broker = new FyersBroker(deps());
    const outcome = await broker.execute(order());
    expect(outcome).toMatchObject({
      status: "REJECTED",
      reason: "Invalid qty",
    });
  });

  it("invokes rate limiter before making the request", async () => {
    const checkRateLimit = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ s: "ok", id: "x" }),
      }),
    );

    const broker = new FyersBroker(deps({ checkRateLimit }));
    await broker.execute(order());
    expect(checkRateLimit).toHaveBeenCalledOnce();
  });
});

describe("FyersBroker.readOptionChain", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("normalizes the nearest FYERS expiry into paired strike rows", async () => {
    const now = Date.now();
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          s: "ok",
          data: {
            expiryData: [
              { expiryEpoch: Math.floor((now + 86_400_000) / 1000) },
            ],
            optionsChain: [
              { option_type: "XX", ltp: 24_500 },
              { option_type: "CE", strike_price: 24_500, oi: 100, oich: 10 },
              { option_type: "PE", strike_price: 24_500, oi: 120, oich: 20 },
            ],
          },
        }),
    });
    vi.stubGlobal("fetch", mockFetch);

    const broker = new FyersBroker(deps());
    const snapshot = await broker.readOptionChain("NIFTY");

    expect(snapshot).toMatchObject({
      underlying: "NIFTY",
      spot: 24_500,
      rows: [
        {
          strike: 24_500,
          callOI: 100,
          putOI: 120,
          callChangeOI: 10,
          putChangeOI: 20,
        },
      ],
    });
    const [url, options] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/data/options-chain-v3?");
    expect(url).toContain("symbol=NSE%3ANIFTY50-INDEX");
    expect((options.headers as Record<string, string>)["Authorization"]).toBe(
      `${APP_ID}:${ACCESS_TOKEN}`,
    );
  });

  /**
   * Rows verbatim from a live FYERS response of 2026-11-18. The underlying's
   * own row has an EMPTY option type and strike -1; read as anything else,
   * no spot was found and every chain was thrown away.
   */
  it("finds the spot in FYERS's real underlying row: empty option type, strike -1", async () => {
    const now = Date.now();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            s: "ok",
            code: 200,
            data: {
              expiryData: [
                {
                  date: "next",
                  expiry: String(Math.floor((now + 5 * 86_400_000) / 1000)),
                  expiry_flag: "M",
                },
              ],
              optionsChain: [
                {
                  ask: 0,
                  bid: 0,
                  description: "NIFTY50-INDEX",
                  ex_symbol: "NIFTY",
                  exchange: "NSE",
                  fp: 25234.3,
                  fpch: -181,
                  fpchp: -0.71,
                  fyToken: "101000000026000",
                  ltp: 25227.95,
                  ltpch: -159.45,
                  ltpchp: -0.63,
                  option_type: "",
                  strike_price: -1,
                  symbol: "NSE:NIFTY50-INDEX",
                },
                {
                  ask: 27.1,
                  bid: 26.35,
                  fyToken: "101126112364428",
                  ltp: 26.35,
                  ltpch: 4.55,
                  ltpchp: 20.87,
                  oi: 1240460,
                  oich: 301405,
                  oichp: 32.1,
                  option_type: "PE",
                  prev_oi: 939055,
                  strike_price: 24750,
                  symbol: "NSE:NIFTY26NOV24750PE",
                  volume: 30383600,
                },
                {
                  ask: 500.8,
                  bid: 495.4,
                  fyToken: "101126112364427",
                  ltp: 502.2,
                  ltpch: -184.15,
                  ltpchp: -26.83,
                  oi: 72670,
                  oich: -1040,
                  oichp: -1.41,
                  option_type: "CE",
                  prev_oi: 73710,
                  strike_price: 24750,
                  symbol: "NSE:NIFTY26NOV24750CE",
                  volume: 127985,
                },
              ],
            },
          }),
      }),
    );

    const snapshot = await new FyersBroker(deps()).readOptionChain("NIFTY");
    expect(snapshot).toMatchObject({
      underlying: "NIFTY",
      spot: 25227.95,
      rows: [
        {
          strike: 24750,
          callOI: 72670,
          putOI: 1240460,
          callChangeOI: -1040,
          putChangeOI: 301405,
          callLtp: 502.2,
          putLtp: 26.35,
          callVolume: 127985,
          putVolume: 30383600,
        },
      ],
    });
  });

  it("returns null when the response cannot produce a complete chain", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            s: "ok",
            data: {
              expiryData: [{ expiryEpoch: Date.now() + 86_400_000 }],
              optionsChain: [],
            },
          }),
      }),
    );

    const broker = new FyersBroker(deps());
    await expect(broker.readOptionChain("NIFTY")).resolves.toBeNull();
  });
});

describe("FyersBroker.status (plan/12 §8 reconciliation)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Task 14.12. `found: false` licenses a resubmit, so it may only mean "the
   * book was read and the order is not in it". Not being able to read the
   * book used to return it too — an outage indistinguishable from proof.
   */
  it("throws, never found:false, when there is no token to ask with", async () => {
    const broker = new FyersBroker(
      deps({ getToken: () => Promise.resolve(null) }),
    );
    await expect(broker.status("ord_1")).rejects.toThrow(/no access token/);
  });

  it("throws, never found:false, when the order book cannot be read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        json: () => Promise.resolve({ s: "error", message: "unavailable" }),
      }),
    );

    const broker = new FyersBroker(deps());
    await expect(broker.status("ord_1")).rejects.toThrow(/HTTP 503/);
  });

  /**
   * Task 14.11. The table FYERS documents (API v3 appendix, "Order Status"):
   * 1 Cancelled, 2 Traded / Filled, 3 For future use, 4 Transit, 5 Rejected,
   * 6 Pending. It once read 4 and 6 as REJECTED and 5 as PENDING — so a
   * working order was recorded as refused and its fill dropped, and a real
   * rejection stayed open forever.
   */
  it.each([
    [1, "CANCELLED"],
    [2, "FILLED"],
    [3, "PENDING"], // for future use — never terminal on an unnamed code
    [4, "PENDING"], // transit: on its way to the exchange
    [5, "REJECTED"],
    [6, "PENDING"], // working at the exchange
    [7, "PENDING"], // undocumented — left for reconcile, not guessed final
  ] as const)("maps FYERS status %i to %s", async (code, expected) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            s: "ok",
            orderBook: [{ orderTag: "ord_1", id: "f1", status: code }],
          }),
      }),
    );

    const broker = new FyersBroker(deps());
    expect(await broker.status("ord_1")).toMatchObject({
      found: true,
      status: expected,
    });
  });

  it("returns found:false when orderTag is not in the book", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ s: "ok", orderBook: [] }),
      }),
    );

    const broker = new FyersBroker(deps());
    expect(await broker.status("ghost")).toEqual({
      clientOrderId: "ghost",
      found: false,
    });
  });
});

describe("FyersBroker connection state", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("stays disconnected when no token for connect()", async () => {
    const states: string[] = [];
    const broker = new FyersBroker(
      deps({ getToken: () => Promise.resolve(null) }),
    );
    broker.onConnectionChange((s) => states.push(s));
    await broker.connect();
    // Should have gone connecting → disconnected
    expect(states).toEqual(["connecting", "disconnected"]);
  });

  it("registers onData and onOrderUpdate handlers without throwing", () => {
    const broker = new FyersBroker(deps());
    expect(() => {
      broker.onData(function () {});
    }).not.toThrow();
    expect(() => {
      broker.onOrderUpdate(function () {});
    }).not.toThrow();
  });

  it("disconnect is idempotent", async () => {
    const broker = new FyersBroker(deps());
    await broker.disconnect();
    await broker.disconnect(); // should not throw
  });

  it("subscribe stores symbols even when not connected", async () => {
    const broker = new FyersBroker(deps());
    // Should not throw even though ws is null
    await broker.subscribe(["NSE:RELIANCE-EQ", "NSE:TCS-EQ"]);
  });
});

describe("FyersBroker built for market data only (Phase 14 D2)", () => {
  it("refuses to place or cancel an order, and asks FYERS nothing", async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal("fetch", mockFetch);
    const broker = new FyersBroker(deps({ orders: "disabled" }));
    await expect(broker.execute(order())).rejects.toThrow(
      /order ord_1 refused — this broker was built for market data only/,
    );
    await expect(broker.cancel("ord_1")).rejects.toThrow(
      /cancel of ord_1 refused/,
    );
    expect(mockFetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("places orders as before when enabled — the default", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ s: "ok", id: "fyers_9" }),
    });
    vi.stubGlobal("fetch", mockFetch);
    const outcome = await new FyersBroker(deps()).execute(order());
    expect(outcome.status).toBe("PENDING");
    expect(mockFetch).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});

describe("FyersBroker.getQuotes (PLAN.md 20.11)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("asks for every symbol in one request and keeps the ones FYERS quoted", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          s: "ok",
          d: [
            {
              n: "NSE:INDIAVIX-INDEX",
              s: "ok",
              v: { lp: 13.42, prev_close_price: 13.1, ch: 0.32, chp: 2.44 },
            },
            {
              n: "NSE:NIFTY26DECFUT",
              s: "ok",
              v: { lp: 26_090, prev_close_price: 26_000, open_price: 26_085 },
            },
            { n: "NSE:NOSUCH-EQ", s: "error", v: { errmsg: "invalid symbol" } },
          ],
        }),
    });
    vi.stubGlobal("fetch", mockFetch);

    const quotes = await new FyersBroker(deps()).getQuotes([
      "NSE:INDIAVIX-INDEX",
      "NSE:NIFTY26DECFUT",
      "NSE:NOSUCH-EQ",
    ]);

    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, options] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "https://api-t1.fyers.in/data/quotes?symbols=NSE%3AINDIAVIX-INDEX,NSE%3ANIFTY26DECFUT,NSE%3ANOSUCH-EQ",
    );
    expect((options.headers as Record<string, string>)["Authorization"]).toBe(
      `${APP_ID}:${ACCESS_TOKEN}`,
    );
    expect([...quotes.keys()]).toEqual([
      "NSE:INDIAVIX-INDEX",
      "NSE:NIFTY26DECFUT",
    ]);
    expect(quotes.get("NSE:NIFTY26DECFUT")).toEqual({
      symbol: "NSE:NIFTY26DECFUT",
      last: 26_090,
      prevClose: 26_000,
      open: 26_085,
    });
  });

  it("refuses more than 50 symbols, and throws FYERS's message on a refusal", async () => {
    const broker = new FyersBroker(deps());
    await expect(
      broker.getQuotes(
        Array.from({ length: 51 }, (_, i) => `NSE:S${String(i)}-EQ`),
      ),
    ).rejects.toThrow(/at most 50/);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        json: () =>
          Promise.resolve({ s: "error", message: "request limit reached" }),
      }),
    );
    await expect(broker.getQuotes(["NSE:INDIAVIX-INDEX"])).rejects.toThrow(
      "FYERS quotes refused (HTTP 429): request limit reached",
    );
  });
});
