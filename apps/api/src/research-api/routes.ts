import { createHash, timingSafeEqual } from "node:crypto";
import type { Db } from "mongodb";
import { z } from "zod";
import {
  istDateKey,
  istDayStart,
  isTradingDayIST,
  type FailingFeed,
} from "@neelkanth/core";
import {
  DEFAULT_GLOBAL_SETTINGS,
  MarketEventsRepository,
  NewsItemsRepository,
} from "@neelkanth/db";
import { dayContextFor } from "./news/day-context.js";
import { marketView } from "./news/market-view.js";
import { readWindowStart } from "./news/morning-read.js";
import {
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from "../errors.js";
import { OddsRefusal } from "../odds/refusal.js";
import {
  loadCandlesBefore,
  setupOddsFromStore,
  storedCoverage,
} from "../odds/store.js";
import { buildCheckpointOdds } from "../odds/checkpoint-odds.js";
import type { CheckpointOddsTable } from "@neelkanth/core";
import { predictionDay, predictionReport } from "../prediction/record.js";
import {
  LivePredictionService,
  LiveRefusal,
  prepareInWorker,
  type PrepareRequest,
} from "../prediction/live-service.js";
import type { LiveModels } from "../prediction/live.js";

/** History the three-part target's odds are built from (PLAN.md 14.17). */
const CHECKPOINT_DAYS = 180;
const CHECKPOINT_INDICES = ["NSE:NIFTY50-INDEX", "NSE:NIFTYBANK-INDEX"];
import {
  loadTradingCalendar,
  type TradingCalendar,
} from "../scanner/calendar.js";
import { previousTradingDay } from "../scanner/scan.js";
import { fetchSymbolFiles, scanFromStore } from "../scanner/store.js";
import type { ApiServer } from "../server.js";

export interface ResearchRoutesDeps {
  /** The research database — the only one this service ever holds. */
  db: Db;
  /** The shared secret a caller must present as a bearer token. */
  token: string;
  now: () => number;
  /**
   * The broker's public symbol files, for the scan's universe. Fetched from
   * the broker when omitted; injected for tests.
   */
  symbolFiles?: () => Promise<{ fo: string; cm: string }>;
  /** Defaults to the shared NSE calendar file. */
  calendar?: TradingCalendar;
  /**
   * The feeds with no answer for over 30 minutes (PLAN.md 20.12), named on
   * the News page; none when omitted.
   */
  failingFeeds?: (now: number) => FailingFeed[];
  /**
   * Fits a day's live models (PLAN.md 17.22 D3): in a worker thread when
   * omitted, in the test's own thread when injected.
   */
  prepareLive?: (request: PrepareRequest) => Promise<LiveModels>;
}

/**
 * One plan, as the dashboard sends it (design §6.1 D12, D16). Bounded here,
 * at the boundary: a request cannot ask for a million replays, and an
 * unknown field is refused rather than ignored.
 */
const OddsBody = z
  .object({
    symbol: z.string().min(1),
    side: z.enum(["LONG", "SHORT"]),
    entry: z.number().positive(),
    stop: z.number().positive(),
    target: z.number().positive(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "an IST date, YYYY-MM-DD"),
    time: z.string().regex(/^\d{2}:\d{2}$/, "an IST time, HH:MM"),
    rule: z
      .object({
        type: z.string().min(1),
        params: z.record(z.string(), z.unknown()).default({}),
      })
      .strict()
      .optional(),
    indexSymbols: z.array(z.string().min(1)).max(10).default([]),
    replays: z.number().int().min(100).max(50_000).default(10_000),
    seed: z.number().int().min(0).default(0),
    window: z.number().int().min(0).max(12).default(1),
    poolSessions: z.number().int().min(1).optional(),
    capital: z.number().positive().default(1_000_000),
    /** Keep the run beside the other experiments. Default: keep nothing. */
    save: z.boolean().default(false),
  })
  .strict();

/** A pre-open scan, as the dashboard asks for it (design §7.1 D8). */
const ScanBody = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "an IST date, YYYY-MM-DD"),
    minDaysToExpiry: z.number().int().min(0).max(30).default(2),
    /** Keep the run beside the other experiments. Default: keep nothing. */
    save: z.boolean().default(false),
  })
  .strict();

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** `GET /day-context?date=` — an IST date; today when omitted. */
const DayContextQuery = z
  .object({
    date: z.string().regex(DATE_KEY, "an IST date, YYYY-MM-DD").optional(),
  })
  .strict();

