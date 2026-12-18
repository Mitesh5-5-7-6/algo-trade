import type {
  AppliedLesson,
  ChartAnalysis,
  Lesson,
  LivePredictions,
  MarketEvent,
  MarketNewsView,
  Order,
  Position,
  PredictionDay,
  PredictionReport,
  PreMarketCheck,
  StraddleDay,
  StrategyConfig,
} from "@neelkanth/core";

/** What an applied lesson has done in paper since it was applied (PLAN.md 14.28). */
export interface LessonForward {
  judged: number;
  blocked: number;
  passed: number;
  traded: number;
  closed: number;
  wins: number;
  netPnl: number;
}
export interface LessonsResponse {
  lessons: Lesson[];
  researchError: string | null;
  applied: Array<AppliedLesson & { forward: LessonForward }>;
}
import { API_BASE } from "./config";
import type { ActivityEntry } from "./data";
import type { OddsCoverage, OddsRequest, OddsResponse } from "./odds";
import type { ScanCoverage, ScanRequest, ScanResponse } from "./scan";
import type { LiveTradeCard } from "./trade-card";
import type { RiskGuardsReport } from "./risk-guards";

/**
 * The REST half of the two data channels (plan/06 §5): request/response for
 * config, history, and control actions — the operator needs a confirmed result.
 * Live state arrives over the socket instead. Every call sends the session
 * cookie (`credentials: "include"`); a non-2xx becomes a typed {@link ApiError}
 * so callers can branch on 401 (→ login) vs the rest.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Machine-readable code from the error envelope (plan/05 §5). */
    readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** True when the server demands password re-entry (plan/21 §5). */
