import { afterEach, describe, expect, it } from "vitest";
import type { Candle } from "@neelkanth/core";
import { createLogger } from "@neelkanth/logger";
import { buildServer, type ApiServer } from "../server.js";
import {
  registerResearchRelay,
  type ResearchRelayDeps,
} from "./research-relay.js";

const RESEARCH = {
  url: "https://research.example.com",
  token: "r".repeat(32),
};

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

let app: ApiServer | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** A trading server with only the relay on it, and what it sent upstream. */
function server(
  upstream: (seen: Seen) => Response | Promise<Response>,
  research: ResearchRelayDeps["research"] = RESEARCH,
  extra: Pick<ResearchRelayDeps, "candles" | "now"> = {},
): { app: ApiServer; seen: Seen[] } {
  const seen: Seen[] = [];
  app = buildServer({
    logger: createLogger({
      level: "fatal",
      name: "test",
      destination: {
        write() {
          return true;
        },
      },
    }),
    readinessChecks: [],
  });
  registerResearchRelay(app, {
    ...extra,
    research,
    timeoutMs: 1_000,
    fetch: (async (input: URL | string, init?: RequestInit) => {
      const call: Seen = {
        url: String(input),
        method: init?.method ?? "GET",
        headers: { ...(init?.headers as Record<string, string>) },
        body: typeof init?.body === "string" ? init.body : undefined,
      };
      seen.push(call);
      return upstream(call);
    }) as typeof fetch,
  });
  return { app, seen };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("the relay to the research service (17.8)", () => {
  it("passes a plan on with the shared secret, and the answer back", async () => {
    const { app, seen } = server(() => json(200, { fingerprint: "abc" }));
    const plan = { symbol: "NSE:NIFTY50-INDEX", side: "LONG" };
    const response = await app.inject({
      method: "POST",
      url: "/research/odds",
      headers: { cookie: "session=operator-secret", "x-extra": "1" },
      payload: plan,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ fingerprint: "abc" });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      url: "https://research.example.com/odds",
      method: "POST",
      body: JSON.stringify(plan),
    });
    // Its own secret goes across; nothing of the operator's does.
    expect(seen[0]?.headers).toEqual({
      authorization: `Bearer ${RESEARCH.token}`,
      "content-type": "application/json",
    });
  });

  it("asks what the store holds", async () => {
    const coverage = [{ symbol: "NSE:NIFTY50-INDEX", bars: 75 }];
    const { app, seen } = server(() => json(200, coverage));
    const response = await app.inject({
      method: "GET",
      url: "/research/odds/coverage",
    });
    expect(response.json()).toEqual(coverage);
    expect(seen[0]).toMatchObject({
      url: "https://research.example.com/odds/coverage",
      method: "GET",
      body: undefined,
    });
  });

  it("relays the scan and its coverage the same way (18.5)", async () => {
    const { app, seen } = server((call) =>
      json(200, { path: new URL(call.url).pathname }),
    );
    const scan = await app.inject({
      method: "POST",
      url: "/research/scan",
      headers: { cookie: "session=operator-secret" },
      payload: { date: "2026-11-17" },
    });
    expect(scan.json()).toEqual({ path: "/scan" });
    const coverage = await app.inject({
      method: "GET",
      url: "/research/scan/coverage",
    });
    expect(coverage.json()).toEqual({ path: "/scan/coverage" });
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ["POST", "https://research.example.com/scan", '{"date":"2026-11-17"}'],
      ["GET", "https://research.example.com/scan/coverage", undefined],
    ]);
    expect(seen[0]?.headers).toEqual({
      authorization: `Bearer ${RESEARCH.token}`,
      "content-type": "application/json",
    });
  });

  it("relays the events and the market news with their query (20.12)", async () => {
    const { app, seen } = server((call) =>
      json(200, { path: new URL(call.url).pathname }),
    );
    const events = await app.inject({
      method: "GET",
      url: "/research/events?from=2026-12-04&to=2027-01-03",
      headers: { cookie: "session=operator-secret" },
    });
    expect(events.statusCode).toBe(200);
    expect(events.json()).toEqual({ path: "/events" });
    const news = await app.inject({
      method: "GET",
      url: "/research/news?view=market",
    });
    expect(news.json()).toEqual({ path: "/news" });
    await app.inject({ method: "GET", url: "/research/events" });
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      [
        "GET",
        "https://research.example.com/events?from=2026-12-04&to=2027-01-03",
        undefined,
      ],
      ["GET", "https://research.example.com/news?view=market", undefined],
      ["GET", "https://research.example.com/events", undefined],
    ]);
    expect(seen[0]?.headers).toEqual({
      authorization: `Bearer ${RESEARCH.token}`,
    });
  });

  it("relays the predicted candles with their query (17.20)", async () => {
    const { app, seen } = server((call) =>
      json(200, { path: new URL(call.url).pathname }),
    );
    for (const path of [
      "/predictions?symbol=NSE%3ANIFTY50-INDEX",
      "/predictions/day?symbol=NSE%3ANIFTY50-INDEX&date=2026-12-15",
    ])
      expect(
        (
          await app.inject({
            method: "GET",
            url: `/research${path}`,
            headers: { cookie: "session=operator-secret" },
          })
        ).statusCode,
      ).toBe(200);
    expect(seen.map((s) => [s.method, s.url])).toEqual([
      [
        "GET",
        "https://research.example.com/predictions?symbol=NSE%3ANIFTY50-INDEX",
      ],
      [
        "GET",
        "https://research.example.com/predictions/day?symbol=NSE%3ANIFTY50-INDEX&date=2026-12-15",
      ],
    ]);
    expect(seen[0]?.headers).not.toHaveProperty("cookie");
  });

  it("passes a refused plan back as the operator's to fix", async () => {
    const refusal = {
      error: {
        code: "VALIDATION_ERROR",
        message: "a long's stop must be below its entry",
      },
    };
    const { app } = server(() => json(400, refusal));
    const response = await app.inject({
      method: "POST",
      url: "/research/odds",
      payload: {},
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual(refusal);
  });

  it("says so, and asks nothing, when no research service is configured", async () => {
    const { app, seen } = server(() => json(200, {}), null);
    for (const request of [
      { method: "POST", url: "/research/odds", payload: {} },
      { method: "GET", url: "/research/odds/coverage" },
      { method: "GET", url: "/research/events" },
      { method: "GET", url: "/research/news?view=market" },
    ] as const) {
      const response = await app.inject(request);
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        error: {
          code: "RESEARCH_UNAVAILABLE",
          message: "the research service is not configured for this deployment",
        },
      });
    }
    expect(seen).toHaveLength(0);
  });

  it("answers 503 when the service is down, slow, or unreadable — and stays up", async () => {
    for (const upstream of [
      () => Promise.reject(new Error("ECONNREFUSED")),
      () => new Response("<html>bad gateway</html>", { status: 502 }),
    ]) {
      const { app } = server(upstream);
      for (const request of [
        { method: "POST", url: "/research/odds", payload: {} },
        { method: "GET", url: "/research/events" },
        { method: "GET", url: "/research/news?view=market" },
      ] as const) {
        const response = await app.inject(request);
        expect(response.statusCode, request.url).toBe(503);
        expect(response.json()).toMatchObject({
          error: { code: "RESEARCH_UNAVAILABLE" },
        });
      }
      // The server that relays is still answering.
      expect(
        (await app.inject({ method: "GET", url: "/health/live" })).statusCode,
      ).toBe(200);
      await app.close();
    }
  });

  it("names the platform's status when the answer is not JSON (2026-11-19)", async () => {
    const { app } = server(
      () =>
        new Response("<html>bad gateway</html>", {
          status: 502,
          headers: { server: "cloudflare" },
        }),
    );
    const response = await app.inject({
      method: "POST",
      url: "/research/scan",
      payload: {},
    });
    // Who answered, as well as the status (2026-11-25).
    expect(response.json<{ error: { message: string } }>().error.message).toBe(
      'the research service gave an unreadable answer (HTTP 502, not JSON; server=cloudflare: "bad gateway") — it may be restarting, or out of memory; see its logs',
    );
    await app.close();
  });

  it("never turns the service's refusal of its secret into a login prompt", async () => {
    const { app } = server(() =>
      json(401, { error: { code: "UNAUTHORIZED", message: "no" } }),
    );
    const response = await app.inject({
      method: "POST",
      url: "/research/odds",
      payload: {},
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      error: {
        code: "RESEARCH_UNAVAILABLE",
        message: "the research service refused this deployment's credentials",
      },
    });
  });
});

