import { randomUUID } from "node:crypto";
import type { Config } from "@neelkanth/config";
import { componentLogger, type Logger } from "@neelkanth/logger";
import {
  createRedisConnections,
  redactRedisUrl,
  verifyRedisConnection,
  webhookChannel,
  webhookInboxKey,
  WEBHOOK_INBOX_MAX,
  type RedisConnections,
} from "@neelkanth/redis";
import {
  CandlesRepository,
  connectMongo,
  ensureIndexes,
  SettingsRepository,
  UsersRepository,
  BrokerTokensRepository,
  PaperBrokerOrdersRepository,
  NotificationsRepository,
  type MongoConnection,
} from "@neelkanth/db";
import { isTradingDayIST } from "@neelkanth/core";
import cors from "@fastify/cors";
import { buildServer, type ApiServer } from "./server.js";
import type { DependencyCheck } from "./health.js";
import { startEngineRuntime, type EngineRuntime } from "./engines/runtime.js";
import { createLiveMarketState } from "./engines/live-market-state.js";
import {
  meterRedis,
  RedisMeter,
  startRedisMeterReport,
} from "./engines/redis-meter.js";
import { registerControlPlane } from "./control-plane/index.js";
import { registerResearchRelay } from "./control-plane/research-relay.js";
import { registerLessonRoutes } from "./learning/routes.js";
import {
  createStepUpVerifier,
  LoginRateLimiter,
  LOGIN_RATE_LIMIT,
  redisRateLimitKV,
  redisSessionKV,
  registerAuthGuard,
  registerAuthRoutes,
  SessionStore,
  SESSION_ABSOLUTE_MAX_SECONDS,
  SESSION_IDLE_TTL_SECONDS,
} from "./auth/index.js";
import { registerFyersAuthRoutes } from "./auth/fyers.js";
import { registerFyersWebhookRoutes } from "./webhooks/index.js";
import { isCrossSite } from "./auth/same-site.js";
import { corsOptions } from "./cors.js";
import { startTokenLifecycleJobs } from "./jobs/token-lifecycle.js";
import { createRealtimeBridge } from "./realtime/index.js";
import { modeDatabaseProblem } from "./environment.js";
import { createNotifier } from "./notifications/create.js";
import { recordOf } from "./notifications/record.js";
import { readDaySummary } from "./notifications/day-summary.js";
import { subscribeCatalogue } from "./notifications/catalogue.js";
import { createDailyMessages } from "./notifications/daily.js";
import { BrokerTokenWatch, type TokenLookup } from "./engines/token-watch.js";
import {
  researchCheckpointOddsClient,
  researchDayContextClient,
  researchEventsClient,
  researchOddsClient,
} from "./signals/research-odds-client.js";
import { setupOddsReader } from "./virtual-book/live-odds.js";
import { createMorningStart } from "./broker/morning-start.js";
import {
  fyersTokenExpiry,
  renewWithRefreshToken,
} from "./broker/fyers-token-renewal.js";
import {
  FyersBroker,
  FyersHistoryProvider,
  PaperBroker,
  RateLimiter,
  type Broker,
} from "@neelkanth/broker";

/** How often the session state is re-evaluated (plan/17 §6). */
const SESSION_POLL_MS = 15_000;
/** Day-curve sampling cadence (plan/06 §4): one point a minute while open. */
const EQUITY_SAMPLE_MS = 60_000;

/**
 * The single composition root (plan/05 §3): the one place concrete infra —
 * Redis, Mongo, (later) the broker and engines — is instantiated and wired.
 * Nothing else constructs these; dependencies are injected, not reached for,
 * so each engine stays unit-testable with fakes.
 *
 * Boot order is the plan/05 §3 / plan/22 §4 sequence, in its Phase-0 form:
 *   config (already validated) → infra connects → indexes ensured →
 *   kill flag honored → server built → ready.
 * Engine construction, broker selection, and feed subscription slot in here
 * as Phase 1 lands, without changing the shape.
 */
