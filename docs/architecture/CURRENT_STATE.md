# Current State — Neelkanth Trader

**Status:** Audit baseline — Phase 0 durability work applied
**Audited against:** branch `new-ai-agent-v1` at `9c1a9bc`, working tree, 2026-09-23. **Phase 2 entries** — the Trade entity and entry ↔ exit linkage (§1, §2, §3.4, §3.5) — re-audited at `09e6e89`, 2026-10-03; **Phase 3's** — the exit engine (§1, §2, §4.1) — at `13d013f`; **Phase 4's** — replay (§1, §2, §4.2) — at `56a801c`; **Phase 13's** — backtest and walk-forward (§6) — at `04ddc3a`; **Phase 12's** — automated strategy hypotheses (§6) — at `e19b6bf`; **Phase 11's** — the AI research agent (§6) — at `9f26bc2`; **Phase 10's** — the research knowledge base (§6) — at `252ec49`; **Phase 9's** — periodic research (§6) — at `0205981`; **Phase 8's** — daily research (§1, §6) — at `11f9b1a`; **Phase 7's** — statistical gate (§1, §6) — at `c93a97b`; **Phase 6's** — counterfactual evaluation (§5.9, §6) — at `954ace2`; **Phase 5's** — pattern vocabulary (§1, §6) — at `9314c60`; every other entry still stands at `9c1a9bc`
**Execution order:** [PLAN.md](../PLAN.md) — this document says what exists, never what to build next
**Governed by:** [ARCHITECTURE_DECISION.md](ARCHITECTURE_DECISION.md)

This document records what the repository actually contains, as opposed to what the architecture describes. It exists because the two architecture documents are forward-looking by design, and a plan that quietly assumes unbuilt infrastructure is worse than no plan.

Every gap below is recorded, not fixed, **except** the three Phase 0 owns — the session flush (§5.1), the daily-loss counter (§5.2) and strategy state across a restart (§5.7, §5.8) — which are repaired and marked so. Everything else remains an entry, not a task.

### Component status vocabulary

| Status             | Meaning                                                                     |
| ------------------ | --------------------------------------------------------------------------- |
| `EXISTS`           | Present, wired, and behaving as intended                                    |
| `PARTIALLY EXISTS` | Present and working, but materially narrower than the architecture requires |
| `BROKEN`           | Present and wired, but does not do what it appears to do                    |
| `MISSING`          | Not present in any form                                                     |

`BROKEN` is a distinct category on purpose. The components in §5 were each constructed, referenced and covered by tests, and still did not work in production. Three are now repaired (§5.1, §5.2, §5.7); three remain (§5.3, §5.4, §5.5).

### Audit rule

Every claim here is verified against the **working branch** at the time of writing. A ZIP export, a stale clone or a prior conversation is not evidence. This rule exists because `packages/engines/src/exit/` was previously believed absent from a snapshot while being present and wired in the repository.

---

## 1. Summary

| Gap                                     | Status             |
| --------------------------------------- | ------------------ |
| Historical 5m ingestion                 | `PARTIALLY EXISTS` |
| Date-range candle query                 | `EXISTS` ✅        |
| Candle provenance                       | `EXISTS` ✅        |
| Completed Trade entity                  | `EXISTS` ✅        |
| Entry ↔ exit linkage                    | `EXISTS` ✅        |
| Exit lifecycle completeness             | `EXISTS` ✅        |
| Session flush / `pollSession`           | `EXISTS` ✅        |
| Flush depends on a correct holiday list | `MISSING` guard    |
| Daily-loss restart persistence          | `EXISTS` ✅        |
| Strategy one-shot latch vs risk blocks  | `EXISTS` ✅        |
| Strategy state survives restart         | `EXISTS` ✅        |
| Deterministic replay coverage           | `EXISTS` ✅        |
| Pattern vocabulary                      | `EXISTS` ✅        |
| Statistical gate                        | `EXISTS` ✅        |
| Daily R&D                               | `EXISTS` ✅        |
| AI research agent                       | `MISSING`          |
| Environment separation (R&D/Paper/Live) | `PARTIALLY EXISTS` |
| Per-strategy PnL snapshots              | `BROKEN`           |
| Signal outcome recording                | `BROKEN`           |
| Daily PnL snapshot durability           | `BROKEN`           |

**There is deliberately no phase column.** Which phase closes a gap is an ordering decision, and ordering has exactly one home: [PLAN.md](../PLAN.md). A second copy here is how a document whose job is "what exists" quietly becomes a third roadmap.

