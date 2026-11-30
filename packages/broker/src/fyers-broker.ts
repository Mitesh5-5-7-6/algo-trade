import type {
  BrokerConnectionState,
  BrokerOrderRequest,
  BrokerOrderStatus,
  ExecutionOutcome,
  OptionChainSnapshot,
  OrderStatus,
  OrderUpdate,
} from "@neelkanth/core";
import { OptionChainSnapshotSchema } from "@neelkanth/core";
import type { Broker } from "./broker.js";
import {
  FyersHistoryProvider,
  type FyersHistoryDeps,
} from "./fyers-history.js";
import {
  HistoryFetchError,
  type HistoryProvider,
  type HistoryRequest,
  type HistoryResult,
} from "./history-provider.js";
import {
  fyersDataSocket,
  fyersOrderSocket,
  type FyersDataSocketInstance,
  type FyersOrderSocketInstance,
  type FyersOrderUpdate,
} from "fyers-api-v3";

/** One symbol's quote from FYERS's `/data/quotes` (PLAN.md 20.11). */
export interface FyersQuote {
  symbol: string;
  /** The last traded price — in the pre-open, the matched price once there is one. */
  last: number;
  prevClose: number;
  open?: number;
}

export interface FyersBrokerDeps {
  appId: string;
  getToken: () => Promise<string | null>;
  /** Redis rate limiter or similar can be injected here */
  checkRateLimit?: () => Promise<void>;
  /**
   * Historical-fetch configuration (design D1).
   *
   * Optional, and its absence is meaningful: a broker built without it has
   * no history capability, so `supportsHistory` is false and the
   * composition root hands the backfill job null rather than a provider
   * that would return nothing. It cannot be defaulted —
   * `maxDaysPerRequest` is a measured vendor fact (§3.1 Q1), and a guess
   * silently truncates history.
   */
  history?: Omit<FyersHistoryDeps, "appId" | "getToken">;
  /**
   * Whether this broker may place orders (Phase 14 D2). `"disabled"` is the
   * paper deployment's: market data only — `execute` and `cancel` throw and
   * the order socket is never opened, so Paper ──✗──▶ FYERS order placement
   * (ADR §13.1) is enforced by this code, not by how it is wired.
   */
  orders?: "enabled" | "disabled";
  /**
   * How long an order-path request (place, cancel, order book) may take before
   * it is abandoned (task 14.12). Ours, not the vendor's — FYERS documents no
   * timeout — and deliberately finite: with none, a hung request held its
   * caller forever. An abandoned PLACE is an UNKNOWN outcome, never a refusal.
   * Default 10 s.
   */
  requestTimeoutMs?: number;
  /**
   * What the market-data socket says that is not a tick: why it closed, what
   * failed, and its own acknowledgements. Every one of these was discarded,
   * so a feed that connected and then received nothing looked identical to a
   * quiet market, with nothing anywhere saying why.
   */
  onFeedEvent?: (event: FyersFeedEvent) => void;
}

/** A non-tick event from the FYERS market-data socket. */
export type FyersFeedEvent =
  /** The socket closed; `detail` is the code and reason, when given. */
  | { kind: "closed"; detail: string }
  /** The SDK reported a failure — a subscribe, a token, a protocol error. */
  | { kind: "error"; detail: string }
  /** The server's own message: a connect or subscribe acknowledgement. */
  | { kind: "control"; message: Record<string, unknown> }
  /** A new socket replaced the old one, and why. */
  | { kind: "rebuilt"; reason: string };

