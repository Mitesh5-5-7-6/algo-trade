import { Worker } from "node:worker_threads";
import {
  istDateKey,
  isTradingDayIST,
  type Candle,
  type LivePredictions,
} from "@neelkanth/core";
import { closedBars } from "../odds/blind-walk.js";
import { buildPool, type SessionPool } from "../odds/pool.js";
import { predictLive, prepareLive, type LiveModels } from "./live.js";

/** What a day's models are fitted from: the stored sessions before `date`. */
export interface PrepareRequest {
  symbol: string;
  date: string;
  candles: Candle[];
}

/**
 * Today cannot be predicted, said in words the operator can act on: not a
 * trading day, or a day missing from the stored sessions (17.22 D4). Its own
 * class, as `OddsRefusal` is, so the route can tell it from a failure.
 */
export class LiveRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LiveRefusal";
  }
}

export interface LiveServiceDeps {
  /** The stored 5-minute candles of a symbol before an IST date. */
  history: (symbol: string, date: string) => Promise<Candle[]>;
  now: () => number;
  calendar: {
    holidays: ReadonlySet<string>;
    specialSessions: ReadonlySet<string>;
  };
  /**
   * The trading day before an IST date. Passed in by the research service,
   * the one place outside the scanner allowed to reach it (18.6 D2).
   */
  dayBefore: (date: string) => string;
  /** Fits a day's models off this thread: `prepareInWorker` in the service. */
  prepare: (request: PrepareRequest) => Promise<LiveModels>;
}

/** How long the stored sessions are trusted before they are read again. */
const HISTORY_CHECK_MS = 10 * 60_000;
/** How long a failed fit is reported before it is tried again. */
const RETRY_AFTER_MS = 5 * 60_000;
/** How long a refusal stands before the stored sessions are read again. */
const REFUSAL_MS = 2 * 60_000;

interface Prepared {
  date: string;
  /** The stored sessions, by their count and last bar. */
  history: string;
  checkedAt: number;
  pool: SessionPool;
  since: number;
  models: LiveModels | null;
  error: { at: number; message: string } | null;
  answer: { bars: string; value: LivePredictions } | null;
}

/**
 * Today's predictions for the Charts page (PLAN.md 17.22). Each index's
 * models are fitted once a day, apart (D3), and fitted again only when the
 * stored sessions change; until they are ready the answer is PREPARING. An
 * answer is kept until a candle closes or changes.
 */
export class LivePredictionService {
  private readonly bySymbol = new Map<string, Prepared>();
  private readonly refused = new Map<
    string,
    { date: string; at: number; message: string }
  >();

  constructor(private readonly deps: LiveServiceDeps) {}

  async today(
    symbol: string,
    stored: readonly Candle[],
  ): Promise<LivePredictions> {
    const now = this.deps.now();
    const date = istDateKey(now);
    const { holidays, specialSessions } = this.deps.calendar;
    if (!isTradingDayIST(date, holidays, specialSessions))
      throw new LiveRefusal(
        `${date} is not a trading day: there is nothing to predict today`,
      );

    const entry = await this.prepared(symbol, date, now);
    if (entry.models === null) {
      if (entry.error === null)
        return { status: "PREPARING", symbol, date, since: entry.since };
      throw new Error(
        `today's models for ${symbol} could not be fitted: ${entry.error.message}`,
      );
    }

    const own = stored.filter(
      (b) => b.symbol === symbol && b.interval === "5m",
    );
    const bars = closedBars(own, now)
      .closed.map(
        (b) =>
          `${String(b.ts)},${String(b.open)},${String(b.high)},${String(b.low)},${String(b.close)}`,
      )
      .join(";");
    if (entry.answer?.bars === bars) return entry.answer.value;
    const value = predictLive(entry.models, entry.pool, own, now);
    entry.answer = { bars, value };
    return value;
  }