Entries are trading-platform defects as well as research dependencies; both are recorded here because a defect in the trading path distorts the very evidence the research system is meant to consume.

**✅ The session flush is repaired** — Phase 0, see §5.1. It was a hard prerequisite for Phase 1: backfilling historical candles over a still-broken aggregator creates two data-quality problems in one collection, each masking the other ([../design/PHASE_1_HISTORICAL_DATA.md §1](../design/PHASE_1_HISTORICAL_DATA.md)). That prerequisite is now met. §5.6 records the one residual case the repair deliberately does not cover.

---

## 2. Subsystem status

| Subsystem                          | Status             | Note                                                                 |
| ---------------------------------- | ------------------ | -------------------------------------------------------------------- |
| Market data ingestion (live ticks) | `EXISTS`           | Monotonic guard, per-symbol; ticks deliberately not written to Redis |
| Candle aggregation                 | `PARTIALLY EXISTS` | 2 of 5 supported intervals built at runtime; flushed at close (§5.1) |
| Candle storage                     | `EXISTS`           | Rank-conditional upsert, range query, provenance                     |
| Historical data                    | `PARTIALLY EXISTS` | Provider + validation built; no backfill job (needs §3.1 Q1)         |
| Indicator engine                   | `EXISTS`           | Deterministic, warm-up from stored candles                           |
| Strategy engine                    | `PARTIALLY EXISTS` | 8 of a planned 9; state + one-shot latch survive a restart (§5.7)    |
| Risk engine                        | `EXISTS`           | Five checks, fail-closed; daily loss is durable per IST day (§5.2)   |
| Order manager                      | `EXISTS`           | Unique `signalId` index as the duplicate-execution backstop          |
| Position engine                    | `EXISTS`           | Fill projection, idempotent, reversal-aware                          |
| Exit engine                        | `EXISTS`           | Six exit reasons; durable guard; retries a blocked exit              |
| Trade entity                       | `EXISTS`           | One trade per position lifecycle; restart-idempotent; costs separate |
| PnL                                | `PARTIALLY EXISTS` | Global scope works; per-strategy is empty                            |
| Broker abstraction                 | `EXISTS`           | One contract, three implementations                                  |
| Event bus                          | `EXISTS`           | In-process by default; Redis path present but unused                 |
| Deterministic replay               | `EXISTS`           | Whole machine, from ticks or stored bars; manifest and fingerprint   |
| R&D platform                       | `MISSING`          | —                                                                    |
| AI / RAG                           | `MISSING`          | —                                                                    |

---

## 3. The blocking chain

These five gaps are strictly sequential. Nothing in the R&D specification can begin before the first is closed.

**Progress:** §3.4 and §3.5 are closed by Phase 2 — the Trade and its linkage. §3.2 and §3.3 are closed — the storage and provenance foundation, which depends on nothing the broker has to tell us. §3.1 is now partially closed: the fetch path and its validation exist and are tested offline. What remains is the backfill job, and it is blocked on the vendor questions in [../design/PHASE_1_HISTORICAL_DATA.md §10.1](../design/PHASE_1_HISTORICAL_DATA.md) — specifically Q1, the page size — not on engineering.

### 3.1 Historical 5-minute ingestion

- **Current state:** `PARTIALLY EXISTS`. A bar can now be fetched, normalized and validated; nothing yet drives that over a date range and writes the result.
- **Evidence:** `HistoryProvider` ([packages/broker/src/history-provider.ts](../../packages/broker/src/history-provider.ts)) is a capability interface — `Broker` was deliberately not widened — implemented by `FyersHistoryProvider` ([packages/broker/src/fyers-history.ts](../../packages/broker/src/fyers-history.ts)), which calls `/data/history` with day-granular paging, sequential requests through the shared rate-limit seam, and bounded retry that skips 401/400. Bars are validated by [packages/core/src/bar-validation.ts](../../packages/core/src/bar-validation.ts) and stamped `BROKER_HISTORICAL`. **What is still missing is the backfill job** ([../design/PHASE_1_HISTORICAL_DATA.md](../design/PHASE_1_HISTORICAL_DATA.md) D6, task 1.10): no operator command exists, and `maxDaysPerRequest` has no default because it is an unmeasured vendor fact (Q1), so nothing can be run end to end yet.
- **Why it matters:** Every phase from 1 onward consumes historical candles. Without this, the research system has no input at all, and "analyse one historical trading day" is not an executable instruction.
- **Dependencies:** The remaining work depends on task 1.8 — one real FYERS call to answer Q1–Q5.
- **Planned phase:** 1.
- **Out of scope for the documentation task.**

