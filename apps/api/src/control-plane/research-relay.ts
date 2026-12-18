import { istDateKey, istDayStart, type Candle } from "@neelkanth/core";
import type { ApiServer } from "../server.js";

/** Where the research service answers, and the secret it is shown. */
export interface ResearchService {
  url: string;
  token: string;
}

export interface ResearchRelayDeps {
  /** Null when this deployment has no research service configured. */
  research: ResearchService | null;
  /** Injected for tests; the platform's `fetch` otherwise. */
  fetch?: typeof fetch;
  /** How long a relayed request may take. A year's history is seconds. */
  timeoutMs?: number;
  /**
   * This deployment's own stored 5-minute candles of a symbol, from `from`
   * to before `to`: what live predictions are made from (PLAN.md 17.22 D2).
   * Without it, that route says so.
   */
  candles?: (symbol: string, from: number, to: number) => Promise<Candle[]>;
  now?: () => number;
}

const UNAVAILABLE = (message: string) => ({
  error: { code: "RESEARCH_UNAVAILABLE", message },
});

/**
 * The operator's way to the research service (design §6.1 D16).
 *
 * The dashboard is a static site holding one credential, the session cookie
 * for this API, and the research service is another origin that cookie is
 * never sent to. So the dashboard asks here, behind the same session guard as
 * every other route, and this relays the request with the shared secret.
 *
 * A relay and nothing more: no research code runs in this process and no
 * research database is opened by it — the work that replays a year of
 * sessions happens in the other process, off the event loop that carries
 * ticks and exits. If that process is down or not configured, these routes
 * say so with a 503 and nothing else here is affected (ADR §5.6).
 *
 * Only the request's JSON body goes across. The operator's cookie and
 * headers stay here.
 */
export function registerResearchRelay(
  app: ApiServer,
  deps: ResearchRelayDeps,
): void {
  const send = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 120_000;

  const relay = async (
    method: "GET" | "POST",
    path: string,
    body: unknown,
  ): Promise<{ status: number; payload: unknown }> => {
    if (deps.research === null)
      return {
        status: 503,
        payload: UNAVAILABLE(
          "the research service is not configured for this deployment",
        ),
      };
    let response: Response;
    try {
      response = await send(new URL(path, deps.research.url), {
        method,
        headers: {
          authorization: `Bearer ${deps.research.token}`,
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
        },
        ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return {
        status: 503,
        payload: UNAVAILABLE("the research service did not answer"),
      };
    }
    // Its own refusal of our secret is a misconfiguration here, not the
    // operator's session expiring: a 401 passed through would send the
    // dashboard to its login page.
    if (response.status === 401 || response.status === 403)
      return {
        status: 503,
        payload: UNAVAILABLE(
          "the research service refused this deployment's credentials",
        ),
      };
    let payload: unknown;
    const text = await response.text().catch(() => "");
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      // Not JSON is almost always the hosting platform answering for the
      // service — a 502 while it restarts after a crash, or runs out of
      // memory. Say the status, so the operator knows which (2026-11-19),
      // and who answered: the platform's headers and the page's first words
      // (2026-11-25, a 429 nobody could place).
      const via = ["server", "rndr-id", "retry-after"]
        .map((h) => {
          const v = response.headers.get(h);
          return v === null ? null : `${h}=${v}`;
        })
        .filter((v) => v !== null)
        .join(", ");
      const excerpt = text
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 100);
      return {
        status: 503,
        payload: UNAVAILABLE(
          `the research service gave an unreadable answer (HTTP ${String(response.status)}, not JSON${via === "" ? "" : `; ${via}`}${excerpt === "" ? "" : `: "${excerpt}"`}) — it may be restarting, or out of memory; see its logs`,
        ),
      };
    }
    return { status: response.status, payload };
  };

  app.get("/research/odds/coverage", async (_request, reply) => {
    const { status, payload } = await relay("GET", "/odds/coverage", undefined);
    return reply.status(status).send(payload);
  });

  app.post("/research/odds", async (request, reply) => {
    const { status, payload } = await relay("POST", "/odds", request.body);
    return reply.status(status).send(payload);
  });

  // The pre-open scan (design §7.1 D8): the same relay, the same guard.
  app.get("/research/scan/coverage", async (_request, reply) => {
    const { status, payload } = await relay("GET", "/scan/coverage", undefined);
    return reply.status(status).send(payload);
  });

  app.post("/research/scan", async (request, reply) => {
    const { status, payload } = await relay("POST", "/scan", request.body);
    return reply.status(status).send(payload);
  });

  // The News page (PLAN.md 20.12): the calendar's events and the market
  // view of the headlines, each with the request's query string as given —
  // the research service checks it.
  const query = (url: string): string => {
    const at = url.indexOf("?");
    return at === -1 ? "" : url.slice(at);
  };
  app.get("/research/events", async (request, reply) => {
    const { status, payload } = await relay(
      "GET",
      `/events${query(request.url)}`,
      undefined,
    );
    return reply.status(status).send(payload);
  });

  // Finished days' predicted candles (PLAN.md 17.20).
  for (const path of ["/predictions", "/predictions/day"])
    app.get(`/research${path}`, async (request, reply) => {
      const { status, payload } = await relay(
        "GET",
        `${path}${query(request.url)}`,
        undefined,
      );
      return reply.status(status).send(payload);
    });

  // Today's predicted candles as the day runs (PLAN.md 17.22): this side
  // reads today's candles from its own database and sends them, so the
  // research service never reads a trading database (ADR §10.3). Nothing
  // comes back into trading but the answer, passed to the page.
  app.get("/research/predictions/live", async (request, reply) => {
    const symbol = (request.query as { symbol?: unknown }).symbol;
    if (typeof symbol !== "string" || !/^[A-Z]+:[A-Z0-9_-]+$/.test(symbol))
      return reply.status(400).send({
        error: {
          code: "VALIDATION_ERROR",
          message: "symbol is an exchange symbol, as NSE:NIFTY50-INDEX",
        },
      });
    if (deps.research === null)
      return reply
        .status(503)
        .send(
          UNAVAILABLE(
            "the research service is not configured for this deployment",
          ),
        );
    if (deps.candles === undefined)
      return reply
        .status(503)
        .send(
          UNAVAILABLE("today's candles are not readable in this deployment"),
        );
    const from = istDayStart(istDateKey((deps.now ?? Date.now)()));
    const bars = await deps.candles(symbol, from, from + 86_400_000);
    const { status, payload } = await relay("POST", "/predictions/live", {
      symbol,
      bars: bars.map(({ ts, open, high, low, close, ingestedAt }) => ({
        ts,
        open,
        high,
        low,
        close,
        ...(ingestedAt === undefined ? {} : { ingestedAt }),
      })),
    });
    return reply.status(status).send(payload);
  });

  app.get("/research/news", async (request, reply) => {
    const { status, payload } = await relay(
      "GET",
      `/news${query(request.url)}`,
      undefined,
    );
    return reply.status(status).send(payload);
  });
}
