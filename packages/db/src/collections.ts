import type { Db } from "mongodb";

/**
 * The collection registry (plan/07 §4) and every index it specifies —
 * database design as code, applied idempotently at boot. Collection names
 * are used ONLY through this constant (plan/25 §3).
 */
export const COLLECTIONS = {
  users: "users",
  strategies: "strategies",
  signals: "signals",
  orders: "orders",
  /**
   * The paper broker's own book (Phase 14 D3) — PAPER database only. Every paper
   * order and its fill, written before the fill is reported, so a restart's
   * in-flight orders can be settled and positions reconciled against it.
   */
  paperBrokerOrders: "paper_broker_orders",
  /**
   * Every paper reconciliation run, clean or not (Phase 14 D6) — PAPER
   * database only. A clean run writes nothing to `risk_events`, so without
   * this a report could not tell "reconciled clean" from "never reconciled";
   * and each BOOT run is a process start, which is how a restart is known.
   */
  paperReconciliations: "paper_reconciliations",
  /**
   * Paper session reports (Phase 14 D6) — PAPER database only. What one
   * session did, and its parity against the replay of the same bars.
   * Untimed, never edited: a report taken again is a second report.
   */
  paperSessionReports: "paper_session_reports",
  positions: "positions",
  pnlSnapshots: "pnl_snapshots",
  marketTicks: "market_ticks",
  candles: "candles",
  /**
   * Completed trades — the canonical outcome primitive (ADR §9.2).
   *
   * Deliberately NOT `trade_logs`, which carries a 90-day TTL. A completed
   * trade is research evidence, and evidence on an operational TTL is a
   * dataset that silently shrinks under whoever is studying it (ADR §10.4).
   * This collection has no TTL and must never acquire one.
   */
  trades: "trades",
  tradeLogs: "trade_logs",
  riskLogs: "risk_logs",
  /** Non-signal safety events, including paper broker reconciliation mismatches. */
  riskEvents: "risk_events",
  /** The option chain every 5 minutes, kept for research (PLAN.md 14.23). */
  optionChainSnapshots: "option_chain_snapshots",
  /** Every signal's conditions when it fired (PLAN.md 14.26) — PAPER database. */
  signalContexts: "signal_contexts",
  /** Lessons the operator applied to paper (PLAN.md 14.28) — PAPER database. */
  appliedLessons: "applied_lessons",
  /** The pre-market check, one per trading day (PLAN.md 20.11) — PAPER database. */
  preMarketChecks: "pre_market_checks",
  /** Lessons the judge tested, with their evidence (PLAN.md 14.27) — RESEARCH database. */
  lessons: "lessons",
  notifications: "notifications",
  /**
   * Trade cards (decided by the operator 2026-11-18): what to trade for each
   * approved entry — the contract, its buy price, stop and target. A read of
   * a decision already taken; nothing in the order path reads it. Kept as
   * long as the signals they describe.
   */
  tradeCards: "trade_cards",
  news: "news",
  brokerTokens: "broker_tokens",
  /**
   * Per-instance strategy state, so a restart resumes rather than restarts
   * (§0.5.6). One row per (strategy, symbol), overwritten on change.
   */
  strategyState: "strategy_state",
  settings: "settings",
  /**
   * Replay runs (Phase 4 Q2) — RESEARCH database only. Untimed, like
   * `trades`: a replay is research evidence and must not expire.
   */
  replayRuns: "replay_runs",
  /**
   * Pattern detections — the other axis of the pattern × strategy matrix
   * (RND_RESEARCH_SPECIFICATION §5.3). RESEARCH database only (Phase 5 D6).
   *
   * No TTL, for the same reason `trades` has none: this is the evidence every
   * later statistic is computed from.
   */
  patternObservations: "pattern_observations",
  /**
   * Detector definitions, one per (patternId, detectorVersion) — what each
   * version of each pattern meant (Phase 5 D5). RESEARCH database only.
   * No TTL: an observation outlives the code that produced it, and this is
   * how it can still be read.
   */
  patterns: "patterns",
  /**
   * Strategy experiments (ADR §10.1) — RESEARCH database only. Phase 6 keeps
   * its counterfactual runs here, `kind: "COUNTERFACTUAL"`, rather than in a
   * new collection for the same concept. Untimed: research evidence.
   */
  strategyExperiments: "strategy_experiments",
  /**
   * Research reports (ADR §10.1, spec §6.1) — RESEARCH database only. Daily,
   * weekly, monthly and quarterly research are this one collection, told
   * apart by `period`. Untimed, never edited: a revision is a new version.
   */
  researchReports: "research_reports",
  /**
   * The knowledge base's documents (ADR §10.1, Phase 10) — RESEARCH database
   * only. Derived from research records and rebuilt from them; never the
   * evidence itself. Untimed.
   */
  documents: "documents",
  /**
   * The research agent's answers (Phase 11 D7) — RESEARCH database only. One
   * per question asked: the question, its asOf, every tool call and the
   * answer with its verdict. Untimed, never edited. An analysis, not
   * evidence: never indexed into `documents` (design Q3).
   */
  agentAnswers: "agent_answers",
  /**
   * Backtests (ADR §10.1, Phase 13 D2) — RESEARCH database only. One parameter
   * set of one strategy over one window, normal or stressed costs, measured.
   * Untimed, never edited: the same request is the same fingerprint.
   */
  backtests: "backtests",
  /**
   * Strategy candidates (ADR §10.1, Phase 13 D1) — RESEARCH database only. A
   * replayable strategy and a declared grid of parameter variants, from a
   * registered hypothesis. Declared once, never edited.
   */
  strategyCandidates: "strategy_candidates",
  /**
   * Walk-forward results (ADR §10.1, Phase 13 D4) — RESEARCH database only. A
   * candidate walked forward: each fold's choice and test, the pooled
   * out-of-sample record. Untimed, never edited.
   */
  walkForwardResults: "walk_forward_results",
  /**
   * The day-context pipeline (operator decision 2026-11-28) — RESEARCH
   * database only, untimed. Headlines (title and link, never the article),
   * the event calendar, the US overnight move, the morning read of the
   * headlines and the day context built from them. Indexes:
   * `ensureNewsIndexes`.
   */
  newsItems: "news_items",
  marketEvents: "market_events",
  overnightMoves: "overnight_moves",
  morningReads: "morning_reads",
  dayContexts: "day_contexts",
} as const;