### 3.2 Date-range candle query — CLOSED

- **Original state:** `MISSING`. The repository exposed only `upsert` and `loadRecent(limit)`, so a replay harness could not ask for "a trading day" — `loadRecent` answers "the last N bars", which is the wrong question for research.
- **Fix:** `CandlesRepository.findRange(symbol, interval, fromTs, toTs)` ([candles-repository.ts](../../packages/db/src/candles-repository.ts)), half-open `[from, to)` so consecutive day requests tile exactly. Served by the existing unique index `{symbol, interval, ts}` — equality prefix plus range — so no new index.
- **Status:** `EXISTS`. Design D4.

### 3.3 Candle provenance — CLOSED

- **Original state:** `MISSING`. `CandleSchema` was `{symbol, interval, open, high, low, close, volume, ts}` — no `source`, no ingestion version — so a broker-fetched bar and a tick-aggregated bar were indistinguishable, and the idempotent upsert meant one silently overwrote the other. Closing 3.1 first would have actively created that problem, against [ARCHITECTURE_DECISION.md §7](ARCHITECTURE_DECISION.md)'s rule that data sources are never silently mixed.
- **Fix:** `CandleSourceSchema` (`LIVE_TICK` / `BROKER_HISTORICAL` / `REPLAY` / `IMPORTED_DATA`) plus `ingestedAt` and `ingestionVersion` ([market.ts](../../packages/core/src/market.ts)). `source` is **defaulted**, not required, so every bar already in Mongo still parses — a required field would have thrown on the first indicator warm-up after deploy. On the TypeScript output type it is required, so every producer must declare provenance; the aggregator stamps `LIVE_TICK`, the only thing it can produce.
- **Precedence:** `CANDLE_SOURCE_RANK` plus a conditional upsert means a write can never demote the stored bar — the broker's record overwrites ours, ours never overwrites the broker's ([candles-repository.ts](../../packages/db/src/candles-repository.ts)). Legacy bars carry no `sourceRank`, and in Mongo a missing field does not match `$lte`, so absence is treated as `LIVE_TICK` rather than falling through to an insert the unique index would refuse.
- **Status:** `EXISTS`. Design D2 and D3.

### 3.4 Completed Trade entity — CLOSED

- **Original state:** `MISSING`. `trade_logs` was declared with three indexes and a 90-day TTL and never read or written; there was no Trade schema, repository, insert site or `/trades` route.
- **Fix:** `TradeSchema` and `applyTradeFill` ([packages/core/src/trade.ts](../../packages/core/src/trade.ts)), persisted to the untimed `trades` collection by [packages/db/src/trades-repository.ts](../../packages/db/src/trades-repository.ts), projected from `ORDER_FILLED` by the Trade Engine ([packages/engines/src/trade/trade-engine.ts](../../packages/engines/src/trade/trade-engine.ts)) beside the Position Engine, and read through `GET /trades`. A trade opens on the entry FILL, never the signal; a reversal is two trades with the order's cost split by quantity; a partial exit is one trade with a weighted exit price; `grossPnl`, `charges`, `slippage` and `netPnl` are stored side by side.
- **Idempotent across a restart:** every order folded into a trade is recorded (`orderIds`), so a redelivered fill — any leg — is recognised after the in-memory guard is gone. Fills are applied one at a time in the order published; the first end-to-end test found them applied in the order their writes returned, which recorded a round trip backwards.
- **`trade_logs` stays unused**, enforced by a test rather than a grep.
- **Status:** `EXISTS`. Phase 2 — [../design/PHASE_2_TRADE_LIFECYCLE.md](../design/PHASE_2_TRADE_LIFECYCLE.md); its §5.7 records the limits still standing, notably that a reversal's two documents are not written atomically.

### 3.5 Entry ↔ exit linkage — CLOSED

- **Original state:** `MISSING`. The Position carried no order ids and the Order no `positionId`; "what did this trade make, and why did it end?" was a join with no foreign key, inferred from `closedAt`, and `slippage` was discarded.
- **Fix:** the Trade names both orders, both signals and the position (`entryOrderId`, `exitOrderId`, `entrySignalId`, `exitSignalId`, `positionId`), so `Signal → Order → Trade → Position` is navigable from the trade. `exitReason` is recorded from whoever closed the position — never inferred — and `strategyVersion`, the entry bar's provenance and its volume quality are copied forward Signal → Order → `ORDER_FILLED` → Trade. Every strategy is versioned: declared, or derived from the rule that decides.
- **Remaining gap:** the Order still has no `positionId`, so the order → position edge exists only through the trade. The Exit Engine's durable in-flight check needs it; that is Phase 3 (D3).
- **Status:** `EXISTS`.

