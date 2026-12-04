import { z } from "zod";
import {
  SettlementPriceSchema,
  PreMarketCheckSchema,
  DataProvenanceSchema,
  EntryMarketContextSchema,
  ExitReasonSchema,
  MarketEventKindSchema,
  CandleSchema,
  ContextSnapshotSchema,
  EntityIdSchema,
  OrderSideSchema,
  OrderTypeSchema,
  PositionSideSchema,
  PositionStatusSchema,
  PriceSchema,
  QuantitySchema,
  RiskCheckNameSchema,
  SignalSideSchema,
  ConfidenceSchema,
  SymbolSchema,
  TickSchema,
  TimestampSchema,
  TradeCardSchema,
  TradeModeSchema,
} from "@neelkanth/core";

/**
 * The event catalog (plan/09 §6; 22 events since the trade card, 2026-11-18). These constants are the ONLY way to name
 * an event — string literals at emit/subscribe sites are banned (plan/25 §3):
 * a typo'd channel name doesn't error, it silently talks to nobody.
 */
export const EVENT_NAMES = [
  "MARKET_TICK",
  "CANDLE_CLOSED",
  "INDICATORS_UPDATED",
  "SIGNAL_CREATED",
  "RISK_BLOCKED",
  "ORDER_PLACED",
  "ORDER_FILLED",
  "ORDER_REJECTED",
  "POSITION_UPDATED",
  "PNL_UPDATED",
  "BROKER_CONNECTED",
  "BROKER_DISCONNECTED",
  "MARKET_OPEN",
  "MARKET_CLOSE",
  "SYSTEM_ERROR",
  // Phase 16 (task 16.3): states that only logged, made events so the
  // operator can be told about them (design LIVE_READINESS_AND_EXTENSIONS §5).
  "FEED_SILENT",
  "FEED_RECOVERED",
  "TRADING_HALTED",
  "TRADING_RESUMED",
  "BROKER_TOKEN_MISSING",
  "BROKER_TOKEN_RESTORED",
  // What to trade for an approved entry (operator decision 2026-11-18).
  "TRADE_CARD",
  // The morning's pre-market check (PLAN.md 20.11).
  "PRE_MARKET_CHECK",
  // A timed scheduled event 15 minutes away (PLAN.md 20.12).
  "EVENT_REMINDER",
] as const;

export const EventNameSchema = z.enum(EVENT_NAMES);
export type EventName = z.infer<typeof EventNameSchema>;

/** PnL scope: global, per-strategy, or per-symbol (plan/09 `PNL_UPDATED`, plan/13 §5). */
export const PnlScopeSchema = z.union([
  z.literal("global"),
  z.string().regex(/^strategy:.+$/),
  z.string().regex(/^symbol:.+$/),
]);
export type PnlScope = z.infer<typeof PnlScopeSchema>;

/**
 * Payload schemas, one per event, exactly as catalogued in plan/09 §6.
 * A producer and a consumer can never disagree about a field (plan/09 §3).
 */