/** Retention windows (plan/07 §6) in seconds; configurable later if needed. */
const DAY = 86_400;
export const TTL = {
  marketTicks: 2 * DAY, // firehose: short retention, live value is in Redis
  tradeLogs: 90 * DAY,
  notifications: 90 * DAY,
  news: 30 * DAY,
  holdSignals: 30 * DAY, // HOLD rows only (operator decision 2026-07-05)
} as const;

/**
 * Create every plan/07 index, idempotently (createIndex is a no-op when the
 * index already exists). Called once at boot by the composition root.
 */
export async function ensureIndexes(db: Db): Promise<void> {
  await Promise.all([
    // users
    db
      .collection(COLLECTIONS.users)
      .createIndex({ email: 1 }, { unique: true }),

    // strategies
    db.collection(COLLECTIONS.strategies).createIndex({ ownerId: 1 }),
    db.collection(COLLECTIONS.strategies).createIndex({ enabled: 1 }),
    db.collection(COLLECTIONS.strategies).createIndex({ type: 1 }),

    // signals — split retention: HOLD rows expire, BUY/SELL are permanent
    db.collection(COLLECTIONS.signals).createIndex({ strategyId: 1, ts: -1 }),
    db.collection(COLLECTIONS.signals).createIndex({ symbol: 1, ts: -1 }),
    db.collection(COLLECTIONS.signals).createIndex({ ts: -1 }),
    db.collection(COLLECTIONS.signals).createIndex(
      { expireAt: 1 },
      { expireAfterSeconds: 0 }, // only HOLD docs carry expireAt (plan/07 §4)
    ),

    // paper_broker_orders — one per paper order; by time for reconciliation.
    db
      .collection(COLLECTIONS.paperBrokerOrders)
      .createIndex({ clientOrderId: 1 }, { unique: true }),
    db
      .collection(COLLECTIONS.paperBrokerOrders)
      .createIndex({ symbol: 1, filledAt: 1 }),
    db.collection(COLLECTIONS.paperBrokerOrders).createIndex({
      status: 1,
      type: 1,
      symbol: 1,
      recordedAt: 1,
      clientOrderId: 1,
    }),
    db.collection(COLLECTIONS.paperBrokerOrders).createIndex({ recordedAt: 1 }),

    // paper_reconciliations / paper_session_reports — read by session.
    db
      .collection(COLLECTIONS.paperReconciliations)
      .createIndex({ runId: 1 }, { unique: true }),
    db
      .collection(COLLECTIONS.paperReconciliations)
      .createIndex({ session: 1, ts: 1 }),
    db
      .collection(COLLECTIONS.paperSessionReports)
      .createIndex({ reportId: 1 }, { unique: true }),
    db
      .collection(COLLECTIONS.paperSessionReports)
      .createIndex({ session: 1, generatedAt: 1 }),

    // orders — the duplicate-execution backstop (plan/12 §6)
    db
      .collection(COLLECTIONS.orders)
      .createIndex({ signalId: 1 }, { unique: true }),
    db.collection(COLLECTIONS.orders).createIndex({ status: 1 }),
    db
      .collection(COLLECTIONS.orders)
      .createIndex({ strategyId: 1, createdAt: -1 }),

    // risk_events — durable system-level safety events.
    db
      .collection(COLLECTIONS.riskEvents)
      .createIndex({ riskEventId: 1 }, { unique: true }),
    db.collection(COLLECTIONS.riskEvents).createIndex({ session: -1, ts: -1 }),

    // pattern_observations — detections. No TTL: research evidence.
    //
    // Identity is all six fields. Dropping `detectorVersion` or `paramsKey`
    // would make a re-definition or a parameter sweep overwrite the evidence
    // earlier findings were built on, instead of sitting beside it.
    db.collection(COLLECTIONS.patternObservations).createIndex(
      {
        patternId: 1,
        detectorVersion: 1,
        paramsKey: 1,
        symbol: 1,
        interval: 1,
        ts: 1,
      },
      { unique: true, name: "observation_identity" },
    ),
    // strategy_experiments — one per experiment; findable by kind and result.
    db
      .collection(COLLECTIONS.strategyExperiments)
      .createIndex({ experimentId: 1 }, { unique: true }),
    db
      .collection(COLLECTIONS.strategyExperiments)
      .createIndex({ kind: 1, createdAt: -1 }),
    db
      .collection(COLLECTIONS.strategyExperiments)
      .createIndex({ fingerprint: 1 }),

    // research_reports — one per (period, date, symbol, version).
    db
      .collection(COLLECTIONS.researchReports)
      .createIndex({ reportId: 1 }, { unique: true }),
    db
      .collection(COLLECTIONS.researchReports)
      .createIndex(
        { period: 1, date: 1, symbol: 1, version: 1 },
        { unique: true, name: "report_identity" },
      ),
    // "Which reports read this session?" — what a revised bar reaches (§5.8).
    db
      .collection(COLLECTIONS.researchReports)
      .createIndex({ period: 1, sessions: 1 }),

    // strategy_candidates — by id, and by fingerprint (one declaration once).
    db
      .collection(COLLECTIONS.strategyCandidates)
      .createIndex({ candidateId: 1 }, { unique: true }),
    db
      .collection(COLLECTIONS.strategyCandidates)
      .createIndex({ fingerprint: 1 }),

    // walk_forward_results — by id, and every run of one candidate.
    db
      .collection(COLLECTIONS.walkForwardResults)
      .createIndex({ walkForwardId: 1 }, { unique: true }),
    db
      .collection(COLLECTIONS.walkForwardResults)
      .createIndex({ candidateId: 1, createdAt: 1 }),

    // backtests — by id, and by fingerprint (the same request, the same run).
    db
      .collection(COLLECTIONS.backtests)
      .createIndex({ backtestId: 1 }, { unique: true }),
    db.collection(COLLECTIONS.backtests).createIndex({ fingerprint: 1 }),

    // agent_answers — one per question; read back by id, by asOf, newest first.
    db
      .collection(COLLECTIONS.agentAnswers)
      .createIndex({ answerId: 1 }, { unique: true }),
    db
      .collection(COLLECTIONS.agentAnswers)
      .createIndex({ asOf: -1, createdAt: -1 }),

    // documents — one per research item; queried by facet and by text.
    db
      .collection(COLLECTIONS.documents)
      .createIndex({ docId: 1 }, { unique: true }),
    db
      .collection(COLLECTIONS.documents)
      .createIndex({ kind: 1, "subject.toDate": -1 }),
    db
      .collection(COLLECTIONS.documents)
      .createIndex({ "facets.symbols": 1, "subject.toDate": -1 }),
    db
      .collection(COLLECTIONS.documents)
      .createIndex({ "facets.patterns": 1, "subject.toDate": -1 }),
    db
      .collection(COLLECTIONS.documents)
      .createIndex({ "facets.strategies": 1, "subject.toDate": -1 }),
    db
      .collection(COLLECTIONS.documents)
      .createIndex({ "source.collection": 1, "source.id": 1 }),
    db
      .collection(COLLECTIONS.documents)
      .createIndex(
        { title: "text", text: "text" },
        { name: "document_text", weights: { title: 3, text: 1 } },
      ),

    // patterns — one definition per detector version.
    db
      .collection(COLLECTIONS.patterns)
      .createIndex(
        { patternId: 1, detectorVersion: 1 },
        { unique: true, name: "definition_identity" },
      ),
    // "What happened to this symbol that day" — the per-instrument read.
    db
      .collection(COLLECTIONS.patternObservations)
      .createIndex({ symbol: 1, ts: 1 }),
    // "Every occurrence of this pattern across every symbol" — one row of the
    // matrix, and the query the statistics engine runs most.
    db
      .collection(COLLECTIONS.patternObservations)
      .createIndex({ patternId: 1, detectorVersion: 1, ts: 1 }),
    db.collection(COLLECTIONS.orders).createIndex({ brokerOrderId: 1 }),
    db.collection(COLLECTIONS.orders).createIndex({ symbol: 1, createdAt: -1 }),

    // positions
    db.collection(COLLECTIONS.positions).createIndex({ status: 1 }),
    db.collection(COLLECTIONS.positions).createIndex({ symbol: 1, status: 1 }),
    db.collection(COLLECTIONS.positions).createIndex({ strategyId: 1 }),

    // pnl_snapshots — one row per scope per day (plan/07, added 2026-07-05)
    db
      .collection(COLLECTIONS.pnlSnapshots)
      .createIndex({ scope: 1, date: 1 }, { unique: true }),
    db.collection(COLLECTIONS.pnlSnapshots).createIndex({ date: -1 }),

    // market_ticks — firehose with TTL (plan/07 §6)
    db.collection(COLLECTIONS.marketTicks).createIndex({ symbol: 1, ts: -1 }),
    db
      .collection(COLLECTIONS.marketTicks)
      .createIndex({ createdAt: 1 }, { expireAfterSeconds: TTL.marketTicks }),

    // candles — one bar per symbol/interval/time (plan/07)
    db
      .collection(COLLECTIONS.candles)
      .createIndex({ symbol: 1, interval: 1, ts: 1 }, { unique: true }),

    // trades — completed outcomes. No TTL: this is the research dataset.
    db
      .collection(COLLECTIONS.trades)
      .createIndex({ tradeId: 1 }, { unique: true }),
    // The research read pattern: one strategy over a date range.
    db
      .collection(COLLECTIONS.trades)
      .createIndex({ strategyId: 1, entryTime: -1 }),
    db.collection(COLLECTIONS.trades).createIndex({ symbol: 1, entryTime: -1 }),
    db.collection(COLLECTIONS.trades).createIndex({ entryTime: -1 }),
    // Finding the open trade a fill belongs to — the hot path in the Trade
    // Engine, so it is indexed rather than scanned.
    db
      .collection(COLLECTIONS.trades)
      .createIndex({ status: 1, strategyId: 1, symbol: 1 }),
    // Every order folded into a trade (multikey), so an add or an earlier
    // exit leg is recognised after a restart too — not just the two below,
    // which still serve trades written before `orderIds` existed (L1).
    db.collection(COLLECTIONS.trades).createIndex({ orderIds: 1 }),
    // Restart-durable fill idempotency: find the trade an order's fill
    // already landed in, without scanning the research dataset.
    db.collection(COLLECTIONS.trades).createIndex({ entryOrderId: 1 }),
    db.collection(COLLECTIONS.trades).createIndex({ exitOrderId: 1 }),

    // orders — the Exit Engine's durable in-flight check (Phase 3 D3).
    db.collection(COLLECTIONS.orders).createIndex({ positionId: 1, status: 1 }),

    // replay_runs — one per run; findable by what was replayed.
    db
      .collection(COLLECTIONS.replayRuns)
      .createIndex({ runId: 1 }, { unique: true }),
    db.collection(COLLECTIONS.replayRuns).createIndex({ fingerprint: 1 }),
    db
      .collection(COLLECTIONS.replayRuns)
      .createIndex({ strategyId: 1, createdAt: -1 }),

    // strategy_state — one row per instance; the key IS the identity.
    db
      .collection(COLLECTIONS.strategyState)
      .createIndex({ strategyId: 1, symbol: 1 }, { unique: true }),

    // trade_logs
    db.collection(COLLECTIONS.tradeLogs).createIndex({ ts: -1 }),
    db.collection(COLLECTIONS.tradeLogs).createIndex({ strategyId: 1, ts: -1 }),
    db
      .collection(COLLECTIONS.tradeLogs)
      .createIndex({ createdAt: 1 }, { expireAfterSeconds: TTL.tradeLogs }),

    // risk_logs — append-only audit, retained
    db.collection(COLLECTIONS.riskLogs).createIndex({ ts: -1 }),
    db.collection(COLLECTIONS.riskLogs).createIndex({ decision: 1, ts: -1 }),
    db.collection(COLLECTIONS.riskLogs).createIndex({ strategyId: 1, ts: -1 }),

    // notifications
    db
      .collection(COLLECTIONS.notifications)
      .createIndex({ userId: 1, read: 1, createdAt: -1 }),
    db
      .collection(COLLECTIONS.notifications)
      .createIndex({ createdAt: 1 }, { expireAfterSeconds: TTL.notifications }),
    // Task 16.6: the recent list, and the once-only check by key.
    db.collection(COLLECTIONS.notifications).createIndex({ ts: -1 }),
    db
      .collection(COLLECTIONS.notifications)
      .createIndex({ dedupeKey: 1, outcome: 1 }, { sparse: true }),

    // trade_cards — one per approved entry, listed newest first
    db
      .collection(COLLECTIONS.tradeCards)
      .createIndex({ signalId: 1 }, { unique: true }),
    db.collection(COLLECTIONS.tradeCards).createIndex({ ts: -1 }),

    // news
    db
      .collection(COLLECTIONS.news)
      .createIndex({ symbols: 1, publishedAt: -1 }),
    db
      .collection(COLLECTIONS.news)
      .createIndex({ fetchedAt: 1 }, { expireAfterSeconds: TTL.news }),

    // broker_tokens
    db.collection(COLLECTIONS.brokerTokens).createIndex({ userId: 1 }),
    db.collection(COLLECTIONS.brokerTokens).createIndex({ expiresAt: 1 }),

    // settings
    db
      .collection(COLLECTIONS.settings)
      .createIndex({ scope: 1 }, { unique: true }),

    // news_items, market_events, overnight_moves, morning_reads, day_contexts
    ensureNewsIndexes(db),
  ]);
}