/** `GET /predictions?symbol=` and `GET /predictions/day?symbol=&date=` (17.20). */
const PredictionsQuery = z.object({ symbol: z.string().min(1) }).strict();
const PredictionDayQuery = PredictionsQuery.extend({
  date: z.string().regex(DATE_KEY, "an IST date, YYYY-MM-DD"),
}).strict();

/**
 * `POST /predictions/live` (17.22): today's stored 5-minute candles, as the
 * trading API holds them (D2). A session has 75; a few more are allowed for
 * a bar stored twice, and no more.
 */
const LivePredictionsBody = z
  .object({
    symbol: z.string().min(1),
    bars: z
      .array(
        z
          .object({
            ts: z.number().int().nonnegative(),
            open: z.number().positive(),
            high: z.number().positive(),
            low: z.number().positive(),
            close: z.number().positive(),
            ingestedAt: z.number().int().nonnegative().optional(),
          })
          .strict(),
      )
      .max(90),
  })
  .strict();

/** An IST date, or an instant in epoch ms. */
const DateOrInstant = z.union([
  z.string().regex(DATE_KEY),
  z.string().regex(/^\d{1,15}$/),
]);

/** `GET /events?from=&to=` — IST dates, both included (PLAN.md 20.12). */
const EventsQuery = z
  .object({
    from: z.string().regex(DATE_KEY, "an IST date, YYYY-MM-DD").optional(),
    to: z.string().regex(DATE_KEY, "an IST date, YYYY-MM-DD").optional(),
  })
  .strict();

/** The Upcoming list's default span, and the longest one asked for. */
const EVENTS_DEFAULT_DAYS = 30;
const EVENTS_MAX_DAYS = 92;
const DAY_MS = 86_400_000;

/** The most headlines the market view reads from its window. */
const MARKET_VIEW_LOAD = 5_000;

/**
 * `GET /news?symbol=&from=&to=&limit=` — newest first, 200 at most (50 when
 * not asked); with `view=market`, the News page's market-moving view of a
 * window instead (PLAN.md 20.12).
 */
const NewsQuery = z
  .object({
    view: z.literal("market").optional(),
    symbol: z.string().min(1).optional(),
    from: DateOrInstant.optional(),
    to: DateOrInstant.optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  })
  .strict();

/**
 * A query bound as epoch ms: an instant as given; an IST date as its start
 * (`from`) or the end of the day, inclusive (`to`).
 */
function instantOf(value: string, endOfDay: boolean): number {
  if (!DATE_KEY.test(value)) return Number(value);
  return istDayStart(value) + (endOfDay ? 86_400_000 : 0);
}

function parse<T>(
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  input: unknown,
): T {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new ValidationError(
      result.error.issues
        .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
        .join("; "),
    );
  return result.data;
}

const digest = (value: string): Buffer =>
  createHash("sha256").update(value).digest();

/**
 * The research service's HTTP surface (design §6.1 D16): setup odds over the
 * research database, for the trading API to relay to on the operator's behalf.
 *
 * It holds one database handle and no broker, no Redis and no trading
 * repository, so nothing reachable from here can place an order or change a
 * position. Every route but the health probes needs the shared secret.
 */