describe("today's predicted candles through the relay (17.22)", () => {
  const NOW = Date.UTC(2026, 11, 18, 4, 30); // 10:00 IST
  const DAY = Date.UTC(2026, 11, 17, 18, 30); // the IST day's start
  const bar = (i: number, ingestedAt?: number): Candle => ({
    symbol: "NSE:NIFTY50-INDEX",
    interval: "5m",
    ts: DAY + (555 + 5 * i) * 60_000,
    open: 26_000 + i,
    high: 26_010 + i,
    low: 25_990 + i,
    close: 26_005 + i,
    volume: 0,
    source: "LIVE_TICK",
    ...(ingestedAt === undefined ? {} : { ingestedAt }),
  });

  it("sends this side's own candles of today, and nothing else of them", async () => {
    const asked: Array<[string, number, number]> = [];
    const { app, seen } = server(
      () => json(200, { status: "PREPARING" }),
      RESEARCH,
      {
        now: () => NOW,
        candles: (symbol, from, to) => {
          asked.push([symbol, from, to]);
          return Promise.resolve([bar(0), bar(1, DAY + 700 * 60_000)]);
        },
      },
    );
    const response = await app.inject({
      method: "GET",
      url: "/research/predictions/live?symbol=NSE:NIFTY50-INDEX",
      headers: { cookie: "session=operator-secret" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "PREPARING" });
    expect(asked).toEqual([["NSE:NIFTY50-INDEX", DAY, DAY + 86_400_000]]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("https://research.example.com/predictions/live");
    expect(seen[0]?.method).toBe("POST");
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${RESEARCH.token}`);
    expect(seen[0]?.headers.cookie).toBeUndefined();
    expect(JSON.parse(seen[0]?.body ?? "")).toEqual({
      symbol: "NSE:NIFTY50-INDEX",
      bars: [
        {
          ts: bar(0).ts,
          open: 26_000,
          high: 26_010,
          low: 25_990,
          close: 26_005,
        },
        {
          ts: bar(1).ts,
          open: 26_001,
          high: 26_011,
          low: 25_991,
          close: 26_006,
          ingestedAt: DAY + 700 * 60_000,
        },
      ],
    });
  });

  it("refuses a symbol that is not one, before reading anything", async () => {
    let read = false;
    const { app, seen } = server(() => json(200, {}), RESEARCH, {
      candles: () => {
        read = true;
        return Promise.resolve([]);
      },
    });
    const response = await app.inject({
      method: "GET",
      url: "/research/predictions/live?symbol=nifty%7D",
    });
    expect(response.statusCode).toBe(400);
    expect(read).toBe(false);
    expect(seen).toHaveLength(0);
  });

  it("says so when there is no research service or no candles to read", async () => {
    let read = false;
    const candles = () => {
      read = true;
      return Promise.resolve([]);
    };
    const none = server(() => json(200, {}), null, { candles });
    const unconfigured = await none.app.inject({
      method: "GET",
      url: "/research/predictions/live?symbol=NSE:NIFTY50-INDEX",
    });
    expect(unconfigured.statusCode).toBe(503);
    expect(read).toBe(false);
    await none.app.close();

    const blind = server(() => json(200, {}));
    const unread = await blind.app.inject({
      method: "GET",
      url: "/research/predictions/live?symbol=NSE:NIFTY50-INDEX",
    });
    expect(unread.statusCode).toBe(503);
    expect(unread.json()).toMatchObject({
      error: { code: "RESEARCH_UNAVAILABLE" },
    });
    expect(blind.seen).toHaveLength(0);
  });
});