/**
 * The day-context pipeline's indexes, idempotently — called by
 * `ensureIndexes` and on its own by the research service, which must not
 * create the trading collections' indexes in the research database.
 */
export async function ensureNewsIndexes(db: Db): Promise<void> {
  await Promise.all([
    // news_items — one per canonical URL; read newest first, by stock.
    db
      .collection(COLLECTIONS.newsItems)
      .createIndex({ newsId: 1 }, { unique: true }),
    db.collection(COLLECTIONS.newsItems).createIndex({ publishedAt: -1 }),
    db
      .collection(COLLECTIONS.newsItems)
      .createIndex({ symbols: 1, publishedAt: -1 }),
    // market_events — the calendar loaded again adds nothing.
    db
      .collection(COLLECTIONS.marketEvents)
      .createIndex(
        { date: 1, kind: 1, title: 1 },
        { unique: true, name: "event_identity" },
      ),
    // overnight_moves, morning_reads, day_contexts — one per IST date.
    db
      .collection(COLLECTIONS.overnightMoves)
      .createIndex({ date: 1 }, { unique: true }),
    db
      .collection(COLLECTIONS.morningReads)
      .createIndex({ date: 1 }, { unique: true }),
    db
      .collection(COLLECTIONS.dayContexts)
      .createIndex({ date: 1 }, { unique: true }),
  ]);
}