/** Readable text for whatever the SDK hands an error or close handler. */
function describe(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (typeof value === "string") return value;
  try {
    // Typed as string, but undefined for undefined and functions.
    const json = JSON.stringify(value) as string | undefined;
    return json ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * A message that is the server talking, not a price: `{ type: "cn", s: "ok" }`
 * on connect, a subscribe acknowledgement, an error. A tick always carries an
 * `ltp`; these never do.
 */
function isControlMessage(
  message: unknown,
): message is Record<string, unknown> {
  return (
    typeof message === "object" &&
    message !== null &&
    !Array.isArray(message) &&
    !("ltp" in message) &&
    ("s" in message || "type" in message)
  );
}

/** Loose shape for FYERS API JSON responses. */
interface FyersResponse {
  s: string;
  message?: string;
  code?: number;
  id?: string;
  access_token?: string;
  refresh_token?: string;
  data?: {
    expiryData?: Array<{ expiryEpoch?: number; expiry?: number }>;
    optionsChain?: FyersOptionChainRow[];
    spot?: number;
    ltp?: number;
  };
  orderBook?: Array<{
    orderTag: string;
    id: string;
    status: number;
    /** Average traded price — present once the order has filled. */
    tradedPrice?: number;
    filledQty?: number;
    /** FYERS order timestamp, epoch SECONDS. */
    orderDateTime?: string;
    exchOrdId?: string;
  }>;
}

interface FyersOptionChainRow {
  strike_price?: number;
  option_type?: string;
  oi?: number;
  oich?: number;
  ltp?: number;
  volume?: number;
  bid?: number;
  ask?: number;
  bid_price?: number;
  ask_price?: number;
  iv?: number;
}

const FYERS_INDEX_SYMBOLS: Record<string, string> = {
  NIFTY: "NSE:NIFTY50-INDEX",
  BANKNIFTY: "NSE:NIFTYBANK-INDEX",
};

function fyersIndexSymbol(underlying: string): string {
  return FYERS_INDEX_SYMBOLS[underlying] ?? `NSE:${underlying}-INDEX`;
}

function toChainEpochMs(value: number): number {
  return value > 1e11 ? value : value * 1000;
}

function normalizeOptionChain(
  underlying: string,
  response: FyersResponse,
  asOf: number,
): OptionChainSnapshot | null {
  const data = response.data;
  if (
    response.s !== "ok" ||
    data === undefined ||
    data.optionsChain === undefined
  ) {
    return null;
  }

  const expiry = (data.expiryData ?? [])
    .map((entry) => {
      const value = entry.expiryEpoch ?? entry.expiry;
      return value === undefined ? undefined : toChainEpochMs(value);
    })
    .filter(
      (value): value is number => typeof value === "number" && value > asOf,
    )
    .sort((a, b) => a - b)[0];
  if (expiry === undefined) return null;

  const spot = data.spot ?? data.ltp;
  const rows = new Map<
    number,
    {
      callOI?: number;
      putOI?: number;
      callChangeOI?: number;
      putChangeOI?: number;
      callLtp?: number;
      putLtp?: number;
      callVolume?: number;
      putVolume?: number;
      callBid?: number;
      callAsk?: number;
      putBid?: number;
      putAsk?: number;
      callIV?: number;
      putIV?: number;
    }
  >();
  let chainSpot = spot;

  for (const entry of data.optionsChain) {
    // The underlying's own row carries the spot. FYERS marks it with an
    // EMPTY option type and strike -1 (verified against a live response,
    // 2026-11-18): reading only "XX"/"INDEX" here found no spot, every chain
    // came back null, and every chain-reading strategy held all day on
    // "option chain not available".
    if (
      entry.option_type === "XX" ||
      entry.option_type === "INDEX" ||
      entry.option_type === "" ||
      (typeof entry.strike_price === "number" && entry.strike_price <= 0)
    ) {
      if (typeof entry.ltp === "number" && entry.ltp > 0) chainSpot = entry.ltp;
      continue;
    }
    if (
      (entry.option_type !== "CE" && entry.option_type !== "PE") ||
      typeof entry.strike_price !== "number" ||
      typeof entry.oi !== "number" ||
      typeof entry.oich !== "number" ||
      entry.strike_price <= 0 ||
      entry.oi < 0
    ) {
      continue;
    }

    const current = rows.get(entry.strike_price) ?? {};
    const quote = {
      ltp: entry.ltp,
      volume: entry.volume,
      bid: entry.bid ?? entry.bid_price,
      ask: entry.ask ?? entry.ask_price,
      iv: entry.iv,
    };
    rows.set(
      entry.strike_price,
      entry.option_type === "CE"
        ? {
            ...current,
            callOI: entry.oi,
            callChangeOI: entry.oich,
            ...(quote.ltp === undefined ? {} : { callLtp: quote.ltp }),
            ...(quote.volume === undefined ? {} : { callVolume: quote.volume }),
            ...(quote.bid === undefined ? {} : { callBid: quote.bid }),
            ...(quote.ask === undefined ? {} : { callAsk: quote.ask }),
            ...(quote.iv === undefined ? {} : { callIV: quote.iv }),
          }
        : {
            ...current,
            putOI: entry.oi,
            putChangeOI: entry.oich,
            ...(quote.ltp === undefined ? {} : { putLtp: quote.ltp }),
            ...(quote.volume === undefined ? {} : { putVolume: quote.volume }),
            ...(quote.bid === undefined ? {} : { putBid: quote.bid }),
            ...(quote.ask === undefined ? {} : { putAsk: quote.ask }),
            ...(quote.iv === undefined ? {} : { putIV: quote.iv }),
          },
    );
  }

  if (chainSpot === undefined || chainSpot <= 0) return null;
  const normalizedRows = [...rows.entries()]
    .sort(([left], [right]) => left - right)
    .flatMap(([strike, row]) =>
      row.callOI === undefined ||
      row.putOI === undefined ||
      row.callChangeOI === undefined ||
      row.putChangeOI === undefined
        ? []
        : [
            {
              strike,
              callOI: row.callOI,
              putOI: row.putOI,
              callChangeOI: row.callChangeOI,
              putChangeOI: row.putChangeOI,
              ...(row.callLtp === undefined ? {} : { callLtp: row.callLtp }),
              ...(row.putLtp === undefined ? {} : { putLtp: row.putLtp }),
              ...(row.callVolume === undefined
                ? {}
                : { callVolume: row.callVolume }),
              ...(row.putVolume === undefined
                ? {}
                : { putVolume: row.putVolume }),
              ...(row.callBid === undefined ? {} : { callBid: row.callBid }),
              ...(row.callAsk === undefined ? {} : { callAsk: row.callAsk }),
              ...(row.putBid === undefined ? {} : { putBid: row.putBid }),
              ...(row.putAsk === undefined ? {} : { putAsk: row.putAsk }),
              ...(row.callIV === undefined ? {} : { callIV: row.callIV }),
              ...(row.putIV === undefined ? {} : { putIV: row.putIV }),
            },
          ],
    );

  const parsed = OptionChainSnapshotSchema.safeParse({
    underlying,
    expiry,
    asOf,
    spot: chainSpot,
    rows: normalizedRows,
  });
  return parsed.success ? parsed.data : null;
}

type ProtectiveLegs = {
  stopLoss?: number;
  takeProfit?: number;
  legType?: number;
};

/**
 * Convert our absolute stop/target into the point offsets FYERS wants.
 *
 * FAILS CLOSED. An order that asked for a stop and cannot express one is
 * refused, never downgraded to a bare entry: silently dropping the leg leaves
 * a live naked position that the strategy — and the risk engine's exposure
 * arithmetic — believe is protected. That is a worse outcome than not trading,
 * so the reason is returned and the order is rejected with it.
 *
 * An order that asked for nothing is fine and returns no legs.
 */
function toProtectiveLegs(
  order: BrokerOrderRequest,
): { ok: true; legs: ProtectiveLegs } | { ok: false; reason: string } {
  if (order.stopLoss === undefined && order.takeProfit === undefined) {
    return { ok: true, legs: {} };
  }

  // A LIMIT order's own price is an entry reference in its own right, so it
  // stands in when the caller supplied none. Only a MARKET order with neither
  // has nothing to measure from.
  const entry = order.referencePrice ?? order.price;
  if (entry === undefined) {
    return {
      ok: false,
      reason:
        "stop/target requested but no referencePrice to measure the offset " +
        "from — refusing to place an unprotected entry",
    };
  }

  const long = order.side === "BUY";
  // A stop sits below a long entry and above a short one; a target, the
  // reverse. Signed so an inverted level yields a negative offset and is
  // dropped, rather than being flipped by Math.abs into a plausible lie.
  const stopOffset =
    order.stopLoss === undefined
      ? undefined
      : long
        ? entry - order.stopLoss
        : order.stopLoss - entry;
  const targetOffset =
    order.takeProfit === undefined
      ? undefined
      : long
        ? order.takeProfit - entry
        : entry - order.takeProfit;

  if (stopOffset !== undefined && !(stopOffset > 0)) {
    return {
      ok: false,
      reason:
        `stop ${String(order.stopLoss)} is not on the protective side of ` +
        `entry ${String(entry)} for a ${order.side} — refusing`,
    };
  }
  if (targetOffset !== undefined && !(targetOffset > 0)) {
    return {
      ok: false,
      reason:
        `target ${String(order.takeProfit)} is not beyond entry ` +
        `${String(entry)} for a ${order.side} — refusing`,
    };
  }

  const legs: ProtectiveLegs = {
    ...(stopOffset === undefined ? {} : { stopLoss: round2(stopOffset) }),
    ...(targetOffset === undefined ? {} : { takeProfit: round2(targetOffset) }),
    // legType 1 = points (the default, sent explicitly so it cannot drift).
    legType: 1,
  };
  return { ok: true, legs };
}

/** FYERS rejects sub-paise precision on price fields. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * A FYERS JSON body, or null when the body is not one — a gateway's HTML error
 * page, a truncated response. Null is not a refusal: it is the absence of any
 * answer, and the order path treats it as such.
 */
async function readFyersJson(
  response: Response,
): Promise<FyersResponse | null> {
  try {
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null
      ? (body as FyersResponse)
      : null;
  } catch {
    return null;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error && err.message !== "" ? err.message : String(err);
}

/**
 * FYERS order status code → ours, as FYERS documents it (API v3 appendix,
 * "Order Status", read 2026-11-02): 1 Cancelled, 2 Traded / Filled, 3 For
 * future use, 4 Transit, 5 Rejected, 6 Pending. The SDK's order-socket
 * normaliser (`ordersocket/fyersSocket.js`, `ordstatobj`) folds the raw codes
 * into the same set.
 *
 * This table once read 4 and 6 as REJECTED and 5 as PENDING: a working order
 * was recorded as refused and its later fill dropped as arriving after a
 * terminal state — a real position nothing knew about — while a genuine
 * rejection stayed PENDING and blocked the symbol (task 14.11).
 *
 * Anything not documented as terminal stays PENDING: an order is never
 * declared finished on a code we cannot name, and PENDING leaves it for
 * `reconcile()` to settle against the order book.
 *
 * Shared by the REST order book and the order socket deliberately: two copies
 * of this table would eventually disagree about what "filled" means.
 */
function mapFyersStatus(code: number | undefined): OrderStatus {
  if (code === 2) return "FILLED";
  if (code === 5) return "REJECTED";
  if (code === 1) return "CANCELLED";
  return "PENDING"; // 4 Transit, 6 Pending, 3 and anything undocumented
}

/**
 * One order-socket row → an `OrderUpdate`, or null when it says nothing we act
 * on (a still-pending leg, or a row we cannot attribute).
 *
 * `orderTag` is our own `clientOrderId` and is the only link back to the order
 * row; a row without one is unattributable, so it is ignored rather than
 * guessed at.
 *
 * A FILLED row without a traded price is dropped for the same reason
 * `reconcile()` escalates one: publishing a fill at an invented price corrupts
 * the position's average entry and every P&L figure below it. Dropping leaves
 * the order PENDING, which `reconcile()` can still resolve against the order
 * book — a visible gap instead of a silent lie (plan/02 §10).
 */
function toOrderUpdate(row: FyersOrderUpdate): OrderUpdate | null {
  const clientOrderId = row.orderTag;
  if (typeof clientOrderId !== "string" || clientOrderId === "") return null;

  const status = mapFyersStatus(row.status);
  if (status === "PENDING") return null; // accepted, nothing traded yet

  if (status === "CANCELLED") return { status: "CANCELLED", clientOrderId };

  if (status === "REJECTED") {
    return {
      status: "REJECTED",
      clientOrderId,
      // The OMS message IS the diagnosis for an F&O refusal (lot size, margin,
      // product type). `reason` is non-empty by contract, so it gets a
      // truthful placeholder only when the broker genuinely sent none.
      reason:
        typeof row.message === "string" && row.message !== ""
          ? row.message
          : "rejected by broker (no reason supplied)",
    };
  }

  const filledPrice = row.tradedPrice;
  if (typeof filledPrice !== "number" || filledPrice <= 0) return null;
  const filledQty =
    typeof row.filledQty === "number" && row.filledQty > 0
      ? row.filledQty
      : typeof row.qty === "number" && row.qty > 0
        ? row.qty
        : undefined;
  if (filledQty === undefined) return null;

  return {
    status: "FILLED",
    fill: {
      clientOrderId,
      ...(typeof row.id === "string" && row.id !== ""
        ? { brokerOrderId: row.id }
        : {}),
      filledPrice,
      filledQty,
      // Not knowable from an order-book row. Zero rather than a fabricated
      // number — the same choice `reconcile()` makes, for the same reason.
      slippage: 0,
      charges: 0,
      filledAt: toEpochMs(row.orderDateTime),
    },
  };
}

/** FYERS timestamps are epoch SECONDS; anything unusable falls back to now. */
function toEpochMs(value: number | string | undefined): number {
  const seconds = typeof value === "string" ? Number(value) : value;
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
    return Date.now();
  }
  return seconds > 1e11 ? seconds : seconds * 1000;
}

/**
 * FyersBroker implements the Broker interface for the live FYERS environment
 * (plan/19).
 * - Execution: native fetch against the v3 REST API on api-t1.fyers.in.
 * - Market data: the vendor SDK, which speaks the HSM protobuf feed.
 *
 * The SDK import is contained here on purpose. It is the only third-party
 * broker client in the process, and the `Broker` port keeps it out of the
 * engines, strategies and risk layer entirely.
 */
export class FyersBroker implements Broker, HistoryProvider {
  private readonly deps: FyersBrokerDeps;
  /** Non-null only when `deps.history` was supplied. */
  private readonly historyProvider: FyersHistoryProvider | null;
  /** The vendor SDK's feed client. Null until `connect` succeeds. */
  private socket: FyersDataSocketInstance | null = null;
  /** The access token `socket` was built with. */
  private socketToken: string | null = null;
  /** The symbol set already sent on the current connection, sorted and joined. */
  private sentSubscription: string | null = null;
  /** The connect in progress, so two callers share it rather than race. */
  private connecting: Promise<void> | null = null;
  /** The order-update feed. Null until `connect` succeeds. */
  private orderSocket: FyersOrderSocketInstance | null = null;
  private connectionState: BrokerConnectionState = "disconnected";
  private readonly dataHandlers: ((raw: unknown) => void)[] = [];
  private readonly stateHandlers: ((state: BrokerConnectionState) => void)[] =
    [];
  private readonly orderUpdateHandlers: ((u: OrderUpdate) => void)[] = [];
  private subscribedSymbols: readonly string[] = [];

  constructor(deps: FyersBrokerDeps) {
    this.deps = deps;
    this.historyProvider =
      deps.history === undefined
        ? null
        : new FyersHistoryProvider({
            ...deps.history,
            appId: deps.appId,
            getToken: deps.getToken,
            // deps.checkRateLimit is NOT forwarded. That hook is the live
            // order path budget; sharing it is what the rate-limiter override
            // removes. The backfill supplies its own RateLimiter through
            // deps.history.rateLimiter or runs unmetered and says so.
          });
  }

  // --- Historical data (REST) ---

  /**
   * Whether this broker was configured to fetch history (design D1).
   *
   * The backfill job takes a `HistoryProvider` and refuses to start on null.
   * This is what the composition root checks to decide which it has, so an
   * unconfigured deployment fails at startup with a reason rather than
   * running a backfill that quietly stores nothing.
   */
  get supportsHistory(): boolean {
    return this.historyProvider !== null;
  }

  async getHistory(req: HistoryRequest): Promise<HistoryResult> {
    if (this.historyProvider === null)
      throw new HistoryFetchError(
        "history is not configured on this broker: FyersBrokerDeps.history was not supplied, and its page size (§3.1 Q1) has no safe default",
        { retryable: false },
      );
    return this.historyProvider.getHistory(req);
  }

  // --- Execution (REST) ---

  /** Throws when this broker was built without order capability (D2). */
  private refuseOrders(what: string): void {
    if (this.deps.orders === "disabled")
      throw new Error(
        `FyersBroker: ${what} refused — this broker was built for market data only (paper mode, ADR §13.1)`,
      );
  }

  async execute(order: BrokerOrderRequest): Promise<ExecutionOutcome> {
    this.refuseOrders(`order ${order.clientOrderId}`);
    if (this.deps.checkRateLimit) await this.deps.checkRateLimit();
    const token = await this.deps.getToken();
    if (!token)
      return {
        status: "REJECTED",
        clientOrderId: order.clientOrderId,
        reason: "No access token",
      };

    // Protective legs ride on an ordinary INTRADAY order (README "Orders with
    // TP/SL"), as OFFSETS in points from the entry — `legType: 1`.
    //
    // This replaces a BO/CO productType split that could never place an entry.
    // Both of those branches demanded a LIMIT price to subtract from, and the
    // Order Manager only ever builds MARKET orders, so every strategy entry —
    // all three attach a stop and a target — was refused here, locally, before
    // a request was made. Exits carry no legs and were the only orders that
    // could reach the network at all.
    //
    // The entry to measure from is `referencePrice`: the order's own limit if
    // it has one, otherwise the close the strategy computed the levels
    // against. Absent it, the legs are DROPPED rather than guessed — an
    // invented stop distance is a real position with the wrong risk on it.
    const legs = toProtectiveLegs(order);
    if (!legs.ok) {
      return {
        status: "REJECTED",
        clientOrderId: order.clientOrderId,
        reason: legs.reason,
      };
    }

    const payload = {
      symbol: order.symbol,
      qty: order.qty,
      type: order.type === "MARKET" ? 2 : 1, // 2: Market, 1: Limit
      side: order.side === "BUY" ? 1 : -1,
      productType: "INTRADAY",
      limitPrice: order.price ?? 0,
      stopPrice: 0,
      validity: "DAY",
      disclosedQty: 0,
      offlineOrder: false,
      ...legs.legs,
      orderTag: order.clientOrderId, // Crucial for reconciliation (plan/19 §5)
    };

    // Nothing has left the process yet, so a failure here is a refusal the
    // order provably did not get past.
    let headers: Awaited<ReturnType<FyersBroker["getHeaders"]>>;
    try {
      headers = await this.getHeaders(token);
    } catch (err: unknown) {
      return {
        status: "REJECTED",
        clientOrderId: order.clientOrderId,
        reason: `not sent: ${errorMessage(err)}`,
      };
    }

    // From here the request may have reached FYERS. Only an answer FYERS
    // actually gave can say REJECTED. A network error, a timeout, a 5xx or a
    // body that is not FYERS's JSON says nothing about whether the order
    // exists — and reporting that as REJECTED made the Order Manager treat a
    // possibly-live order as finished, dropping its fill when it came (task
    // 14.12). Those THROW: the Order Manager keeps the order PLACED, never
    // retries it blind, and reconcile() settles it against the order book.
    let response: Response;
    try {
      response = await fetch("https://api-t1.fyers.in/api/v3/orders/sync", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch (err: unknown) {
      throw new Error(
        `FYERS order ${order.clientOrderId}: outcome unknown — ${errorMessage(err)}`,
      );
    }
    const data = await readFyersJson(response);
    if (data === null || response.status >= 500) {
      throw new Error(
        `FYERS order ${order.clientOrderId}: outcome unknown — HTTP ${String(response.status)}${data === null ? ", unreadable body" : ""}`,
      );
    }

    if (!response.ok || data.s !== "ok") {
      return {
        status: "REJECTED",
        clientOrderId: order.clientOrderId,
        reason: data.message || "Broker rejected order",
        code: data.code?.toString(),
      };
    }

    // Live orders are generally async, so we return PENDING.
    // Actual fill comes via WebSocket (onOrderUpdate).
    return {
      status: "PENDING",
      clientOrderId: order.clientOrderId,
      brokerOrderId: data.id || "unknown",
    };
  }

  private get requestTimeoutMs(): number {
    return this.deps.requestTimeoutMs ?? 10_000;
  }

  /**
   * The latest quote of up to 50 symbols in one request — GET `/data/quotes`,
   * FYERS's limit per call on every plan (PLAN.md 20.11, the pre-market
   * check). A data call: not on the order path's budget, so this does not
   * take `checkRateLimit`. A symbol FYERS could not quote is absent from the
   * map; a failed request throws, with FYERS's own message.
   */
  async getQuotes(
    symbols: readonly string[],
  ): Promise<Map<string, FyersQuote>> {
    if (symbols.length === 0) return new Map();
    if (symbols.length > 50)
      throw new Error(
        `FyersBroker.getQuotes: ${String(symbols.length)} symbols; FYERS quotes at most 50 a request`,
      );
    const token = await this.deps.getToken();
    if (!token) throw new Error("FyersBroker.getQuotes: no access token");
    const response = await fetch(
      `https://api-t1.fyers.in/data/quotes?symbols=${symbols.map(encodeURIComponent).join(",")}`,
      {
        method: "GET",
        headers: await this.getHeaders(token),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      },
    );
    const data = (await response.json()) as {
      s?: string;
      message?: string;
      d?: Array<{
        n?: string;
        s?: string;
        v?: {
          lp?: number;
          prev_close_price?: number;
          open_price?: number;
          ch?: number;
          chp?: number;
        };
      }>;
    };
    if (!response.ok || data.s !== "ok")
      throw new Error(
        `FYERS quotes refused (HTTP ${String(response.status)}): ${data.message ?? "no message"}`,
      );
    const quotes = new Map<string, FyersQuote>();
    for (const row of data.d ?? []) {
      const v = row.v;
      if (
        row.s !== "ok" ||
        typeof row.n !== "string" ||
        v === undefined ||
        typeof v.lp !== "number" ||
        typeof v.prev_close_price !== "number"
      )
        continue;
      quotes.set(row.n, {
        symbol: row.n,
        last: v.lp,
        prevClose: v.prev_close_price,
        ...(typeof v.open_price === "number" ? { open: v.open_price } : {}),
      });
    }
    return quotes;
  }

  async readOptionChain(
    underlying: string,
  ): Promise<OptionChainSnapshot | null> {
    if (this.deps.checkRateLimit) await this.deps.checkRateLimit();
    const token = await this.deps.getToken();
    if (!token) return null;

    try {
      const headers = await this.getHeaders(token);
      const params = new URLSearchParams({
        symbol: fyersIndexSymbol(underlying),
        strikecount: "10",
      });
      // `options-chain-v3`, the path the vendor SDK itself calls
      // (`config.js` → `optionChain`). `/data/optionchain` is not a FYERS
      // endpoint: every request failed, this returned null, and every
      // chain-reading strategy held all day on "option chain not available".
      const response = await fetch(
        `https://api-t1.fyers.in/data/options-chain-v3?${params.toString()}`,
        { method: "GET", headers },
      );
      const data = (await response.json()) as FyersResponse;
      if (!response.ok) return null;
      return normalizeOptionChain(underlying, data, Date.now());
    } catch {
      return null;
    }
  }

  async cancel(clientOrderId: string): Promise<void> {
    this.refuseOrders(`cancel of ${clientOrderId}`);
    if (this.deps.checkRateLimit) await this.deps.checkRateLimit();

    // First, resolve the brokerOrderId if necessary via status(),
    // or FYERS might support canceling by orderTag/clientOrderId.
    // For now, we assume we can query status to get the brokerOrderId.
    const stat = await this.status(clientOrderId);
    if (!stat.found || !stat.brokerOrderId) {
      throw new Error("Cannot cancel: order not found at broker");
    }

    const token = await this.deps.getToken();
    if (!token) throw new Error("No access token");
    const headers = await this.getHeaders(token);
    const response = await fetch("https://api-t1.fyers.in/api/v3/orders/sync", {
      method: "DELETE",
      headers,
      body: JSON.stringify({ id: stat.brokerOrderId }),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });

    const data = (await response.json()) as FyersResponse;
    if (!response.ok || data.s !== "ok") {
      throw new Error(data.message || "Cancel failed");
    }
  }

  /**
   * `found: false` means FYERS's order book was read and the order is not in
   * it — the one answer that licenses a resubmit (`Broker.status`). Being
   * unable to read the book is a different fact and THROWS: no token, a
   * network error, a timeout, an HTTP error or an unreadable body. All of
   * those used to come back `found: false`, so an outage looked exactly like
   * proof that the order never existed (task 14.12).
   */
  async status(clientOrderId: string): Promise<BrokerOrderStatus> {
    if (this.deps.checkRateLimit) await this.deps.checkRateLimit();
    const token = await this.deps.getToken();
    if (!token) {
      throw new Error(
        `FYERS order book unavailable for ${clientOrderId}: no access token`,
      );
    }

    const headers = await this.getHeaders(token);
    const response = await fetch("https://api-t1.fyers.in/api/v3/orders", {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });

    const data = await readFyersJson(response);
    if (data === null || !response.ok || data.s !== "ok" || !data.orderBook) {
      throw new Error(
        `FYERS order book unavailable for ${clientOrderId}: HTTP ${String(response.status)}${data?.message === undefined ? "" : ` — ${data.message}`}`,
      );
    }

    const order = data.orderBook.find((o) => o.orderTag === clientOrderId);
    if (!order) {
      return { clientOrderId, found: false };
    }

    const internalStatus = mapFyersStatus(order.status);

    // Fill details ride along when the broker has them. Reconciliation after
    // a crash rebuilds Position and PnL from these; without a price it can
    // only escalate, because a guessed average entry corrupts every P&L
    // figure derived from it (plan/12 §8).
    const filledPrice =
      typeof order.tradedPrice === "number" && order.tradedPrice > 0
        ? order.tradedPrice
        : undefined;
    const filledQty =
      typeof order.filledQty === "number" && order.filledQty > 0
        ? order.filledQty
        : undefined;

    return {
      clientOrderId,
      found: true,
      status: internalStatus,
      brokerOrderId: order.id,
      ...(filledPrice === undefined ? {} : { filledPrice }),
      ...(filledQty === undefined ? {} : { filledQty }),
    };
  }

  onOrderUpdate(handler: (update: OrderUpdate) => void): void {
    this.orderUpdateHandlers.push(handler);
  }

  /**
   * Open the FYERS order-update socket (plan/19 §5).
   *
   * This is what makes a live order finish. `execute()` returns PENDING — the
   * exchange accepted it, nothing has traded — and the fill only ever arrives
   * here. Without this the handlers registered on `onOrderUpdate` were never
   * called by anything, so every live order stayed PENDING for good: no
   * ORDER_FILLED, no position, no PnL, against real money that had moved.
   *
   * Opened alongside the data feed and torn down with it, so one `connect()`
   * gives a caller both halves of the broker.
   */
  private connectOrderSocket(accessToken: string): void {
    // A market-data-only broker has no order updates to listen for (D2).
    if (this.deps.orders === "disabled") return;
    if (this.orderSocket !== null) return;

    let socket: FyersOrderSocketInstance;
    try {
      socket = new fyersOrderSocket(
        `${this.deps.appId}:${accessToken}`,
        "",
        false,
      );
    } catch {
      // A bad token throws while the SDK decodes it. The data socket reports
      // the same fault through the connection state; nothing to add here.
      return;
    }
    this.orderSocket = socket;

    socket.on("connect", () => {
      // Order updates only. Trades and positions are the broker's own
      // projections of the same fills — we derive ours from `orders` and
      // consuming both would double-count.
      socket.subscribe([socket.orderUpdates]);
    });

    socket.on("orders", (message) => {
      const update = toOrderUpdate(message.orders);
      if (update === null) return;
      for (const handler of this.orderUpdateHandlers) handler(update);
    });

    socket.on("close", () => {
      /* The SDK's autoreconnect owns recovery; state is the data feed's. */
    });
    socket.on("error", () => {
      /* Followed by close; not double-reported. */
    });

    socket.autoreconnect();
    socket.connect();
  }

  // --- Market Data (HSM feed, via the vendor SDK) ---

  /**
   * Open the FYERS market-data feed (plan/19 §4).
   *
   * The feed is the HSM protocol — protobuf frames over
   * `wss://socket.fyers.in/hsm/v1-5/prod` — so this delegates to the vendor's
   * own client rather than speaking it directly. The previous implementation
   * hand-rolled a JSON socket against `api.fyers.in`, a host that now answers
   * every v3 path with a 500; it could never have received a tick.
   *
   * The SDK is confined to this method and `subscribe`/`disconnect` below.
   * Everything upstream still sees only the `Broker` port.
   */
  connect(): Promise<void> {
    // Boot and a token stored from Settings can call this at once; two runs
    // would each build a socket, and the second would retire the first
    // mid-handshake.
    this.connecting ??= this.openDataSocket().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async openDataSocket(): Promise<void> {
    const accessToken = await this.deps.getToken();
    // A live socket on the current token needs nothing. One on another token
    // is rebuilt below — that is the morning re-login, and returning early
    // here on "connected" is what kept yesterday's token alive all day.
    if (
      this.connectionState === "connected" &&
      this.socket !== null &&
      accessToken === this.socketToken
    )
      return;
    this.updateState("connecting");
    if (!accessToken) {
      // No token means the operator has not completed the FYERS OAuth round
      // trip. Stay disconnected and say so — the control plane reports this,
      // and a feed that silently never delivers is the failure we most need
      // to be visible (plan/06 §7).
      this.updateState("disconnected");
      return;
    }

    // The SDK keeps ONE socket per process and builds it on the first
    // `getInstance` only: every later call returns that socket and ignores
    // the token it is given. So a socket is never reused — the old one is
    // closed and the SDK's instance cleared, or a fresh token after the
    // daily expiry never reaches the feed, which then connects, is refused,
    // and reconnects on the dead token every few seconds.
    if (this.socket !== null) {
      const reason =
        accessToken === this.socketToken
          ? "reconnect requested while not connected"
          : "a new access token was stored";
      this.retireDataSocket();
      // The order socket was opened with the same token: it follows.
      if (this.orderSocket !== null) {
        this.orderSocket.close();
        this.orderSocket = null;
      }
      this.deps.onFeedEvent?.({ kind: "rebuilt", reason });
    }

    // `APPID:AccessToken` — the SDK decodes the token half as a JWT for its
    // expiry, so a stale or malformed token throws here rather than failing
    // later as an empty feed.
    let socket: FyersDataSocketInstance;
    try {
      socket = fyersDataSocket.getInstance(
        `${this.deps.appId}:${accessToken}`,
        "",
        false, // the SDK's own file logging; ours is structured (plan/23 §3)
      );
    } catch (error) {
      this.deps.onFeedEvent?.({ kind: "error", detail: describe(error) });
      this.updateState("disconnected");
      return;
    }

    this.socket = socket;
    this.socketToken = accessToken;
    // Events from a socket since replaced must not move this broker's state.
    const current = () => this.socket === socket;

    socket.on("connect", () => {
      if (!current()) return;
      // A new connection holds no subscription yet — cleared before the state
      // change, whose listeners may subscribe at once.
      this.sentSubscription = null;
      this.updateState("connected");
      // Subscriptions do not survive a reconnect (plan/17 §7), and the SDK
      // reconnects on its own — so re-establish them on every connect, not
      // just the first.
      if (this.subscribedSymbols.length > 0) {
        this.subscribeOn(socket, this.subscribedSymbols);
      }
    });

    socket.on("message", (message) => {
      if (!current()) return;
      // The server's own messages are not ticks: reported, not forwarded, so
      // the tick path never logs a connect acknowledgement as an error.
      if (isControlMessage(message)) {
        this.deps.onFeedEvent?.(
          message["s"] === "error"
            ? { kind: "error", detail: describe(message) }
            : { kind: "control", message },
        );
        return;
      }
      // Forwarded untranslated; `fyersNormalizer` owns the shape (plan/04 §4).
      for (const handler of this.dataHandlers) handler(message);
    });

    socket.on("close", (...detail: unknown[]) => {
      if (!current()) return;
      this.deps.onFeedEvent?.({
        kind: "closed",
        detail:
          detail.length === 0
            ? "no code or reason given"
            : detail.map(describe).join(" "),
      });
      this.updateState("disconnected");
    });

    socket.on("error", (error) => {
      if (!current()) return;
      // Reported, not acted on: `close` owns the state change. Discarding it
      // is what hid every subscribe and token failure the SDK reported.
      this.deps.onFeedEvent?.({ kind: "error", detail: describe(error) });
    });

    socket.connect();
    socket.autoreconnect();

    // The execution half. Opened here so one `connect()` yields a broker that
    // can both see the market and finish an order it places.
    this.connectOrderSocket(accessToken);
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async disconnect(): Promise<void> {
    const orderSocket = this.orderSocket;
    this.orderSocket = null;
    if (orderSocket) orderSocket.close();

    this.retireDataSocket();
    this.updateState("disconnected");
  }

  /**
   * Close the data socket and clear the SDK's process-wide instance, so the
   * next `getInstance` builds a new one with the token it is given.
   */
  private retireDataSocket(): void {
    const socket = this.socket;
    this.socket = null;
    this.socketToken = null;
    this.sentSubscription = null;
    if (socket) {
      // Neither method is documented in the README, so both are optional in
      // our declaration and feature-checked rather than assumed.
      if (typeof socket.close === "function") socket.close();
      else if (typeof socket.disconnect === "function") socket.disconnect();
    }
    if (fyersDataSocket.instance === socket) delete fyersDataSocket.instance;
  }

  /**
   * Subscribe on the SDK, and hear how it went. The call is async — it first
   * resolves the symbols to feed tokens over HTTP — and was fired and
   * forgotten, so a failure there left a connected socket that never
   * received a tick, idled out every two minutes, and said nothing.
   */
  private subscribeOn(
    socket: FyersDataSocketInstance,
    symbols: readonly string[],
  ): void {
    // Once per connection per set. A reconnect is heard twice — here on
    // `connect`, and by the Market Data Engine through the state change —
    // and both asked the SDK, so every reconnect subscribed the set twice.
    const key = [...symbols].sort().join(",");
    if (this.sentSubscription === key) return;
    this.sentSubscription = key;
    const failed = (error: unknown) => {
      // Not sent after all: a later call may try again.
      if (this.socket === socket) this.sentSubscription = null;
      this.deps.onFeedEvent?.({
        kind: "error",
        detail: `subscribe failed: ${describe(error)}`,
      });
    };
    try {
      void Promise.resolve(socket.subscribe(symbols)).catch(failed);
    } catch (error) {
      failed(error);
    }
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async subscribe(symbols: readonly string[]): Promise<void> {
    // Remembered unconditionally: `connect` replays them, so subscribing
    // before the socket is up is valid and ordering-independent.
    this.subscribedSymbols = symbols;
    if (this.connectionState !== "connected" || this.socket === null) return;
    this.subscribeOn(this.socket, symbols);
  }

  onData(handler: (raw: unknown) => void): void {
    this.dataHandlers.push(handler);
  }

  onConnectionChange(handler: (state: BrokerConnectionState) => void): void {
    this.stateHandlers.push(handler);
  }

  // --- Internals ---

  private updateState(state: BrokerConnectionState) {
    if (this.connectionState === state) return;
    this.connectionState = state;
    this.stateHandlers.forEach(function (h) {
      h(state);
    });
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  private async getHeaders(token: string) {
    return {
      "Content-Type": "application/json",
      Authorization: `${this.deps.appId}:${token}`,
    };
  }
}