export interface AppContext {
  readonly config: Config;
  readonly logger: Logger;
  readonly redis: RedisConnections;
  readonly mongo: MongoConnection;
  readonly server: ApiServer;
  readonly runtime: EngineRuntime;
  /** Graceful teardown (plan/22 §4), reverse order of construction. */
  shutdown(): Promise<void>;
}

export async function bootstrap(
  config: Config,
  logger: Logger,
): Promise<AppContext> {
  const log = componentLogger(logger, "api.bootstrap");

  // --- Infrastructure ---
  log.info("connecting mongo");
  const mongo = await connectMongo(config.MONGO_URI); // pings; throws if down
  // Before anything is read or written: the mode runs only on its own
  // database (Phase 14 D2) — a paper process never on research or live data.
  const wrongDatabase = modeDatabaseProblem(
    config.BROKER_MODE,
    mongo.db.databaseName,
  );
  if (wrongDatabase !== null) {
    await mongo.close();
    throw new Error(`refusing to start: ${wrongDatabase}`);
  }

  // Operator notifications (Phase 16). Said once either way, so "off" is a
  // stated fact rather than a silence that looks like a quiet day (D5). Every
  // message's fate is kept in `notifications` (task 16.6) — a failed write is
  // logged and never touches delivery.
  const notifyLog = componentLogger(logger, "notifications");
  const notificationsRepo = new NotificationsRepository(mongo.db);
  const notifier = createNotifier(
    config,
    (error, context) => {
      notifyLog.warn({ err: error, ...context }, "notification problem");
    },
    (outcome) => {
      notificationsRepo
        .record(recordOf(outcome, `ntf_${randomUUID()}`, Date.now()))
        .catch((error: unknown) => {
          notifyLog.warn({ err: error }, "notification record not kept");
        });
    },
  );
  log.info(
    { notifications: notifier.enabled ? "telegram" : "off" },
    notifier.enabled
      ? config.TELEGRAM_TRADES_CHAT_ID === undefined
        ? "operator notifications on (Telegram, one chat)"
        : "operator notifications on (Telegram, operations and trades chats)"
      : "operator notifications off — TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID unset",
  );
  log.info("connecting redis");
  // Connection errors during an outage repeat rapidly while ioredis retries;
  // throttle to one line per source per 30s so a real outage is visible
  // without drowning the log (plan/23 §3: levels used honestly).
  const redisLog = componentLogger(logger, "redis");
  const lastLoggedAt = new Map<string, number>();
  const redis = createRedisConnections(config.REDIS_URL, (error, source) => {
    const now = Date.now();
    const previous = lastLoggedAt.get(source) ?? 0;
    if (now - previous >= 30_000) {
      lastLoggedAt.set(source, now);
      redisLog.warn({ err: error, source }, "redis connection error");
    }
  });

  // Prove Redis answers before going further. Mongo was verified by its own
  // ping above; without the matching check here the first failure would be a
  // bare MaxRetriesPerRequestError thrown from deep inside engine wiring,
  // naming neither Redis nor the host (plan/22 §4: die legibly, not late).
  await verifyRedisConnection(redis, config.REDIS_URL);
  log.info({ redis: redactRedisUrl(config.REDIS_URL) }, "redis reachable");

  // Optional command-rate diagnostic (dev): REDIS_METER_MS=15000 to enable.
  // Counts in memory only — a meter that stored its numbers in Redis would be
  // part of what it is measuring.
  const meterMs = Number(process.env["REDIS_METER_MS"] ?? 0);
  let stopMeter: (() => void) | undefined;
  if (meterMs > 0) {
    const meter = new RedisMeter();
    redis.client = meterRedis(redis.client, meter);
    redis.publisher = meterRedis(redis.publisher, meter);
    stopMeter = startRedisMeterReport(
      meter,
      componentLogger(logger, "redis.meter"),
      meterMs,
    );
    log.info({ intervalMs: meterMs }, "redis command meter enabled");
  }

  // --- Database design as code (plan/07): indexes idempotently ensured ---
  log.info("ensuring indexes");
  await ensureIndexes(mongo.db);

  // --- Honor the persisted kill flag (plan/07 settings, plan/12 §4) ---
  // A restart must never silently resume a killed system. We read the flag
  // at boot; when the Order Manager lands it gates on this same value.
  const settings = new SettingsRepository(mongo.db);
  const global = await settings.getGlobal();
  if (!global.tradingEnabled) {
    log.warn(
      { tradingEnabled: false },
      "trading is DISABLED at boot — operator must explicitly enable (plan/12 §4)",
    );
  }

  // --- Construct + wire the engines (plan/05 §3) ---
  // The pipeline: engines built with real Redis/Mongo ports, subscribed to the
  // bus. Boot sequence (hydrate positions, reconcile stuck orders, enable
  // strategies + warm indicators) runs inside. The Market Data Engine + FYERS
  // feed attach to the same bus once broker credentials exist (plan/19).
  log.info("wiring engines");

  // Repositories needed by broker token lookup (declared before broker so
  // the getToken closure can reference them).
  const users = new UsersRepository(mongo.db);
  const brokerTokens = new BrokerTokensRepository(
    mongo.db,
    config.TOKEN_ENCRYPTION_KEY,
  );

  // --- Broker (plan/19 §2) ---
  const brokerLog = componentLogger(logger, "api.broker");
  // Every token lookup below reports what it found; the watch turns that into
  // BROKER_TOKEN_MISSING / RESTORED on the edge (task 16.3).
  const tokenWatch = new BrokerTokenWatch(
    "fyers",
    config.BROKER_MODE,
    (error, context) => {
      brokerLog.warn({ err: error, ...context }, "token event not published");
    },
  );
  // FYERS access tokens last about a day, and nothing refreshes them yet
  // (jobs/token-lifecycle is still a stub). So the ordinary morning state is
  // "a token exists and is stale" — and handing a stale one to the SDK just
  // makes it throw while decoding the JWT, which surfaced as a bare NO FEED
  // indistinguishable from a network fault.
  //
  // One lookup for every reader — the broker, and the pre-open message (task
  // 16.5) — so each says the same thing, stated once and plainly where a
  // logger exists, and reported to the token watch (task 16.3).
  const lookupFyersToken = async (): Promise<{
    status: TokenLookup;
    accessToken: string | null;
  }> => {
    const user = await users.findFirstUser();
    if (!user) {
      brokerLog.warn("no operator account — cannot load a FYERS token");
      tokenWatch.observe("absent");
      return { status: "absent", accessToken: null };
    }
    const token = await brokerTokens.getDecryptedToken(user.userId);
    if (!token) {
      brokerLog.warn(
        "no FYERS token stored — connect the broker from Settings",
      );
      tokenWatch.observe("absent");
      return { status: "absent", accessToken: null };
    }
    if (token.expiresAt <= Date.now()) {
      brokerLog.warn(
        { expiredAt: new Date(token.expiresAt).toISOString() },
        "FYERS access token EXPIRED — reconnect from Settings; the feed " +
          "stays down until a fresh token is stored (plan/19 §3)",
      );
      tokenWatch.observe("expired");
      return { status: "expired", accessToken: null };
    }
    tokenWatch.observe("present");
    return { status: "present", accessToken: token.accessToken };
  };
  // Shared by the Paper Broker (reader) and the engine runtime (writer).
  const liveState = createLiveMarketState();
  let broker: Broker;
  let paperOrderMonitor:
    Pick<PaperBroker, "onMarketTick" | "expirePendingOrders"> | undefined;
  let fyersBroker: FyersBroker | null = null;
  if (config.FYERS_APP_ID && config.FYERS_APP_SECRET) {
    fyersBroker = new FyersBroker({
      appId: config.FYERS_APP_ID,
      // Paper reads FYERS market data only: it cannot place an order (D2).
      orders: config.BROKER_MODE === "live" ? "enabled" : "disabled",
      // Why the feed closed, what failed, what the server acknowledged — the
      // only record of a feed that connects and then delivers nothing.
      onFeedEvent: (event) => {
        if (event.kind === "control")
          brokerLog.info(
            { message: event.message },
            "fyers feed: server message",
          );
        else if (event.kind === "rebuilt")
          brokerLog.info(
            { reason: event.reason },
            "fyers feed: socket rebuilt",
          );
        else
          brokerLog.warn(
            { detail: event.detail },
            event.kind === "closed"
              ? "fyers feed: closed"
              : "fyers feed: error",
          );
      },
      getToken: async () => (await lookupFyersToken()).accessToken,
    });
  }

  if (config.BROKER_MODE === "live" && fyersBroker) {
    broker = fyersBroker;
  } else {
    // Paper mode (plan/11): execution is simulated, data is real FYERS (if credentials exist)
    // Reads the same in-memory state the engine decides on, not a Redis copy
    // of it. Two sources for one price is a correctness problem before it is a
    // cost one: the broker could fill at a value risk never sized against, and
    // `hot:session` had a documented history of disagreeing with itself.
    const paper = new PaperBroker({
      readPrice: (symbol) =>
        Promise.resolve(liveState.prices.get(symbol) ?? null),
      readSessionOpen: () => Promise.resolve(liveState.sessionOpen),
      // The broker's own book, in the paper database: a restart's in-flight
      // orders are settled from it, and positions reconciled against it (D3).
      book: new PaperBrokerOrdersRepository(mongo.db),
      // Unique across restarts — a counter would hand out paper-1 again.
      nextBrokerOrderId: () => `paper-${randomUUID()}`,
    });
    paperOrderMonitor = paper;

    if (fyersBroker) {
      const liveFyersBroker = fyersBroker;
      broker = {
        connect: () => liveFyersBroker.connect(),
        disconnect: () => liveFyersBroker.disconnect(),
        subscribe: (symbols) => liveFyersBroker.subscribe(symbols),
        onData: (cb) => {
          liveFyersBroker.onData(cb);
        },
        onConnectionChange: (cb) => {
          liveFyersBroker.onConnectionChange(cb);
        },
        execute: (order) => paper.execute(order),
        cancel: (id) => paper.cancel(id),
        status: (id) => paper.status(id),
        onOrderUpdate: (cb) => {
          paper.onOrderUpdate(cb);
        },
        readOptionChain: (underlying) =>
          liveFyersBroker.readOptionChain(underlying),
      };
    } else {
      broker = paper;
    }
  }

  // --- Runtime (plan/05 §3) ---
  const quoteSource = fyersBroker;
  const runtime = await startEngineRuntime({
    redis,
    mongo,
    logger,
    broker,
    ...(paperOrderMonitor === undefined ? {} : { paperOrderMonitor }),
    mode: config.BROKER_MODE,
    liveState,
    // The pre-market check's one FYERS quotes call a morning (PLAN.md 20.11).
    ...(quoteSource === null
      ? {}
      : { readQuotes: (symbols) => quoteSource.getQuotes(symbols) }),
    // A trade card's odds (2026-11-18), from the research service the
    // dashboard's Time Machine uses — never computed in this process (D16).
    ...(config.RESEARCH_API_URL === undefined ||
    config.RESEARCH_API_TOKEN === undefined
      ? {}
      : {
          askOdds: researchOddsClient({
            url: config.RESEARCH_API_URL,
            token: config.RESEARCH_API_TOKEN,
          }),
          // The virtual book's odds at each candle (PLAN.md 14.48): a client
          // of its own, so a card's wait and the book's never share retries.
          // Its budget sits inside the runner's 30 s bound, so a refusal
          // reaches the record as itself ("answered 429"), not as a timeout.
          readSetupOdds: setupOddsReader(
            researchOddsClient({
              url: config.RESEARCH_API_URL,
              token: config.RESEARCH_API_TOKEN,
              timeoutMs: 25_000,
            }),
          ),
          // The three-part target's odds table (14.17), once a day.
          fetchCheckpointOdds: researchCheckpointOddsClient({
            url: config.RESEARCH_API_URL,
            token: config.RESEARCH_API_TOKEN,
          }),
          // The day's events, the US overnight and the morning read (20.10).
          fetchDayContext: researchDayContextClient({
            url: config.RESEARCH_API_URL,
            token: config.RESEARCH_API_TOKEN,
          }),
          // The day's timed events, reminded of 15 minutes before (20.12);
          // the notification record keeps a restart from reminding twice.
          fetchEvents: researchEventsClient({
            url: config.RESEARCH_API_URL,
            token: config.RESEARCH_API_TOKEN,
          }),
          reminderSent: (key: string) => notificationsRepo.wasSent(key),
        }),
    // Task 15.3: the bars a late feed missed. Its own limiter — never the
    // order path's — at one request every 1.5 s, under the 50 a minute
    // FYERS's Standard plan allows (design §7.1 D10). One day per request.
    ...(fyersBroker === null || !config.FYERS_APP_ID
      ? {}
      : {
          history: new FyersHistoryProvider({
            appId: config.FYERS_APP_ID,
            getToken: async () => (await lookupFyersToken()).accessToken,
            maxDaysPerRequest: 1,
            requestDelayMs: 1_500,
            rateLimiter: new RateLimiter({
              minIntervalMs: 1_500,
              maxConcurrent: 1,
            }),
            maxRetries: 1,
          }),
        }),
  });

  // The operator is told what the catalogue says, from events alone (16.4).
  // Subscribed before the token watch attaches and the feed connects, so
  // their first events are not missed.
  if (notifier.enabled) {
    await subscribeCatalogue({
      bus: runtime.bus,
      notifier,
      mode: config.BROKER_MODE,
      // On, and silent (design §5.1 D9, decided in 16.1).
      includeInfo: true,
      dailyLossLimit: () => runtime.riskLimits().maxDailyLoss,
      marketOpen: () => runtime.session().phase === "open",
    });
  }

  // Token events need the bus; a missing token already seen is announced now,
  // after the catalogue is listening, so a stale token at boot is told.
  tokenWatch.attach((name, payload) => runtime.bus.publish(name, payload));

  // Establish the broker data feed (plan/19 §4).
  // Done before enabling strategies so indicator warm-up has live prices.
  await broker.connect();

  await runtime.syncSession(Date.now()); // initial session state
  const sessionTimer = setInterval(() => {
    void runtime.syncSession(Date.now());
  }, SESSION_POLL_MS);
  sessionTimer.unref(); // never keep the process alive on the timer alone
  const equityTimer = setInterval(() => {
    runtime.sampleEquity(Date.now());
  }, EQUITY_SAMPLE_MS);
  equityTimer.unref();

  // The pre-open token message and the day summary, on the IST clock (16.5).
  let dailyTimer: ReturnType<typeof setInterval> | undefined;
  if (notifier.enabled) {
    const settingsRepo = new SettingsRepository(mongo.db);
    const daily = createDailyMessages({
      notifier,
      mode: config.BROKER_MODE,
      // On, and silent (design §5.1 D9, decided in 16.1).
      includeInfo: true,
      isTradingDay: async (day) =>
        isTradingDayIST(
          day,
          new Set((await settingsRepo.getGlobal()).marketHolidays),
        ),
      // The token reminders are the morning start's now (2026-11-19).
      readSummary: (day) => readDaySummary(mongo.db, config.BROKER_MODE, day),
      alreadySent: (key) => notificationsRepo.wasSent(key),
      onError: (error, context) => {
        notifyLog.warn({ err: error, ...context }, "daily message failed");
      },
    });
    dailyTimer = setInterval(() => {
      void daily.tick(Date.now());
    }, 60_000);
    dailyTimer.unref();
    void daily.tick(Date.now());
  }

  // The morning start (operator decision 2026-11-19): renew the FYERS token
  // automatically before the open when given the PIN, and remind at 08:45
  // and 09:05 while there is still none. Runs whether or not Telegram is set:
  // the renewal does not need it.
  let morningTimer: ReturnType<typeof setInterval> | undefined;
  if (fyersBroker !== null && config.FYERS_APP_ID && config.FYERS_APP_SECRET) {
    const appId = config.FYERS_APP_ID;
    const appSecret = config.FYERS_APP_SECRET;
    const pin = config.FYERS_PIN;
    const settingsRepo = new SettingsRepository(mongo.db);
    const morning = createMorningStart({
      isTradingDay: async (day) =>
        isTradingDayIST(
          day,
          new Set((await settingsRepo.getGlobal()).marketHolidays),
        ),
      tokenStatus: async () => (await lookupFyersToken()).status,
      renew:
        pin === undefined
          ? null
          : async () => {
              const user = await users.findFirstUser();
              if (!user) return "no operator account";
              const stored = await brokerTokens.getDecryptedToken(user.userId);
              if (!stored?.refreshToken)
                return "no refresh token stored — log in once from the dashboard";
              const result = await renewWithRefreshToken({
                appId,
                appSecret,
                refreshToken: stored.refreshToken,
                pin,
              });
              if (!result.ok) {
                brokerLog.warn(
                  { reason: result.reason },
                  "automatic FYERS login failed",
                );
                return result.reason;
              }
              await brokerTokens.saveToken(
                user.userId,
                result.accessToken,
                fyersTokenExpiry(Date.now()),
                result.refreshToken ?? stored.refreshToken,
              );
              brokerLog.info("automatic FYERS login — reconnecting the feed");
              await broker.connect();
              return null;
            },
      renewUnavailable: "FYERS_PIN is not set on this deployment",
      notify: (severity, title, body, dedupeKey) => {
        notifier.notify({
          severity,
          mode: config.BROKER_MODE,
          title,
          body,
          dedupeKey,
        });
      },
      onError: (error, context) => {
        brokerLog.warn({ err: error, ...context }, "morning start failed");
      },
    });
    morningTimer = setInterval(() => {
      void morning.tick(Date.now());
    }, 60_000);
    morningTimer.unref();
  }

  let tokenLifecycle: { close(): Promise<void> } | undefined;
  if (
    config.BROKER_MODE === "live" &&
    config.FYERS_APP_ID &&
    config.FYERS_APP_SECRET
  ) {
    tokenLifecycle = await startTokenLifecycleJobs({
      redis,
      brokerTokens,
      logger,
      fyersAppId: config.FYERS_APP_ID,
      fyersAppSecret: config.FYERS_APP_SECRET,
    });
  }

  // --- Readiness probes (plan/23 §4) ---
  const readinessChecks: DependencyCheck[] = [
    {
      name: "mongo",
      probe: async () => {
        await mongo.db.command({ ping: 1 });
        return true;
      },
    },
    {
      name: "redis",
      probe: async () => {
        await redis.client.ping(); // resolves "PONG" or throws → down
        return true;
      },
    },
  ];

  // --- Auth (plan/21) + control-plane routes (plan/05 §4.1) ---
  // Sessions + login throttle live in Redis; the guard hook must be registered
  // before the routes it protects, so it runs on them. Cookies are Secure only
  // in production (dev serves plain HTTP).
  const sessions = new SessionStore(
    redisSessionKV(redis.client),
    SESSION_IDLE_TTL_SECONDS,
    SESSION_ABSOLUTE_MAX_SECONDS,
  );
  const rateLimiter = new LoginRateLimiter(
    redisRateLimitKV(redis.client),
    LOGIN_RATE_LIMIT,
  );
  const secureCookies = config.NODE_ENV === "production";
  // A dashboard on a different registrable domain never receives a
  // SameSite=Lax cookie, so the session would silently never arrive and every
  // authenticated request would 401 (see auth/same-site.ts).
  const crossSiteCookies = isCrossSite(
    config.DASHBOARD_ORIGIN,
    config.PUBLIC_API_ORIGIN,
  );
  if (crossSiteCookies) {
    log.warn(
      { dashboardOrigin: config.DASHBOARD_ORIGIN },
      "dashboard is a different site than the API: session cookies use " +
        "SameSite=None, forfeiting the CSRF protection of plan/21 §3",
    );
  }

  const server = buildServer({ logger, readinessChecks });
  // CORS with credentials so the dashboard (a separate origin in dev; same
  // origin behind the reverse proxy in prod, plan/22 §2) can send the session
  // cookie. Exactly one origin is allowed — never `*` with credentials.
  await server.register(cors, corsOptions(config.DASHBOARD_ORIGIN));
  registerAuthGuard(server, {
    sessions,
    users,
    secureCookies,
    crossSiteCookies,
  });
  registerAuthRoutes(server, {
    users,
    sessions,
    rateLimiter,
    secureCookies,
    crossSiteCookies,
  });
  // Registered in BOTH modes, not just live. Paper trading executes on the
  // simulator but takes its prices from the real FYERS feed (plan/19 §2), and
  // that feed needs an access token — which only this OAuth round trip can
  // produce. Gating these routes on live mode left paper mode unable to obtain
  // the token it depends on: the feed then fails closed and silently, and the
  // system looks alive while no market data ever arrives.
  if (
    config.FYERS_APP_ID &&
    config.FYERS_APP_SECRET &&
    config.FYERS_REDIRECT_URL
  ) {
    registerFyersAuthRoutes(server, {
      fyersAppId: config.FYERS_APP_ID,
      fyersAppSecret: config.FYERS_APP_SECRET,
      fyersRedirectUrl: config.FYERS_REDIRECT_URL,
      dashboardOrigin: config.DASHBOARD_ORIGIN,
      brokerTokens,
      // Reconnect the feed with the token that was just stored. The daily
      // expiry makes this the normal morning path, and without it the button
      // would store a valid token while the feed stayed down until a restart.
      onTokenStored: async () => {
        brokerLog.info("fresh FYERS token stored — reconnecting the feed");
        await broker.connect();
      },
    });
  }
  // --- Broker webhooks (plan/19 §4) ---
  // FYERS posts order/trade callbacks here. The handler does not touch the
  // engines directly: it parks the delivery in Redis and returns. A webhook is
  // fire-and-forget from the broker's side — there is no redelivery — so the
  // only thing that must happen inside the request is durable persistence.
  // Consumers drain the inbox at their own pace and stay idempotent
  // (plan/09 §5), which also means a slow pipeline can never make the broker
  // time out and disable the webhook.
  registerFyersWebhookRoutes(server, {
    secret: config.FYERS_WEBHOOK_SECRET,
    deliver: async (event) => {
      const record = JSON.stringify(event);
      const inbox = webhookInboxKey("fyers");
      // One round trip: the list is the record, the publish is a nudge for
      // consumers already listening (plan/08 §3). LTRIM caps the backlog so a
      // stalled consumer degrades to lost history, never to a full Redis.
      await redis.client
        .multi()
        .lpush(inbox, record)
        .ltrim(inbox, 0, WEBHOOK_INBOX_MAX - 1)
        .publish(webhookChannel("fyers"), record)
        .exec();
    },
  });

  registerControlPlane(server, {
    db: mongo.db,
    runtime,
    verifyStepUp: createStepUpVerifier(users),
    // Null unless a FYERS broker exists AND was configured to fetch history
    // (design D1). POST /backfill refuses on null rather than running to
    // completion and reporting that it stored nothing — a paper or scripted
    // deployment has no history to fetch, and saying so beats an empty
    // success. The page size is §3.1 Q1 and has no default, so a deployment
    // that has not set it has no history capability, deliberately.
    historyProvider:
      fyersBroker !== null && fyersBroker.supportsHistory ? fyersBroker : null,
    // A trade card's live Greeks (PLAN.md 14.29) read the feed's latest prices.
    readPrice: (symbol) => liveState.prices.get(symbol) ?? null,
  });

  // The operator's way to the separate research service (design §6.1 D16).
  // A relay only: no research code and no research database in this process.
  // Unconfigured, its routes answer 503 and nothing else changes.
  registerResearchRelay(server, {
    research:
      config.RESEARCH_API_URL !== undefined &&
      config.RESEARCH_API_TOKEN !== undefined
        ? { url: config.RESEARCH_API_URL, token: config.RESEARCH_API_TOKEN }
        : null,
    // Today's candles for live predictions (PLAN.md 17.22): read here, from
    // this deployment's own store, and sent; nothing else crosses.
    candles: (symbol, from, to) =>
      new CandlesRepository(mongo.db).findRange(symbol, "5m", from, to),
  });

  // The Lessons page (PLAN.md 14.28): judged lessons from the research
  // service, applied to paper by the operator behind step-up.
  registerLessonRoutes(server, {
    db: mongo.db,
    verifyStepUp: createStepUpVerifier(users),
    research:
      config.RESEARCH_API_URL !== undefined &&
      config.RESEARCH_API_TOKEN !== undefined
        ? { url: config.RESEARCH_API_URL, token: config.RESEARCH_API_TOKEN }
        : null,
  });

  // --- Realtime bridge (plan/10): push live state to the dashboard ---
  // Attaches Socket.IO to the same HTTP server, authenticates the handshake
  // with the same sessions, and forwards the engine bus outward. A leaf: it
  // only consumes events (plan/02 §11), so a stuck dashboard can't touch the
  // pipeline. It becomes the owner of the shared HTTP server's close.
  const bridge = await createRealtimeBridge({
    httpServer: server.server,
    bus: runtime.bus,
    sessions,
    users,
    logger,
    corsOrigin: config.DASHBOARD_ORIGIN,
  });

  return {
    config,
    logger,
    redis,
    mongo,
    server,
    runtime,
    async shutdown() {
      // Reverse order; each step best-effort so one failure can't strand
      // the rest (plan/22 §4). (In-flight broker drain lands with the live
      // feed in Phase 3.)
      const shutdownLog = componentLogger(logger, "api.shutdown");
      clearInterval(sessionTimer);
      clearInterval(equityTimer);
      if (dailyTimer !== undefined) clearInterval(dailyTimer);
      if (morningTimer !== undefined) clearInterval(morningTimer);
      stopMeter?.();
      shutdownLog.info("closing realtime bridge + http server");
      // The bridge owns the shared HTTP server's close (io.close closes it too),
      // so this stands in for server.close() — calling both would double-close.
      await bridge.close().catch((err: unknown) => {
        shutdownLog.error({ err }, "error closing realtime bridge");
      });
      if (tokenLifecycle) {
        shutdownLog.info("closing token lifecycle jobs");
        await tokenLifecycle.close().catch((err: unknown) => {
          shutdownLog.error({ err }, "error closing token lifecycle");
        });
      }
      shutdownLog.info("closing engine runtime");
      await runtime.shutdown().catch((err: unknown) => {
        shutdownLog.error({ err }, "error closing runtime");
      });
      shutdownLog.info("closing redis");
      await redis.quit();
      shutdownLog.info("closing mongo");
      await mongo.close().catch((err: unknown) => {
        shutdownLog.error({ err }, "error closing mongo");
      });
    },
  };
}