---

## 4. Partially exists

### 4.1 Exit engine — CLOSED

- **Original state:** `PARTIALLY EXISTS`. Three triggers — stop, target, square-off — with no strategy exit, no time exit, no trailing stop, an in-memory-only guard, and square-off forced on every position.
- **Now:** [packages/engines/src/exit/exit-engine.ts](../../packages/engines/src/exit/exit-engine.ts) produces `STOP_LOSS`, `TAKE_PROFIT`, `TIME_EXIT`, `SESSION_CLOSE` and `MANUAL_EMERGENCY`; the Strategy Runner produces `STRATEGY_EXIT` from an explicit exit verdict. Per-strategy `exitRules` add a time limit, a trailing stop, and an opt-out from square-off behind step-up; since PLAN.md 14.48.5 also a strategy's own square-off minute (`squareOffAt`) and `checkpoints: false`, which keeps the 14.17/14.19 checkpoints off its positions — a later minute or declining checkpoints also behind step-up. A bar is judged against the levels it opened with, and a trail moves only afterwards. The guard consults open exit orders by `positionId` after a restart, and a blocked exit is retried rather than left orphaned.
- **Evidence:** six entries end as six closed Trades with six different reasons and nothing open, against the real engines ([exit-completeness.test.ts](../../packages/engines/src/exit/exit-completeness.test.ts)).
- **Remaining:** `BROKER_RECONCILIATION` has no producer (it belongs with reconciliation); a derivative strategy cannot exit by verdict; no scale-out. See [../design/PHASE_3_EXIT_LIFECYCLE.md](../design/PHASE_3_EXIT_LIFECYCLE.md) §8.1.
- **Status:** `EXISTS`.

### 4.2 Deterministic replay coverage — CLOSED

- **Original state:** `PARTIALLY EXISTS` — a real harness over a smaller machine than production: no exits, no market-data path, a hard-coded market view, no Trades, one synthetic day, no entry point.
- **Now:** [apps/api/src/golden/pipeline.ts](../../apps/api/src/golden/pipeline.ts) runs the whole machine — market data, session, bias, indicators, strategy, exits, risk, orders, positions, Trades, P&L — from ticks or from stored bars, across trading days. [apps/api/src/replay/run.ts](../../apps/api/src/replay/run.ts) replays one strategy over stored bars and returns a manifest (dataset, strategy version, seed, model versions) and a fingerprint; [apps/api/src/replay/store.ts](../../apps/api/src/replay/store.ts) reads `candles` and keeps the run in `replay_runs`, touching nothing else; [apps/api/scripts/replay.mts](../../apps/api/scripts/replay.mts) is the operator entry point. Re-audited at `56a801c`.
- **Evidence:** a real NIFTY week and month, each replayed twice with identical fingerprints ([../design/PHASE_4_DETERMINISTIC_REPLAY.md](../design/PHASE_4_DETERMINISTIC_REPLAY.md) §7); trading collections proven byte-identical across a run.
- **Remaining:** derivative and option-chain strategies cannot be replayed (no contract or chain history); index P&L is in points. See the design's §7.
- **Status:** `EXISTS`.

### 4.3 Environment separation

- **Current state:** `PARTIALLY EXISTS`.
- **Evidence:** One axis only — `BROKER_MODE=paper|live` ([packages/config/src/index.ts](../../packages/config/src/index.ts)), stamped onto orders and positions as `mode`. No `APP_ENV`, no `PAPER_TRADING_ENABLED`, no `LIVE_TRADING_ENABLED`, no `BROKER_ORDER_ENABLED`. One Mongo database ([packages/db/src/client.ts](../../packages/db/src/client.ts)), one Redis URL with four connections, and **no environment component in any Redis key** ([packages/redis/src/keys.ts](../../packages/redis/src/keys.ts)). In paper mode with FYERS credentials present, [apps/api/src/composition-root.ts](../../apps/api/src/composition-root.ts) builds a deliberate hybrid: live FYERS market data spliced onto paper execution — which is why `mode` is injected explicitly and must never be inferred from the wired broker object.
- **Why it matters:** [ARCHITECTURE_DECISION.md §8](ARCHITECTURE_DECISION.md) requires separate databases and separate Redis instances per environment. Today paper and live rows share collections, separated only by a field.
- **Planned phase:** Not a research dependency; sequenced with the first R&D deployment.

### 4.4 Strategy and interval coverage