export const EVENT_PAYLOAD_SCHEMAS = {
  MARKET_TICK: TickSchema,

  CANDLE_CLOSED: CandleSchema,

  INDICATORS_UPDATED: z.object({
    symbol: SymbolSchema,
    interval: z.string().min(1),
    indicators: z.record(z.string(), z.number()),
    ts: TimestampSchema,
  }),

  SIGNAL_CREATED: z.object({
    signalId: EntityIdSchema,
    strategyId: EntityIdSchema,
    symbol: SymbolSchema,
    side: SignalSideSchema,
    confidence: ConfidenceSchema,
    contextSnapshot: ContextSnapshotSchema,
    ts: TimestampSchema,
  }),

  RISK_BLOCKED: z.object({
    signalId: EntityIdSchema,
    strategyId: EntityIdSchema,
    symbol: SymbolSchema,
    failedCheck: RiskCheckNameSchema,
    reason: z.string().min(1),
    ts: TimestampSchema,
  }),

  ORDER_PLACED: z.object({
    orderId: EntityIdSchema,
    signalId: EntityIdSchema,
    strategyId: EntityIdSchema,
    symbol: SymbolSchema,
    side: OrderSideSchema,
    qty: QuantitySchema,
    type: OrderTypeSchema,
    price: PriceSchema.optional(),
    mode: TradeModeSchema,
    ts: TimestampSchema,
  }),

  /**
   * The broker refused the order, carrying ITS reason (plan/12 §5).
   *
   * Added because a rejection was previously invisible. The Order Manager
   * received the broker's message, wrote `status: REJECTED` without it, and
   * published nothing — so the operator saw a rejected order and could not
   * learn why from the database, the event stream, or the logs. That is
   * precisely the state you are in when an F&O order is refused for lot size,
   * margin, or product type: the diagnosis exists for one function call and is
   * then discarded.
   */
  ORDER_REJECTED: z.object({
    orderId: EntityIdSchema,
    signalId: EntityIdSchema,
    strategyId: EntityIdSchema,
    symbol: SymbolSchema,
    side: OrderSideSchema,
    qty: QuantitySchema,
    /** The broker's own message, passed through unedited. */
    reason: z.string().min(1),
    /** The broker's error code, when it supplied one. */
    code: z.string().optional(),
    mode: TradeModeSchema,
    ts: TimestampSchema,
  }),

  ORDER_FILLED: z.object({
    orderId: EntityIdSchema,
    /**
     * The signal behind the order (design §5.7, L4). Optional for fills
     * published before it existed. Lets the Trade name the signals that
     * entered and exited it without a join through an order that may be
     * pruned — the reason Q4 copies `strategyVersion` forward too.
     */
    signalId: EntityIdSchema.optional(),
    /** Attributes the fill to its (strategy, symbol) position (plan/13 §3). */
    strategyId: EntityIdSchema,
    symbol: SymbolSchema,
    side: OrderSideSchema,
    qty: QuantitySchema,
    /** 0 only for an option that expired worthless (`EXPIRY`, PLAN.md 14.32). */
    filledPrice: SettlementPriceSchema,
    slippage: z.number().nonnegative(),
    charges: z.number().nonnegative(),
    /**
     * The protective levels the order carried, forwarded so the position
     * projection can persist them (plan/13 §3). Without them on the fill, the
     * only record of a position's stop is the order that opened it — which no
     * consumer of this event reads.
     */
    stopLoss: PriceSchema.optional(),
    takeProfit: PriceSchema.optional(),
    /** The strategy version that produced this decision (Q4). */
    strategyVersion: z.string().min(1).optional(),
    /**
     * Why this fill closes a position, when it does (D6).
     *
     * On the fill rather than left to a join, for the same reason the
     * protective levels are: the Trade Engine is the only consumer that needs
     * it, it reads this event and nothing else, and a stop and a session
     * square-off at the same price are the same number and entirely different
     * events.
     */
    exitReason: ExitReasonSchema.optional(),
    /**
     * What the entry decision stood on (design §2, drifts 1 and 3) — the
     * decision bar and whether its volume could be trusted. On the fill for
     * the same reason as `exitReason`: the Trade Engine reads this event and
     * nothing else. It stamps them only when the fill OPENS a trade.
     */
    dataProvenance: DataProvenanceSchema.optional(),
    marketContext: EntryMarketContextSchema.optional(),
    filledAt: TimestampSchema,
    mode: TradeModeSchema,
    ts: TimestampSchema,
  }),

  POSITION_UPDATED: z.object({
    symbol: SymbolSchema,
    strategyId: EntityIdSchema,
    side: PositionSideSchema,
    qty: z.number().int().nonnegative(),
    avgEntryPrice: PriceSchema,
    status: PositionStatusSchema,
    realizedPnl: z.number(),
    ts: TimestampSchema,
  }),

  PNL_UPDATED: z.object({
    scope: PnlScopeSchema,
    realizedPnl: z.number(),
    unrealizedPnl: z.number(),
    ts: TimestampSchema,
  }),

  BROKER_CONNECTED: z.object({
    broker: z.string().min(1),
    mode: TradeModeSchema,
    ts: TimestampSchema,
  }),

  BROKER_DISCONNECTED: z.object({
    broker: z.string().min(1),
    mode: TradeModeSchema,
    reason: z.string().min(1),
    ts: TimestampSchema,
  }),

  MARKET_OPEN: z.object({
    exchange: z.string().min(1),
    session: z.string().min(1),
    ts: TimestampSchema,
  }),

  MARKET_CLOSE: z.object({
    exchange: z.string().min(1),
    session: z.string().min(1),
    ts: TimestampSchema,
  }),

  SYSTEM_ERROR: z.object({
    source: z.string().min(1),
    level: z.enum(["error", "fatal"]),
    message: z.string().min(1),
    context: z.record(z.string(), z.unknown()),
    ts: TimestampSchema,
  }),

  /**
   * Connected, market open, and no ticks for longer than the silence window.
   * Once per episode. `silentSeconds` is null when no tick has arrived since
   * boot — "never" is not a number of seconds.
   */
  FEED_SILENT: z.object({
    broker: z.string().min(1),
    mode: TradeModeSchema,
    silentSeconds: z.number().int().nonnegative().nullable(),
    subscribed: z.number().int().nonnegative(),
    ts: TimestampSchema,
  }),

  /** Ticks arriving again after FEED_SILENT. */
  FEED_RECOVERED: z.object({
    broker: z.string().min(1),
    mode: TradeModeSchema,
    ts: TimestampSchema,
  }),

  /**
   * Trading went from enabled to disabled — on the transition only, so a
   * second pause is not a second halt. `source` says who stopped it.
   */
  TRADING_HALTED: z.object({
    source: z.enum(["pause", "kill", "reconciliation"]),
    reason: z.string().min(1),
    mode: TradeModeSchema,
    ts: TimestampSchema,
  }),

  /** Trading went from disabled to enabled — only ever by the operator, behind step-up. */
  TRADING_RESUMED: z.object({
    source: z.literal("operator"),
    mode: TradeModeSchema,
    ts: TimestampSchema,
  }),

  /**
   * A broker token lookup found none usable, where the last one did (or at
   * boot). `expired` is judged against the stored expiry — today an assumed
   * one (task 15.4) — and `absent` means nothing is stored.
   */
  BROKER_TOKEN_MISSING: z.object({
    broker: z.string().min(1),
    mode: TradeModeSchema,
    reason: z.enum(["absent", "expired"]),
    ts: TimestampSchema,
  }),

  /** A usable token found again after BROKER_TOKEN_MISSING. */
  BROKER_TOKEN_RESTORED: z.object({
    broker: z.string().min(1),
    mode: TradeModeSchema,
    ts: TimestampSchema,
  }),

  /**
   * An entry the Risk Engine approved, as a card the operator can act on:
   * contract, buy price, stop and target. Published after the order is
   * placed; nothing in the order path subscribes.
   */
  TRADE_CARD: TradeCardSchema.extend({ mode: TradeModeSchema }),
  /**
   * The pre-market check (PLAN.md 20.11): India VIX, the futures' pre-open
   * gap, the heavyweights and the US overnight, once a trading morning.
   * Nothing in the order path subscribes.
   */
  PRE_MARKET_CHECK: PreMarketCheckSchema.extend({ mode: TradeModeSchema }),
  /**
   * A timed scheduled event about to happen (PLAN.md 20.12) — an RBI
   * decision at its usual 10:00 — once per event per day. A reminder for
   * the operator only: nothing in the order path subscribes (Phase 20 D3).
   */
  EVENT_REMINDER: z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    time: z.string().regex(/^\d{2}:\d{2}$/),
    kind: MarketEventKindSchema,
    title: z.string().min(1),
    timeBasis: z.enum(["USUAL", "ANNOUNCED"]),
    minutesTo: z.number().int().min(0),
    source: z.string().url(),
    mode: TradeModeSchema,
  }),
} as const satisfies Record<EventName, z.ZodTypeAny>;

export type EventPayload<N extends EventName> = z.infer<
  (typeof EVENT_PAYLOAD_SCHEMAS)[N]
>;