  /** The day's entry, fitted or being fitted; the history checked now and then. */
  private async prepared(
    symbol: string,
    date: string,
    now: number,
  ): Promise<Prepared> {
    const refusal = this.refused.get(symbol);
    if (
      refusal !== undefined &&
      refusal.date === date &&
      now - refusal.at < REFUSAL_MS
    )
      throw new LiveRefusal(refusal.message);
    try {
      return await this.check(symbol, date, now);
    } catch (error) {
      if (error instanceof LiveRefusal)
        this.refused.set(symbol, { date, at: now, message: error.message });
      throw error;
    }
  }

  private async check(
    symbol: string,
    date: string,
    now: number,
  ): Promise<Prepared> {
    const known = this.bySymbol.get(symbol);
    const failedLongAgo =
      known?.error !== null &&
      known?.error !== undefined &&
      now - known.error.at > RETRY_AFTER_MS;
    if (
      known !== undefined &&
      known.date === date &&
      now - known.checkedAt < HISTORY_CHECK_MS &&
      !failedLongAgo
    )
      return known;

    const candles = (await this.deps.history(symbol, date)).filter(
      (b) => b.symbol === symbol && b.interval === "5m",
    );
    const history = `${String(candles.length)}|${String(candles.at(-1)?.ts ?? 0)}`;
    if (
      known !== undefined &&
      known.date === date &&
      known.history === history &&
      !failedLongAgo
    ) {
      known.checkedAt = now;
      return known;
    }

    const pool = buildPool(candles, { planDate: date });
    const last = pool.sessions.at(-1)?.date;
    const yesterday = this.deps.dayBefore(date);
    if (last === undefined)
      throw new LiveRefusal(
        `no full 5-minute session of ${symbol} is stored before ${date}`,
      );
    if (last < yesterday)
      throw new LiveRefusal(
        `the stored sessions of ${symbol} end on ${last}, and ${yesterday} is missing: run the day's backfill first, since a prediction without it would read the wrong yesterday`,
      );

    const entry: Prepared = {
      date,
      history,
      checkedAt: now,
      pool,
      since: now,
      models: null,
      error: null,
      answer: null,
    };
    this.bySymbol.set(symbol, entry);
    // Not awaited: the request answers PREPARING while the worker fits.
    this.deps.prepare({ symbol, date, candles }).then(
      (models) => {
        if (this.bySymbol.get(symbol) === entry) entry.models = models;
      },
      (error: unknown) => {
        if (this.bySymbol.get(symbol) === entry)
          entry.error = {
            at: this.deps.now(),
            message: error instanceof Error ? error.message : String(error),
          };
      },
    );
    return entry;
  }
}

/** In this thread: for tests, and for a CLI that has nothing else to do. */
export const prepareHere = async (
  request: PrepareRequest,
): Promise<LiveModels> =>
  Promise.resolve(
    prepareLive(
      buildPool(request.candles, { planDate: request.date }),
      request.symbol,
      request.date,
    ),
  );

/**
 * In a worker thread of the built service (D3): half a minute of fitting
 * that the odds and the health check go on answering through. The worker
 * ends when it has answered.
 */
export function prepareInWorker(
  request: PrepareRequest,
  timeoutMs = 5 * 60_000,
): Promise<LiveModels> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./live-worker.js", import.meta.url), {
      workerData: request,
    });
    let settled = false;
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      finish();
    };
    const timer = setTimeout(() => {
      settle(() => {
        reject(
          new Error(
            `fitting took longer than ${String(timeoutMs / 1000)} s and was stopped`,
          ),
        );
      });
    }, timeoutMs);
    worker.once("message", (models: unknown) => {
      settle(() => {
        resolve(models as LiveModels);
      });
    });
    worker.once("error", (error) => {
      settle(() => {
        reject(error);
      });
    });
    worker.once("exit", (code) => {
      settle(() => {
        reject(new Error(`the fitting worker stopped (exit ${String(code)})`));
      });
    });
  });
}