- **Current state:** `PARTIALLY EXISTS`. Four strategies of a planned nine — `EMA_CROSSOVER`, `RSI`, `ORB`, `INDEX_OPTION_MOMENTUM` ([packages/strategies/src/index.ts](../../packages/strategies/src/index.ts)). Two candle intervals of five supported — `MARKET_INTERVALS = ["1m", "5m"]` ([apps/api/src/engines/runtime.ts:89](../../apps/api/src/engines/runtime.ts#L89)).
- **Why it matters:** Counterfactual evaluation (Phase 6) compares strategies against one another. Four is enough to start and is worth noting when reading any comparison table.

---

## 5. Broken

Each of these was constructed, referenced, and did not do what its presence implies. §5.1 is repaired; §5.2–5.5 stand. §5.6 is a new finding from the Phase 0 repair.

### 5.1 Session flush never ran — FIXED in Phase 0

- **Original evidence:** `MarketDataEngine.pollSession()` was called only from within its own module and its unit test. Production never called it — the runtime evaluates session state through its own `SessionManager` on a 15-second timer and publishes the open/close events itself.
- **Correction to the original entry.** The first pass recorded this as "each session's final partial bar is never persisted". That was imprecise in a way that understated one risk and overstated another. What actually happened:
  - The bar stayed open in the aggregator. The **next session's first tick** pushed the bucket forward, which finalised and persisted it — carrying _yesterday's_ timestamp.
  - So it was lost outright only when the process restarted overnight. Otherwise it was persisted roughly seventeen hours late.
  - And on that late path it was also **published as `CANDLE_CLOSED` into a live, open market**. The runtime's handler feeds every closed bar to `exitEngine.onCandleClosed` — which judges stops and targets against it — as well as to `lastPrices`, the indicator engine and the strategy runner. A day-old bar arriving at 09:15 is not a stale cache entry; it is a trading input.
- **Why it mattered for research:** the dataset would have been missing its last bar of every session in which the process restarted, and would otherwise carry bars whose persistence order does not match their session.
- **Root cause:** two session drivers. The engine held a `SessionManager` — the runtime injected _its own instance_ — and `SessionManager.evaluate()` consumes the open/close edge. Had anything ever called `pollSession`, it would have eaten the transition the runtime's `MARKET_OPEN`/`MARKET_CLOSE` publishing depends on, and those events would have stopped silently.
- **Fix:** `MarketDataEngine.flushOpenBars()` persists and publishes every open bar and holds no session state. The runtime calls it inside the `marketClosed` branch of `syncSession`, before publishing `MARKET_CLOSE` and before the PnL snapshot. The dead `pollSession`, and the now-unused `session` and `exchange` dependencies, are removed — one session driver, no shared stateful manager. See [market-data-engine.ts](../../packages/engines/src/market-data/market-data-engine.ts) and [runtime.ts](../../apps/api/src/engines/runtime.ts).
- **Status:** `EXISTS`. Six tests cover flush, multi-symbol/multi-interval flush, idempotency, the empty case, error routing, and the absence of a second session driver.

### 5.2 Daily-loss counter resets on restart — FIXED in Phase 0

- **Original evidence:** `readDailyRealizedLoss` read in-memory state — `Math.max(0, -positionEngine.realizedPnl())` — and that counter is zeroed on market open.
- **Consequence:** a mid-session restart made the daily-loss gate forget the day's losses entirely, so the machine started the afternoon believing it was flat. The limit that exists to stop a bad day compounding was the one thing a crash reset.
- **Fix:** [`DailyLossLedger`](../../packages/engines/src/risk/daily-loss-ledger.ts) persists the realized figure to `risk:dailyLoss:<istDate>` — the key the namespace table had reserved and nothing used — and boot restores it through `PositionEngine.seedDailyRealized`. `PositionEngine` remains the single authority for the number; the ledger owns only its durability.
- **The decision worth knowing:** an unknown day **throws** rather than reporting zero, and the Risk Engine turns that into a fail-closed block. Zero and "unknown" are opposite facts, and a gate that cannot tell them apart waves through exactly the trades it exists to stop. The write side is asymmetric for the same reason: a failed write is reported and swallowed, because the in-memory counter is still correct for this process, while a failed read is fatal.
- **Deliberately partial:** only the GLOBAL counter is restored. Per-strategy realized P&L stays §5.3's gap rather than being seeded with a fabricated split.
- **Risk books (PLAN.md 14.48.4):** a strategy may name a risk book (`StrategyConfig.riskBook`; today only `VIRTUAL_BOOK`), a second money envelope beside the global one ([risk-book.ts](../../packages/core/src/risk-book.ts)). The Risk Engine checks a book's entries against the book alone. The global gates — this daily loss, the loss guards, the open count, the account's capital — read without the book's trades and positions: its realized P&L is subtracted from the ledger's figure, taken from the durable trades record, so a restart keeps the split ([risk-books.ts](../../apps/api/src/engines/risk-books.ts)). The kill switch and PAUSE stay account-wide.
- **Status:** `EXISTS`. 13 tests in [daily-loss-ledger.test.ts](../../packages/engines/src/risk/daily-loss-ledger.test.ts), including the end-to-end restart and the refusal to report a loss for a different IST day than the ledger holds.

### 5.3 Per-strategy PnL snapshots are structurally empty

- **Evidence:** The runtime supplies `byStrategy: new Map()` to `getRealized()` ([apps/api/src/engines/runtime.ts:366](../../apps/api/src/engines/runtime.ts#L366)) despite `realizedPnlForStrategy()` existing on the position engine.
- **Consequence:** Per-strategy snapshot rows are written with empty values. Only the global scope is populated.
- **Why it matters:** Per-strategy history is exactly what strategy comparison research needs.

### 5.4 Daily PnL snapshot is not durable

- **Evidence:** `pnl.snapshot()` fires only on the market-closed transition inside the 15-second session sync.
- **Consequence:** If the process is not running at 15:30 IST, that trading day's snapshot row is never written, and nothing backfills it.

### 5.5 Signal outcomes are never recorded

- **Evidence:** `SignalSchema` declares `outcome` and `rejectReason`, and [packages/db/src/signals-repository.ts](../../packages/db/src/signals-repository.ts) exposes `insert` plus four read methods — there is no update path. Risk decisions land in a separate `risk_logs` collection, joinable only by `signalId`.
- **Consequence:** The signal record never learns what happened to it.
- **Why it matters:** `Signal → Outcome` is a link in the research chain in [RND_RESEARCH_SPECIFICATION.md §6.2](RND_RESEARCH_SPECIFICATION.md).

### 5.6 New finding — the flush depends on a correct session calendar

Found while repairing §5.1, and deliberately **not** fixed with it.

- **Evidence:** `ingestRaw` ([market-data-engine.ts](../../packages/engines/src/market-data/market-data-engine.ts)) has no session gate — it aggregates whatever the feed delivers, whenever it arrives. The flush is driven by `evaluation.marketClosed`, which fires only on a genuine open→closed transition.
- **Consequence:** on a day the settings' `marketHolidays` wrongly marks as a holiday, `SessionManager` reports `closed` all day, so there is no open→closed edge and no flush — while ticks still aggregate normally. The §5.1 carry-over returns for exactly that day.
- **Why it is narrow:** it requires the holiday list to disagree with the exchange. A genuinely closed exchange sends no ticks, so nothing accumulates.
- **Why it is real:** the holiday list is hand-maintained in the global settings document, and a wrong entry is silent in both directions.
- **Status:** `MISSING` guard, recorded not fixed. Widening the Phase 0 repair to cover it would mean adding a session gate to the tick path — a behaviour change to live ingestion, which is outside the scope fence in [RND_RESEARCH_SPECIFICATION.md Phase 0](RND_RESEARCH_SPECIFICATION.md).
- **Planned phase:** unscheduled. Candidates when it is taken up: gate `ingestRaw` on session phase, or make the flush time-driven rather than edge-driven.

### 5.7 The one-shot latch was spent by emission, not by a fill — FIXED in Phase 0

- **Original evidence:** `orb.analyze()` set `state.enteredUp = true` on the bar it proposed the entry, before anything downstream had seen the signal.
- **Consequence:** the Risk Engine blocking that signal — a stale market view at 09:20, say — consumed ORB's single daily entry. The strategy then held for the rest of the session, indistinguishable from the outside from a day on which no breakout ever happened.
- **Why `analyze` could not fix it alone:** it is pure and synchronous by contract, so it cannot know whether an order filled. But it also cannot simply omit the mark, or it re-proposes on every bar while the first order is still in flight.
- **Fix:** the latch has three states, not two — `none → proposed → entered`. `analyze` moves it to `proposed`; the new `onSignalOutcome` hook on [the strategy contract](../../packages/strategies/src/contract.ts) moves it to `entered` on a confirmed fill or back to `none` on anything else. The runner routes `RISK_BLOCKED`, `ORDER_REJECTED`, `ORDER_FILLED` and its own below-threshold drops back to the emitting instance. Because `ORDER_FILLED` carries no `signalId`, the link is two hops through `ORDER_PLACED`.
- **The direction it fails in:** a proposal whose verdict never arrives stays `proposed` for the session. A trade not taken costs an opportunity; a trade taken twice costs money.
- **Status:** `EXISTS`. 9 tests in [orb-latch.test.ts](../../packages/strategies/src/orb-latch.test.ts) and 10 in [signal-outcome.test.ts](../../packages/engines/src/strategy/signal-outcome.test.ts).

### 5.8 Strategy state did not survive a restart — FIXED in Phase 0

- **Original evidence:** `StrategyDefinition` had no snapshot or restore hook, and `registry.instantiate` closed over a state built fresh by `init()` on every boot. Nothing read or wrote it.
- **Consequence:** a restarted process came back believing nothing had happened yet — including that today's one-shot entry had not been taken.
- **Fix:** optional `snapshot`/`restore` on the contract, stored in the `strategy_state` collection by [`StrategyStateRepository`](../../packages/db/src/strategy-state-repository.ts), keyed `(strategyId, symbol)` and written only when the serialized snapshot changes.
- **What it refuses:** a snapshot whose `type` or `stateVersion` does not match is declined loudly and the instance starts cold. A snapshot is an opaque blob whose meaning lives entirely in the code that wrote it; reading one into a later build whose fields mean something else produces a running strategy with plausible state and no error anywhere.
- **Deliberately partial, and this is the interesting part:** anything DERIVABLE from the candle window is recomputed, not stored. ORB already reads its opening range out of the window rather than accumulating it, precisely so a process starting at 11:20 is not left holding null all day. Only what cannot be derived is persisted — whether today's entry was taken, and the previous bar's indicator values mid-cross.
- **Status:** `EXISTS`. 7 tests in [strategy-state.test.ts](../../packages/engines/src/strategy/strategy-state.test.ts), covering the restart, both refusals, and the no-op write.

### 5.9 A strategy with no indicators never ran on its own — FIXED in Phase 6

- **Original evidence:** the Indicator Engine returned before publishing `INDICATORS_UPDATED` for a series with no indicator registered, and the Strategy Runner decides only on that event. `ORB` at its defaults declares no indicators.
- **Consequence:** ORB was consulted only when another strategy happened to register an indicator on the same symbol. Alone, it emitted nothing — not even a HOLD — while `ORB_BREAKOUT` occurred 58 times in a real NIFTY month. The golden fixture runs only EMA and RSI, so nothing caught it; Phase 6's counterfactual did (design finding F2).
- **Fix:** `IndicatorEngine.track` and a shared [`provisionSeries`](../../packages/engines/src/indicators/register-spec.ts), which the runtime and the replay both call: a series a strategy is registered on publishes on every closed bar, empty when it needs no indicator. An untracked series still publishes nothing.
- **Changes live behaviour:** ORB alone on a symbol now trades where it sat silent. Chosen by the operator over leaving it (Phase 6, task 6.7).
- **Status:** `EXISTS`. Tests in [indicator-engine.test.ts](../../packages/engines/src/indicators/indicator-engine.test.ts) and [run.test.ts](../../apps/api/src/replay/run.test.ts) (ORB alone decides every bar); three mutants killed.

---

## 6. Missing R&D subsystems

Recorded for completeness. None of these exist in any form, and each is gated on the blocking chain in §3.

Backtest and walk-forward validation left it at Phase 13: [apps/api/src/backtest/](../../apps/api/src/backtest) declares candidates from registered hypotheses, backtests a parameter set with the §8.1 metrics under normal and stressed costs, walks a candidate forward — parameters chosen on three months' training, tested on the month after, beside the configured strategy — and gates it PASS or FAIL, each criterion with its value ([../design/PHASE_13_BACKTEST_WALK_FORWARD.md](../design/PHASE_13_BACKTEST_WALK_FORWARD.md) §7). On the stored year no candidate passes. Automated strategy hypotheses left it at Phase 12: the agent proposes hypotheses — a cell, or a parameter variant of a replayable strategy, each resting on checked evidence — and the operator registers them through `hypotheses.mts register-proposals`, the in-sample window exactly what the agent could see and the out-of-sample window after it; a test waits for its window to close ([../design/PHASE_12_AUTOMATED_HYPOTHESIS.md](../design/PHASE_12_AUTOMATED_HYPOTHESIS.md) §7). Nothing creates a strategy. The AI research agent left it at Phase 11: [apps/api/src/agent/](../../apps/api/src/agent) answers a research question as of a date through six read-only tools over the read models, every claim citing the tool calls behind it and checked — each number must be in the evidence it cites — with the context of each call rendered by code; every answer kept in `agent_answers` and auditable without the model; it refuses to start beside a production secret. Claude, or OpenAI, DeepSeek or Gemini through one adapter ([../design/PHASE_11_AI_RESEARCH_AGENT.md](../design/PHASE_11_AI_RESEARCH_AGENT.md) §7). The research knowledge base left it at Phase 10: [apps/api/src/knowledge/](../../apps/api/src/knowledge) renders every research record into a `documents` index — idempotently, a revised source re-indexing exactly its documents — searchable by facet, by text and by session similarity, never past an `asOf`, and answers the agent's read models (findPatterns, tradeHistory, strategyMatrix, experimentHistory, similarSessions) with n, dates, versions, data version and cost models on every answer ([../design/PHASE_10_KNOWLEDGE_BASE.md](../design/PHASE_10_KNOWLEDGE_BASE.md) §7). Embeddings are deferred. Weekly, monthly and quarterly aggregation left it at Phase 9: [apps/api/src/research/](../../apps/api/src/research) builds trading-calendar windows from a declared calendar, states coverage — gaps and unexpected days — and answers each window's questions from the daily reports, recomputing the windows a revision reaches ([../design/PHASE_9_PERIODIC_RESEARCH.md](../design/PHASE_9_PERIODIC_RESEARCH.md) §7). Daily research records left it at Phase 8: [apps/api/src/research/](../../apps/api/src/research) researches each completed trading day per instrument — features, patterns compared across strategies, each strategy's day, Trade evidence, chart specifications — fingerprints the bars it read, and recomputes as new versions the reports a revised bar reaches, in `research_reports` ([../design/PHASE_8_DAILY_RESEARCH.md](../design/PHASE_8_DAILY_RESEARCH.md) §6). The statistical gate and hypothesis registry left it at Phase 7: [apps/api/src/validation/](../../apps/api/src/validation) registers claims before they are tested, tests each once out of sample under pinned versions, refuses samples below 30, judges with intervals and exact or z-test p-values, corrects a family with Holm, and renders no finding without its context ([../design/PHASE_7_STATISTICAL_VALIDATION.md](../design/PHASE_7_STATISTICAL_VALIDATION.md) §6). Counterfactual strategy evaluation left it at Phase 6: [apps/api/src/counterfactual/](../../apps/api/src/counterfactual) replays every eligible strategy alone per symbol over the same stored market, lists the rest with their reason, attributes each pattern occurrence to each strategy's behaviour, and keeps the matrix in `strategy_experiments` ([../design/PHASE_6_COUNTERFACTUAL_EVALUATION.md](../design/PHASE_6_COUNTERFACTUAL_EVALUATION.md) §7). The pattern vocabulary left this table at Phase 5: [packages/patterns](../../packages/patterns) holds five versioned detectors, [packages/engines/src/patterns/](../../packages/engines/src/patterns) the sweep, and `patterns` / `pattern_observations` the catalogue and evidence, written only by [apps/api/src/patterns/sweep-store.ts](../../apps/api/src/patterns/sweep-store.ts) ([../design/PHASE_5_PATTERN_VOCABULARY.md](../design/PHASE_5_PATTERN_VOCABULARY.md) §6).

| Subsystem                   | Phase                  |
| --------------------------- | ---------------------- |
| RAG / embeddings            | deferred (Phase 10 Q1) |
| Strategy promotion pipeline | 15                     |

---

## 7. Documentation debt

- **The `plan/` documentation spine was deleted** in commit `c158458`, removing 29 markdown files. Roughly 900 `plan/NN §X` citations remain in source comments, across configuration, broker, Redis keyspace, settings, CI and the root package manifest. These are resolved through the bridge table in [../README.md](../README.md) rather than by editing the comments. The originals remain recoverable from `c158458^`.
- **`task.md`, `ImproveRedis.md` and the root architecture drafts** were removed in `250e279`; their content is recoverable from `7d63bdc`. Execution order now lives in [PLAN.md](../PLAN.md) alone.

---

## Related documents

- [PLAN.md](../PLAN.md) — **the single execution authority**: what to build now, and in what order
- [ARCHITECTURE_DECISION.md](ARCHITECTURE_DECISION.md) — architectural authority
- [RND_RESEARCH_SPECIFICATION.md](RND_RESEARCH_SPECIFICATION.md) — the research system and its phases
- [../README.md](../README.md) — documentation index and the `plan/NN` citation bridge