export function registerResearchRoutes(
  app: ApiServer,
  deps: ResearchRoutesDeps,
): void {
  const expected = digest(`Bearer ${deps.token}`);

  app.addHook("onRequest", (request, _reply, done) => {
    if (request.url.startsWith("/health/")) {
      done();
      return;
    }
    // Compared as digests, in constant time: neither the token's length nor
    // how much of it matched is told by how long the answer takes.
    const given = digest(request.headers.authorization ?? "");
    done(
      timingSafeEqual(given, expected)
        ? undefined
        : new UnauthorizedError("a valid bearer token is required"),
    );
  });

  /** What the store holds, so a plan can be made for a symbol and date it covers. */
  app.get("/odds/coverage", () => storedCoverage(deps.db, "5m"));

  // The three-part target's odds table (PLAN.md 14.17): built from the last
  // CHECKPOINT_DAYS of stored index bars, kept for the IST day it was built
  // on. The trading process fetches it at boot and each morning and decides
  // from memory; it never waits on this service mid-trade (D16).
  let checkpointCache: { day: string; table: CheckpointOddsTable } | null =
    null;
  app.get("/checkpoint-odds", async () => {
    const day = istDateKey(deps.now());
    if (checkpointCache?.day !== day) {
      const fromTs = deps.now() - CHECKPOINT_DAYS * 86_400_000;
      const bars = await loadCandlesBefore(
        deps.db,
        CHECKPOINT_INDICES,
        "5m",
        day,
        fromTs,
      );
      checkpointCache = { day, table: buildCheckpointOdds(bars, deps.now()) };
    }
    return checkpointCache.table;
  });

  app.post("/odds", async (request) => {
    const body = parse(OddsBody, request.body);
    const createdAt = deps.now();
    const experimentId = `odds_${String(createdAt)}`;
    try {
      const { run, saved } = await setupOddsFromStore(deps.db, {
        plan: {
          symbol: body.symbol,
          side: body.side,
          entry: body.entry,
          stop: body.stop,
          target: body.target,
          date: body.date,
          time: body.time,
        },
        indexSymbols: body.indexSymbols,
        interval: "5m",
        resampling: {
          replays: body.replays,
          seed: body.seed,
          window: body.window,
        },
        ...(body.poolSessions === undefined
          ? {}
          : { lookbackSessions: body.poolSessions }),
        ...(body.rule === undefined ? {} : { rule: body.rule }),
        hours: DEFAULT_GLOBAL_SETTINGS.marketHours,
        allocatedCapital: body.capital,
        limits: DEFAULT_GLOBAL_SETTINGS.globalRiskLimits,
        experimentId,
        createdAt,
        save: body.save,
      });
      return {
        experimentId: saved ? experimentId : null,
        saved,
        fingerprint: run.fingerprint,
        manifest: run.manifest,
        result: run.result,
      };
    } catch (error) {
      // A plan the odds cannot be computed for is the request's fault, and
      // its words are for the operator. Anything else is ours, and opaque.
      if (error instanceof OddsRefusal)
        throw new ValidationError(error.message);
      throw error;
    }
  });

  const calendar = deps.calendar ?? loadTradingCalendar();
  const symbolFiles = deps.symbolFiles ?? cachedSymbolFiles(deps.now);

  /** The daily bars the scan can judge on, per symbol. */
  app.get("/scan/coverage", () => storedCoverage(deps.db, "1d"));

  // What the day holds (operator decision 2026-11-28): the calendar, the US
  // overnight move and the morning read, built on demand when the date has
  // no context yet. The trading process reads it as context only.
  app.get("/day-context", async (request) => {
    const query = parse(DayContextQuery, request.query);
    return dayContextFor(
      deps.db,
      query.date ?? istDateKey(deps.now()),
      deps.now(),
    );
  });

  // The scheduled events of a date range (PLAN.md 20.12): today and the
  // next 30 days when not asked, at most 92 days, by date then time.
  app.get("/events", async (request) => {
    const query = parse(EventsQuery, request.query);
    const from = query.from ?? istDateKey(deps.now());
    const to =
      query.to ?? istDateKey(istDayStart(from) + EVENTS_DEFAULT_DAYS * DAY_MS);
    const days = (istDayStart(to) - istDayStart(from)) / DAY_MS;
    if (days < 0) throw new ValidationError(`from ${from} is after to ${to}`);
    if (days > EVENTS_MAX_DAYS)
      throw new ValidationError(
        `${String(days)} days asked for; at most ${String(EVENTS_MAX_DAYS)}`,
      );
    return new MarketEventsRepository(deps.db).between(from, to);
  });

  // The headlines kept, newest first: by heavyweight and window. With
  // view=market, the News page's view (PLAN.md 20.12): the window's
  // market-moving headlines, one row per story, and how much was left out —
  // from the previous weekday's 15:30 to now when not asked.
  app.get("/news", async (request) => {
    const query = parse(NewsQuery, request.query);
    const from =
      query.from === undefined ? undefined : instantOf(query.from, false);
    const to = query.to === undefined ? undefined : instantOf(query.to, true);
    const news = new NewsItemsRepository(deps.db);
    if (query.view === "market") {
      if (query.symbol !== undefined || query.limit !== undefined)
        throw new ValidationError(
          "the market view reads a whole window: no symbol or limit",
        );
      const now = deps.now();
      const window = {
        from: from ?? readWindowStart(istDateKey(now)),
        to: to ?? now + 1,
      };
      const items = await news.find({ ...window, limit: MARKET_VIEW_LOAD });
      return marketView(items, window, deps.failingFeeds?.(now) ?? []);
    }
    return news.find({
      ...(query.symbol === undefined ? {} : { symbol: query.symbol }),
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
      limit: query.limit ?? 50,
    });
  });

  // Finished days' predicted candles (PLAN.md 17.20), as kept by
  // `predict.mts record`: read only, and no model is fitted here.
  app.get("/predictions", (request) =>
    predictionReport(deps.db, parse(PredictionsQuery, request.query).symbol),
  );
  app.get("/predictions/day", async (request) => {
    const { symbol, date } = parse(PredictionDayQuery, request.query);
    const day = await predictionDay(deps.db, symbol, date);
    if (day === null)
      throw new NotFoundError(`no predictions are kept for ${date}`, {
        symbol,
        date,
      });
    return day;
  });

  // Today as it runs (PLAN.md 17.22): the candles come with the request, from
  // the trading API; the models are fitted once a day, off this thread.
  const live = new LivePredictionService({
    history: (symbol, date) => loadCandlesBefore(deps.db, [symbol], "5m", date),
    now: deps.now,
    calendar,
    dayBefore: (date) =>
      previousTradingDay(date, calendar.holidays, calendar.specialSessions),
    prepare: deps.prepareLive ?? ((request) => prepareInWorker(request)),
  });
  app.post("/predictions/live", async (request) => {
    const { symbol, bars } = parse(LivePredictionsBody, request.body);
    try {
      return await live.today(
        symbol,
        bars.map((b) => ({
          ...b,
          symbol,
          interval: "5m" as const,
          volume: 0,
          volumeAvailable: false,
          source: "LIVE_TICK" as const,
        })),
      );
    } catch (error) {
      if (error instanceof LiveRefusal)
        throw new ValidationError(error.message);
      throw error;
    }
  });

  app.post("/scan", async (request) => {
    const body = parse(ScanBody, request.body);
    if (
      !isTradingDayIST(body.date, calendar.holidays, calendar.specialSessions)
    )
      throw new ValidationError(
        `${body.date} is not a trading day: a pre-open scan is for a day the exchange opens`,
      );
    const createdAt = deps.now();
    const experimentId = `scan_${String(createdAt)}`;
    const { run, manifest, saved } = await scanFromStore(deps.db, {
      scanDate: body.date,
      files: await symbolFiles(),
      minDaysToExpiry: body.minDaysToExpiry,
      holidays: calendar.holidays,
      specialSessions: calendar.specialSessions,
      experimentId,
      createdAt,
      save: body.save,
    });
    return {
      experimentId: saved ? experimentId : null,
      saved,
      fingerprint: run.fingerprint,
      manifest,
      result: run.result,
    };
  });
}

/**
 * The symbol files, fetched once per IST day. They are some 19 MB together
 * and the broker republishes them daily, so a second scan the same day reuses
 * the first one's copy rather than downloading them again.
 */
function cachedSymbolFiles(
  now: () => number,
): () => Promise<{ fo: string; cm: string }> {
  let cached: {
    day: string;
    files: Promise<{ fo: string; cm: string }>;
  } | null = null;
  return () => {
    const day = istDateKey(now());
    if (cached?.day !== day) {
      const files = fetchSymbolFiles();
      // A failed fetch is not kept: the next scan tries again.
      files.catch(() => {
        cached = null;
      });
      cached = { day, files };
    }
    return cached.files;
  };
}