export function isStepUpRequired(error: unknown): boolean {
  return error instanceof ApiError && error.code === "STEP_UP_REQUIRED";
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  // `content-type: application/json` is set only when there IS a body.
  // Declaring a JSON body and sending none makes Fastify reject the request
  // outright (FST_ERR_CTP_EMPTY_JSON_BODY) — which is what broke every
  // bodyless POST: pause, kill, logout, and strategy enable/disable.
  // `Headers` rather than object spread: `HeadersInit` may be an array of
  // pairs or a Headers instance, and spreading either yields nonsense.
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && init.body !== null) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    ...init,
    headers,
  });
  if (!response.ok) {
    let message = response.statusText;
    let code: string | undefined;
    try {
      const body = (await response.json()) as {
        error?: { code?: string; message?: string };
      };
      message = body.error?.message ?? message;
      code = body.error?.code;
    } catch {
      // non-JSON body — keep the status text
    }
    throw new ApiError(response.status, message, code);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** The `/pnl` read model (plan/05 §4.1). */
export interface PnlSummary {
  realizedPnl: number;
  unrealizedPnl: number;
}

export interface OrderDateRange {
  from: string;
  to: string;
}

/** The `/strategies/stats` read model — per-strategy day stats (plan/06 §4). */
export interface StrategyDayStats {
  strategyId: string;
  dayRealizedPnl: number;
  /** BUY/SELL verdicts only — zero on any quiet day. */
  signalsToday: number;
  /**
   * Every verdict including HOLD: proof the strategy is actually evaluating.
   * Optional so an older API build degrades to hiding it rather than showing
   * a fabricated zero.
   */
  evaluationsToday?: number;
}

/** One `/pnl/curve` sample — the intraday day-curve point (plan/06 §4). */
export interface EquityPoint {
  ts: number;
  realizedPnl: number;
  unrealizedPnl: number;
}

/** The `/settings` document the operator tunes (plan/07 `settings`). */
export interface LiveSettings {
  capitalAllocation: number;
  tradingEnabled: boolean;
  globalRiskLimits: {
    maxDailyLoss: number;
    maxPositionSize: number;
    maxCapitalPerTrade: number;
    maxOpenPositions: number;
    maxExposure: number;
    /**
     * Fraction of capital risked per trade — the input to position sizing.
     *
     * Optional here because settings rows written before the field existed
     * omit it; the API fills the schema default on read.
     */
    riskPerTrade?: number;

    /**
     * F&O limits. Derivatives are sized in LOTS, not shares, so they carry
     * their own budget rather than borrowing the equity one.
     *
     * All optional: an unset field falls back to its equity counterpart on the
     * server, which means "not configured" is never looser than today's
     * limits. `fnoRiskPerTrade` in particular has no widened default — if one
     * lot risks more than the equity budget allows, the honest answer is that
     * the trade does not fit, not a budget quietly grown until it does.
     */
    fnoRiskPerTrade?: number;
    fnoMaxLotsPerTrade?: number;
    fnoMaxCapitalPerTrade?: number;
    fnoMaxExposure?: number;
    fnoMaxOpenPositions?: number;
  };
  marketHours: { open: string; close: string; squareOff: string };
}

/** The `/control/status` snapshot (plan/05 §4.1). */
export interface ControlStatus {
  tradingEnabled: boolean;
  session: { phase: string; minutesSinceOpen: number };
  openPositions: number;
  /** Market-data feed health (plan/19 §4). Optional: an older API omits it. */
  broker?: {
    state: "connected" | "connecting" | "disconnected";
    connected: boolean;
    since?: number;
    /** Connected, but no tick for this long while the market is open. */
    silentSeconds?: number;
    /** Why it is down, when the server can say — see BrokerConnection.detail. */
    detail?: string;
  };
}

/** POST /strategies body — the create form's shape. */
export interface CreateStrategyBody {
  type: string;
  name: string;
  params: Record<string, unknown>;
  symbols: string[];
  enabled: boolean;
}

/** PATCH /strategies/:id body — only the fields being changed. */
export interface UpdateStrategyBody {
  name?: string;
  params?: Record<string, unknown>;
  symbols?: string[];
}

/**
 * PATCH /settings body. `stepUpPassword` rides along when the server demands
 * re-auth — loosening a limit or changing capital (plan/21 §5).
 */
export interface UpdateSettingsBody {
  capitalAllocation?: number;
  globalRiskLimits?: LiveSettings["globalRiskLimits"];
  stepUpPassword?: string;
}

export const api = {
  login: (email: string, password: string, totpToken?: string) =>
    apiFetch<
      | { userId: string; email: string; role: string }
      | { error: string; requiresTotp: boolean }
    >("/auth/login", {
      method: "POST",
      body: JSON.stringify({
        email,
        password,
        ...(totpToken ? { totpToken } : {}),
      }),
    }),
  loginRaw: async (email: string, password: string, totpToken?: string) => {
    const response = await fetch(`${API_BASE}/auth/login`, {
      credentials: "include",
      headers: { "content-type": "application/json" },
      method: "POST",
      body: JSON.stringify({
        email,
        password,
        ...(totpToken ? { totpToken } : {}),
      }),
    });
    const data = (await response.json()) as Record<string, unknown>;
    return { status: response.status, data };
  },
  logout: () => apiFetch<{ ok: boolean }>("/auth/logout", { method: "POST" }),

  positions: () => apiFetch<Position[]>("/positions"),
  orders: (range?: OrderDateRange) =>
    apiFetch<Order[]>(
      range
        ? `/orders?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`
        : "/orders",
    ),
  activity: () => apiFetch<ActivityEntry[]>("/activity"),
  strategies: () => apiFetch<StrategyConfig[]>("/strategies"),
  strategyStats: () => apiFetch<StrategyDayStats[]>("/strategies/stats"),
  strategyTypes: () => apiFetch<string[]>("/strategies/types"),
  createStrategy: (body: CreateStrategyBody) =>
    apiFetch<StrategyConfig>("/strategies", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateStrategy: (id: string, body: UpdateStrategyBody) =>
    apiFetch<StrategyConfig>(`/strategies/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteStrategy: (id: string) =>
    apiFetch<undefined>(`/strategies/${id}`, { method: "DELETE" }),
  enableStrategy: (id: string) =>
    apiFetch<StrategyConfig>(`/strategies/${id}/enable`, { method: "POST" }),
  disableStrategy: (id: string) =>
    apiFetch<StrategyConfig>(`/strategies/${id}/disable`, { method: "POST" }),
  settings: () => apiFetch<LiveSettings>("/settings"),
  /** ⚠ step-up when loosening a limit or changing capital (plan/21 §5). */
  updateSettings: (body: UpdateSettingsBody) =>
    apiFetch<LiveSettings>("/settings", {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  pnl: () => apiFetch<PnlSummary>("/pnl"),
  pnlCurve: () => apiFetch<EquityPoint[]>("/pnl/curve"),
  riskGuards: () => apiFetch<RiskGuardsReport>("/risk/guards"),
  controlStatus: () => apiFetch<ControlStatus>("/control/status"),
  /** Where to send the operator to authorise FYERS (plan/19 §2). */
  fyersLoginUrl: () => apiFetch<{ url: string }>("/auth/fyers/login-url"),

  pause: () =>
    apiFetch<{ tradingEnabled: boolean }>("/control/pause", { method: "POST" }),
  kill: () =>
    apiFetch<{ killed: boolean }>("/control/kill", { method: "POST" }),
  /** ⚠ step-up: resume requires the operator's password (plan/21 §5). */
  resume: (stepUpPassword: string) =>
    apiFetch<{ tradingEnabled: boolean }>("/control/resume", {
      method: "POST",
      body: JSON.stringify({ stepUpPassword }),
    }),

  /**
   * ⚠ step-up: sell (or buy back) one whole position at market now, recorded
   * as MANUAL_EMERGENCY (Phase 3 D5). 404 when nothing was sent: the position
   * closed meanwhile, an exit is already in flight, or risk refused it.
   */
  exitPosition: (positionId: string, stepUpPassword: string) =>
    apiFetch<{ positionId: string; exiting: boolean }>(
      `/positions/${encodeURIComponent(positionId)}/exit`,
      { method: "POST", body: JSON.stringify({ stepUpPassword }) },
    ),

  // --- Lessons (PLAN.md 14.28): judged by research, applied by the operator ---
  lessons: () => apiFetch<LessonsResponse>("/lessons"),
  /** ⚠ step-up: apply a lesson that passed its test to paper. */
  applyLesson: (lessonId: string, stepUpPassword: string) =>
    apiFetch<AppliedLesson>(`/lessons/${encodeURIComponent(lessonId)}/apply`, {
      method: "POST",
      body: JSON.stringify({ stepUpPassword }),
    }),
  /** ⚠ step-up: stop an applied lesson. */
  stopLesson: (lessonId: string, stepUpPassword: string) =>
    apiFetch<{ lessonId: string; status: string }>(
      `/lessons/${encodeURIComponent(lessonId)}/stop`,
      { method: "POST", body: JSON.stringify({ stepUpPassword }) },
    ),

  // TOTP 2FA management (plan/21 §8)
  totpSetup: () =>
    apiFetch<{ secret: string; url: string }>("/auth/totp/setup", {
      method: "POST",
    }),
  totpVerify: (token: string, secret: string) =>
    apiFetch<{ ok: boolean }>("/auth/totp/verify", {
      method: "POST",
      body: JSON.stringify({ token, secret }),
    }),
  totpDisable: (token: string) =>
    apiFetch<{ ok: boolean }>("/auth/totp/disable", {
      method: "POST",
      body: JSON.stringify({ token }),
    }),

  // --- Research, relayed by the API to the separate research service ---
  /** What the research data holds: symbols and the dates they span. */
  oddsCoverage: () => apiFetch<OddsCoverage[]>("/research/odds/coverage"),
  /** One plan's odds (the Time Machine). Seconds, not milliseconds. */
  runOdds: (plan: OddsRequest) =>
    apiFetch<OddsResponse>("/research/odds", {
      method: "POST",
      body: JSON.stringify(plan),
    }),
  /** Today's trade cards: what to trade for each approved entry, newest first. */
  tradeCards: () => apiFetch<LiveTradeCard[]>("/trade-cards"),
  /** The morning's pre-market check, or the latest kept (PLAN.md 20.11). */
  preMarket: () => apiFetch<PreMarketCheck | null>("/pre-market"),
  /** A symbol's latest 5m session and what is drawn over it (PLAN.md 14.36). */
  chart: (symbol: string) =>
    apiFetch<ChartAnalysis>(`/chart?symbol=${encodeURIComponent(symbol)}`),
  straddle: (underlying: "NIFTY" | "BANKNIFTY") =>
    apiFetch<StraddleDay>(`/straddle?underlying=${underlying}`),
  /** The daily bars the scan can judge on, per symbol. */
  scanCoverage: () => apiFetch<ScanCoverage[]>("/research/scan/coverage"),
  /** The pre-open F&O scan for one trading day. A few seconds. */
  runScan: (request: ScanRequest) =>
    apiFetch<ScanResponse>("/research/scan", {
      method: "POST",
      body: JSON.stringify(request),
    }),
  /** The event calendar for a date range (PLAN.md 20.12). IST dates, both included. */
  events: (from: string, to: string) =>
    apiFetch<MarketEvent[]>(
      `/research/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    ),
  /** The News page's market-moving view of the headlines since the last close. */
  marketNews: () => apiFetch<MarketNewsView>("/research/news?view=market"),
  /** Every finished day's predicted candles, counted (PLAN.md 17.20). */
  predictions: (symbol: string) =>
    apiFetch<PredictionReport>(
      `/research/predictions?symbol=${encodeURIComponent(symbol)}`,
    ),
  /** One of those days, candle by candle. */
  predictionDay: (symbol: string, date: string) =>
    apiFetch<PredictionDay>(
      `/research/predictions/day?symbol=${encodeURIComponent(symbol)}&date=${encodeURIComponent(date)}`,
    ),
  /** Today as it runs, predicted at each closed candle (PLAN.md 17.22). */
  predictionLive: (symbol: string) =>
    apiFetch<LivePredictions>(
      `/research/predictions/live?symbol=${encodeURIComponent(symbol)}`,
    ),
};
