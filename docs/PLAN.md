# Algo Trade Development Plan

> **SINGLE EXECUTION PLAN**
>
> This document is the only document that defines implementation order and the
> next engineering task. See [§29](#29-document-roles) for how it relates to the
> architecture and research specifications.

---

## 1. Mission

Build a reliable algorithmic trading platform where:

```text
Market Data → Candle → Indicator → Strategy → Signal → Risk → Order
→ Broker → Fill → Position → Trade → P&L → Research → AI
```

The system must establish trustworthy trading evidence before introducing AI
research automation.

---

## 2. Non-negotiable rules

1. Strategy never places orders directly.
2. Risk Engine always runs before execution.
3. AI never places broker orders.
4. Frontend never performs trading logic.
5. Paper and Live environments remain isolated.
6. R&D cannot access Live broker credentials.
7. Replay never writes to production trading collections.
8. Historical research must not use future information.
9. Every strategy is versioned.
10. Every completed trade has a complete entry and exit.
11. Research results include sample size and cost assumptions.
12. Live promotion requires explicit approval.
13. Do not refactor unrelated code while implementing a phase.
14. Reuse existing packages/contracts unless a real gap requires change.
15. Do not implement future phases early.

---

## 3. Current architecture

### Trading

```text
Market Data
    ↓
Candle / Indicator
    ↓
Strategy
    ↓
Signal
    ↓
Risk Engine
    ↓
Order Manager
    ↓
Broker
    ↓
Position
    ↓
Trade
    ↓
P&L
```

### R&D

```text
Historical Data
    ↓
Validated Candles
    ↓
Replay
    ↓
Completed Trades
    ↓
Patterns
    ↓
Strategy Evaluation
    ↓
Statistics
    ↓
Research
    ↓
Knowledge Base
    ↓
AI Agent
```

### AI

AI **may**:

```text
READ · ANALYZE · COMPARE · RESEARCH · PROPOSE
REQUEST BACKTEST · REQUEST WALK-FORWARD · CREATE HYPOTHESIS
```

AI **may not**:

```text
PLACE LIVE ORDER · BYPASS RISK · CHANGE KILL SWITCH
CHANGE LIVE LIMITS · APPROVE ITS OWN STRATEGY
```

---

## 4. Development order

The project is executed strictly in this order. No phase is skipped. A later
phase may only start when its dependency is complete.

| Phase | Deliverable                        | STATUS      |
| ----- | ---------------------------------- | ----------- |
| 0     | Repository + runtime integrity     | COMPLETE    |
| 1     | Historical 5m data                 | COMPLETE    |
| 2     | Trade lifecycle                    | COMPLETE    |
| 3     | Exit lifecycle                     | COMPLETE    |
| 4     | Deterministic replay               | COMPLETE    |
| 5     | Pattern vocabulary                 | COMPLETE    |
| 6     | Counterfactual strategy evaluation | COMPLETE    |
| 7     | Statistical validation             | COMPLETE    |
| 8     | Daily research                     | COMPLETE    |
| 9     | Periodic research                  | COMPLETE    |
| 10    | Research knowledge base            | COMPLETE    |
| 11    | AI research agent                  | COMPLETE    |
| 12    | Automated strategy hypotheses      | COMPLETE    |
| 13    | Backtest + walk-forward            | COMPLETE    |
| 14    | Paper validation                   | IN PROGRESS |
| 15    | Promotion                          | READY       |
| 16    | Operator notifications (Telegram)  | IN PROGRESS |
| 17    | Setup odds (the "Time Machine")    | IN PROGRESS |
| 18    | NSE F&O scanner                    | IN PROGRESS |
| 19    | Operator skills (Claude Code)      | IN PROGRESS |
| 20    | Corporate announcements (News)     | IN PROGRESS |

**Phases 16–20 are tracks, not steps on the main line.** The main line is
0 → 15. A track names its dependency and changes nothing the trading path
decides. A track task may start when its dependency is complete **and** the
main line has either finished its current task or is waiting on calendar time
(14.7's live sessions). One task is still active at a time across everything
(§25), and the main line always has priority. The recommended order, and why,
is in [LIVE_READINESS_AND_EXTENSIONS.md](design/LIVE_READINESS_AND_EXTENSIONS.md)
§2. Their sections are §30–§34, appended after §29 so that no cited section
number moves.

**Phase status is derived, never typed.** A phase is `COMPLETE` only when every
one of its tasks is `COMPLETE`; `IN PROGRESS` when any task is `IN PROGRESS` or
`COMPLETE`; otherwise `READY`. **`BLOCKED` is a task-level value with no
phase-level equivalent** — a blocked task must never be readable as a blocked
phase, because that is how "Phase 1 is blocked" becomes "so let us work on
Phase 7".

**`STATUS: COMPLETE` requires an Evidence cell naming a real file.** A completion
claim with nothing behind it is an opinion, and §26 already demands acceptance
evidence. This is where it lands.

> **Some work exists but is not yet landed.** Branch `docs/architecture-baseline`
> carries implemented Phase 1, 2, 4 and 5 work. It is deliberately **not** merged:
> doing so would put later-phase code in a Phase 0 diff, against rules 13 and 15
> and §26. Each phase ports its own part when it starts.

---

## 5. Phase 0 — Repository + runtime integrity

**STATUS: COMPLETE**

### Goal

Verify the real working branch and repair the runtime foundation.

### Tasks

| ID    | Task                                                                                        | STATUS   | Commit    | Evidence                                                                                                                                                                  |
| ----- | ------------------------------------------------------------------------------------------- | -------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.1   | Inspect repository; verify market data, aggregation and reconciliation                      | COMPLETE | —         | [CURRENT_STATE.md](architecture/CURRENT_STATE.md) §2, §5                                                                                                                  |
| 0.2   | Fix aggregator session flush; persist the final partial candle; no cross-session carry-over | COMPLETE | `6132cec` | `packages/engines/src/market-data/market-data-engine.ts` (`flushOpenBars`), wired in `apps/api/src/engines/runtime.ts`; CURRENT_STATE §5.1                                |
| 0.3   | Defuse the integration-test database landmine                                               | COMPLETE | `781331a` | `apps/api/src/composition-root.integration.test.ts` — `isolate()` plus a module-scope refusal                                                                             |
| 0.4   | Make "existing tests remain green" a provable claim                                         | COMPLETE | `c2525f2` | `packages/db/src/test-support/infra.ts`, `apps/api/src/test-support/infra.ts`, `scripts/test-integration.mjs`, `docker-compose.test.yml`, `turbo.json` `test.env`         |
| 0.5.4 | Daily P&L survives restart                                                                  | COMPLETE | `9c1a9bc` | `packages/engines/src/risk/daily-loss-ledger.ts` + `.test.ts`; `PositionEngine.seedDailyRealized`; CURRENT_STATE §5.2                                                     |
| 0.5.5 | One-shot latch spent by a fill, not an emission                                             | COMPLETE | `9c1a9bc` | `packages/strategies/src/orb.ts`; `packages/engines/src/strategy/signal-outcome.test.ts`; CURRENT_STATE §5.7                                                              |
| 0.5.6 | Strategy state survives restart                                                             | COMPLETE | `9c1a9bc` | `packages/db/src/strategy-state-repository.ts`; `packages/engines/src/strategy/strategy-state.test.ts`; CURRENT_STATE §5.8                                                |
| 0.6   | Cross-session contamination test                                                            | COMPLETE | `74801b8` | `packages/engines/src/market-data/market-data-engine.test.ts` — mutation-checked: emptying `flush()` fails it                                                             |
| 0.7   | Risk gate fail-closed on an unknown day                                                     | COMPLETE | `74801b8` | `packages/engines/src/risk/risk-engine.test.ts` — mutation-checked: `.catch(() => 0)` on the port fails it                                                                |
| 0.8   | Infra-backed end-to-end verification                                                        | COMPLETE | `4f0fdf0` | `apps/api/src/engines/runtime.restart.integration.test.ts` — 4 tests, executed against hosted Mongo + Redis; `pnpm test:integration` exits 0 with 654 tests and 0 skipped |

**This table is checked by CI.** `pnpm check:plan` asserts that every
COMPLETE row names evidence, that every path and commit it cites resolves, that
every BLOCKED row gives a reason, and that each phase STATUS matches the
derivation below. It cannot catch the reverse — code landing without the board
being updated — so §25's `TASK STATUS SET TO:` line remains the human half of
the same job.

**Task IDs are allocated once and never renumbered.** They are cited within
hours of being created — **64 references across source comments today**
(`§0.4` ×9, `§0.5.4` ×10, `§0.5.5` ×17, `§0.5.6` ×26, `§0.8` ×2), plus the
commit messages that closed them. Renumbering orphans every one, which is the
`plan/NN` failure reproduced in code written this month. So the sequence has
gaps and a stray `0.5.x` branch, and that is the cheaper problem: **an ID is an
identifier, not a position.** Rows sort numerically; the `Commit` column carries
the order the work actually happened in.

### Done when

- Market session closes cleanly.
- Final candle is persisted.
- No cross-session candle contamination.
- Restart does not erase today's risk state.
- Broker reconciliation works.
- Existing tests remain green — proved by `pnpm test:integration`, not by
  `pnpm test`. The first fails when a database is unreachable; the second skips
  those suites with a banner so the developer loop does not require Docker.

### Do NOT

Build historical ingestion. Build AI. Add strategies. Refactor architecture.

---

## 6. Phase 1 — Historical 5m data

**STATUS: COMPLETE**

### Goal

Create the canonical historical research dataset.

### Work

Verify the FYERS history API. Implement `HistoryProvider` and pagination.
Normalize broker candles. Validate OHLC and timestamps. Add provenance. Add
trading-calendar handling. Choose initial symbols and history depth. Implement
operator-triggered backfill. Verify that historical and `LIVE_TICK` data coexist
and that no duplicate candles are produced.

### Tasks

Structured around the decisions in
[PHASE_1_HISTORICAL_DATA.md](design/PHASE_1_HISTORICAL_DATA.md), which is the
detailed design for this phase.

| ID   | Task                                                            | STATUS   | Commit               | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---- | --------------------------------------------------------------- | -------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.1  | Candle provenance — `source`, `sourceRank` (D2)                 | COMPLETE | `e5d32cd`            | `packages/core/src/market.ts` — `CandleSourceSchema`, `CANDLE_SOURCE_RANK`; `packages/core/src/core.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                      |
| 1.2  | Source-precedence upsert (D3)                                   | COMPLETE | `e5d32cd`            | `packages/db/src/candles-repository.ts` — rank-conditional upsert; `packages/db/src/repositories.integration.test.ts`                                                                                                                                                                                                                                                                                                                                                                                             |
| 1.3  | Date-range candle query (D4)                                    | COMPLETE | `e5d32cd`            | `packages/db/src/candles-repository.ts` — `findRange`, half-open                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 1.4  | Trading calendar — `tradingDaysBetween` (D5)                    | COMPLETE | `e5d32cd`, `663547b` | `packages/core/src/calendar.ts` — `tradingDaysBetween`; `packages/core/src/calendar.test.ts`. Moved down from `engines` in `663547b` so `broker` can reach it                                                                                                                                                                                                                                                                                                                                                     |
| 1.5  | Decide symbols and history depth (Q6, Q7)                       | COMPLETE | `663547b`            | `docs/design/PHASE_1_HISTORICAL_DATA.md` §10.2 — index-only, one year floored by Q2; binds to `indexSymbols` in `packages/db/src/settings-repository.ts`                                                                                                                                                                                                                                                                                                                                                          |
| 1.6  | `HistoryProvider` port + FYERS adapter, with paging (D1)        | COMPLETE | `663547b`            | `packages/broker/src/history-provider.ts`; `packages/broker/src/fyers-history.ts` — paging, sequential calls, bounded retry; `packages/broker/src/fyers-history.test.ts`                                                                                                                                                                                                                                                                                                                                          |
| 1.7  | Generic bar validation — timestamps, OHLC, ordering, duplicates | COMPLETE | `663547b`            | `packages/core/src/bar-validation.ts` — the seven §5 checks plus finiteness; `packages/core/src/bar-validation.test.ts`                                                                                                                                                                                                                                                                                                                                                                                           |
| 1.8  | Run the FYERS probe; answer Q1–Q5                               | COMPLETE | `33947ba`            | `docs/design/PHASE_1_HISTORICAL_DATA.md` §3.1 — Q1 100 days (150 → HTTP 422), Q2 ≥8 years, Q4 index volume real and non-zero, Q5 HTTP 200 `s: "no_data"`. Q3 stays open and §3.1 shows why it does not bind: the first ingestion is 8 requests total                                                                                                                                                                                                                                                              |
| 1.9  | Vendor-specific validation — holiday / no-data behaviour        | COMPLETE | `8afd5f1`            | `packages/broker/src/fyers-vendor-behaviour.test.ts` — the measured shapes: HTTP 200 `s: "no_data"` for a closed day, an empty-bodied 422 for an over-long range, the real 401. Also `specialSessions` in `packages/core/src/calendar.ts`, after the first run rejected 75 genuine bars of the Budget session                                                                                                                                                                                                     |
| 1.10 | Backfill job + operator CLI (D6)                                | COMPLETE | `173670b`, `8afd5f1` | `apps/api/src/jobs/historical-backfill.ts`; `apps/api/scripts/backfill-candles.mts`. RUN 2026-09-29 into `neelkanth_research`: 36,926 bars, 18,463 per index, 247 trading days, 2025-09-29..2026-09-28, 4 pages per symbol, 0 superseded, 4 rejected (pre-open bars), COMPLETE for both. Verified independently of the run report — 13 checks: no duplicates, every bar stamped and on the 5m grid, the 2026-02-01 Budget session present, declared holidays empty, a known week reads back as 375 ascending bars |
| 1.11 | Historical and `LIVE_TICK` bars coexist; no duplicates          | COMPLETE | `12fe51f`            | `apps/api/src/jobs/historical-backfill.integration.test.ts` — real Mongo, real `CandlesRepository`, both producers interleaved; order-independence and the unique index are the two that carry the claim                                                                                                                                                                                                                                                                                                          |

**The vendor questions are not guessable.** Design §3.1 and §10.1 list five —
maximum range per request, retention depth, rate limits, whether index volume
is real, and what a holiday returns. Each needs one real call. A plausible
guess produces a dataset that is quietly wrong, and every later phase inherits
it, so 1.8 gates 1.9 and the page size in 1.10 rather than being worked around.

**Tasks 1.1–1.4 exist, tested, on `docs/architecture-baseline` (`b07fae4`).**
They are Phase 1 work that was written before the phase opened; the honest
move is to port them now rather than rewrite them.

### Initial scope

Start small: `NIFTY`, `BANKNIFTY`, 5-minute, a bounded historical period. Do not
start with the entire F&O universe.

### Done when

A known historical period can be loaded and queried reliably.

---

## 7. Phase 2 — Trade lifecycle

**STATUS: COMPLETE**

### Goal

Create the canonical completed Trade entity.

```text
Signal → Order → Fill → Position → Active Trade → Exit → Completed Trade
```

### A Trade must contain

`tradeId`, `strategyId`, `strategyVersion`, `symbol`, `side`, `entryOrderId`,
`entryTime`, `entryPrice`, `exitOrderId`, `exitTime`, `exitPrice`, `quantity`,
`exitReason`, `grossPnL`, `charges`, `slippage`, `netPnL`, `entryPattern`,
market context, data provenance.

### Tasks

Structured around the decisions in
[PHASE_2_TRADE_LIFECYCLE.md](design/PHASE_2_TRADE_LIFECYCLE.md), which is the
detailed design for this phase. Q1–Q4 are settled there; Q5 is open and
blocks nothing.

| ID  | Task                                                                                     | STATUS   | Commit                          | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ---------------------------------------------------------------------------------------- | -------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2.1 | Port `5dac705`; audit for drift; apply §5.1's two corrections                            | COMPLETE | `c23d0b0`, `69c61e8`            | `packages/core/src/trade.ts` — §5.1's pro-rata reversal cost and weighted `exitPrice`; drifts 1 and 3 as `DataProvenanceSchema` and `EntryMarketContextSchema`, stamped by `packages/engines/src/strategy/strategy-runner.ts` and carried Signal → Order → `ORDER_FILLED` → Trade. Tests: `packages/core/src/trade.test.ts`, `packages/engines/src/trade/trade-engine.test.ts` (mutation-checked), `packages/engines/src/order/order-manager.test.ts`. Port drift: `packages/db/src/trades-repository.integration.test.ts` now goes through the §0.4 probe. `pnpm test:integration` on `69c61e8` alone: 968 tests, 0 skipped. Outcome recorded in `docs/design/PHASE_2_TRADE_LIFECYCLE.md` §2                                         |
| 2.2 | ~~Answer Q1 and Q2~~ — settled in design §5.1, with Q3 and Q4 in §5.4                    | COMPLETE | `c23d0b0`                       | `docs/design/PHASE_2_TRADE_LIFECYCLE.md` — §5.1 settles Q1 (a reversal is two trades, costs split by quantity) and Q2 (a partial exit is one trade, weighted exit price); §5.4 settles Q3 (an overnight position stays one trade) and Q4 (`strategyVersion` stamped at decision time, never rewritten). Q1 and Q2 are enforced by `packages/core/src/trade.test.ts`                                                                                                                                                                                                                                                                                                                                                                   |
| 2.3 | `trades` collection + indexes; confirm `trade_logs` stays unused                         | COMPLETE | `c23d0b0`, `67444d1`, `e166451` | `packages/db/src/collections.ts` — `trades` registered with a unique `tradeId`, the research and hot-lookup indexes, and no TTL. `packages/db/src/trades-collection.integration.test.ts` asserts all of it against real MongoDB, including that `trade_logs` beside it IS timed. `packages/db/src/trade-logs-unused.test.ts` fails if anything but the registry references `trade_logs` (mutation-checked)                                                                                                                                                                                                                                                                                                                            |
| 2.4 | `TradeEngine` fill idempotency, proven by replaying one event (D5)                       | COMPLETE | `c23d0b0`, `67444d1`, `bdccff5` | `packages/engines/src/trade/trade-engine.ts` — idempotent on `orderId` in memory and across a restart, hydration pre-seeding every leg. `packages/engines/src/trade/trade-idempotency.test.ts` replays entry, closing, add and earlier-exit fills across a simulated restart; none changes the record or opens a phantom. `packages/core/src/trade.ts` records every folded order (`orderIds`); `packages/db/src/trades-repository.ts` matches it, proven against real MongoDB in `packages/db/src/trades-repository.integration.test.ts`. `packages/engines/src/trade/trade-engine.test.ts` pins a failed save healing on the next (mutation-checked). L1–L2 decisions and D5's key in `docs/design/PHASE_2_TRADE_LIFECYCLE.md` §5.7 |
| 2.5 | Entry ↔ exit linkage: `entryOrderId`, `exitOrderId`, `positionId` populated              | COMPLETE | `67444d1`, `9e45eab`            | `packages/core/src/trade.ts` sets `entryOrderId`, `exitOrderId` and `positionId` (set once at open, so a close cannot blank it); `packages/engines/src/trade/trade-engine.ts` resolves the position the same fill just built. `packages/engines/src/trade/trade-idempotency.test.ts` covers the linkage, a vanished position, and a reversal's two halves. L4: the fill now names its signal — `packages/contracts/src/events.ts`, forwarded by `packages/engines/src/order/order-manager.ts` — so `entrySignalId` / `exitSignalId` are populated. `apps/api/src/jobs/trade-round-trip.integration.test.ts` asserts the linkage against real MongoDB                                                                                  |
| 2.6 | `exitReason` threaded from whoever closes the position (D6)                              | COMPLETE | `67444d1`, `da1043e`            | `packages/engines/src/exit/exit-engine.ts` maps its three triggers to `STOP_LOSS`, `TAKE_PROFIT` and `SESSION_CLOSE` (`packages/engines/src/exit/exit-engine.test.ts`). The Order Manager persists and forwards the reason on every fill path (`packages/engines/src/order/order-manager.test.ts`, mutation-checked), and the Trade Engine records it (`packages/engines/src/trade/trade-idempotency.test.ts`) — absent when no closer stated one, never inferred. The four reasons with no producer yet are left absent, not approximated (design D6); producing them is Phase 3                                                                                                                                                     |
| 2.7 | Integration: a full round trip produces exactly one CLOSED trade                         | COMPLETE | `67444d1`, `40fc708`            | Design §7 end to end, against real MongoDB: `apps/api/src/jobs/trade-round-trip.integration.test.ts` runs the real Order Manager, Position Engine and Trade Engine from the signal — one CLOSED trade with both orders, both signals, the position, the version, the reason, the costs and the entry's provenance, unchanged by replaying every fill in-process and after a restart (mutation-checked). `apps/api/src/engines/runtime.restart.integration.test.ts` does it through `startEngineRuntime`, including a closing fill redelivered after a restart. That test found fills projected out of order (design §5.7 L5), fixed in `apps/api/src/engines/runtime.ts` and `packages/engines/src/trade/trade-engine.ts`             |
| 2.8 | `strategyVersion` on `StrategyConfig`, `SignalSchema`, `OrderSchema` (Q4) — all optional | COMPLETE | `67444d1`, `da1043e`, `09e6e89` | `packages/core/src/strategy.ts`, `packages/core/src/signal.ts` and `packages/core/src/order.ts` carry `strategyVersion`, all optional so stored records still parse; the runner stamps it at decision time and the order and fill copy it forward (`packages/engines/src/strategy/strategy-runner.test.ts`, `packages/engines/src/order/order-manager.test.ts`). No route ever set one, so `packages/core/src/strategy-version.ts` derives `cfg-<hash>` from type, params and risk rules when none is declared (PLAN rule 9; `packages/core/src/strategy-version.test.ts`). Decision in `docs/design/PHASE_2_TRADE_LIFECYCLE.md` §5.4                                                                                                 |
| 2.9 | `/trades` read route                                                                     | COMPLETE | `67444d1`                       | `apps/api/src/control-plane/routes.ts` — `GET /trades`: the most recent trades, or a half-open IST date range filtered by strategy and symbol, validated and limited. `apps/api/src/control-plane/routes.test.ts` covers recency, the inclusive final day, both filters, one-sided and inverted ranges, malformed dates, limits and the absence of step-up, against real MongoDB in `pnpm test:integration`                                                                                                                                                                                                                                                                                                                           |

**Phase sign-off:** `pnpm test:integration` on `09e6e89` alone — strict, against
real MongoDB and Redis — 1,003 tests, 0 skipped. Most of the phase landed in
`c23d0b0` and `67444d1` without this board moving; each row was then closed
against its own evidence, and closing them found three defects the landed code
carried — L1, L4 and L5 in the design's §5.7, fixed in 2.4, 2.5 and 2.7.
`check-plan` cannot catch code landing ahead of the board, which is why that
went unnoticed.

**Most of this phase already exists.** `docs/architecture-baseline` carries
`5dac705` — the Trade schema, repository, engine and their tests — deferred
during the Phase 0 port because it belongs here. 2.1 is a port and an audit
rather than new work, which is why it comes first.

**Not in this phase:** a per-strategy square-off opt-out. Q3's rule — an
overnight position stays one trade — holds without it. What it would unlock is
positions that actually survive the night, and that is Phase 3 exit-lifecycle
work (CURRENT_STATE §3.5).

### Done when

Every completed position produces exactly one complete Trade.

---

## 8. Phase 3 — Exit lifecycle

**STATUS: COMPLETE**

### Goal

Every entry must be capable of reaching a deterministic outcome.

### Exit types

`STOP_LOSS`, `TAKE_PROFIT`, `STRATEGY_EXIT`, `TIME_EXIT`, `SESSION_CLOSE`,
`MANUAL_EMERGENCY`, `BROKER_RECONCILIATION`.

### Tasks

Structured around the decisions in
[PHASE_3_EXIT_LIFECYCLE.md](design/PHASE_3_EXIT_LIFECYCLE.md), which is the
detailed design for this phase and keeps each task's dependencies. Q1 and Q3
are settled there (§5.1); Q2 and Q4 are open and block nothing.

| ID  | Task                                                                           | STATUS   | Commit    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------ | -------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3.1 | Durable `exiting` guard; add `positionId` to `Order` (D3)                      | COMPLETE | `a5baac2` | `packages/engines/src/exit/exit-engine.ts` consults `packages/db/src/orders-repository.ts` `hasExitInFlight` (PLACED/PENDING by `positionId`, indexed in `packages/db/src/collections.ts`) when memory misses, and releases its guard when the handoff from `apps/api/src/engines/runtime.ts` reports no order (audit A7). Tests: `packages/engines/src/exit/exit-lifecycle.test.ts`, `packages/engines/src/order/order-manager.test.ts` (mutation-checked), and the durable query against real MongoDB in `packages/db/src/repositories.integration.test.ts`                      |
| 3.2 | Answer Q1 and Q3                                                               | COMPLETE | `692a8af` | `docs/design/PHASE_3_EXIT_LIFECYCLE.md` §5.1 — Q1: a strategy exit closes the whole position, an exit while flat is a no-op, scale-out is not this phase. Q3: a bar is judged against the levels it opened with, a trailing stop moves after judging, and stop beats target beats time — with the bar on which trailing first reports `STOP_LOSS` where `TAKE_PROFIT` is the truth, confirmed against the staged engine                                                                                                                                                            |
| 3.3 | Strategy exit verdict → `STRATEGY_EXIT` (D1)                                   | COMPLETE | `b39a2f7` | `packages/engines/src/strategy/strategy-runner.ts` turns an `exit: true` verdict into a close of the whole position held, stamped `STRATEGY_EXIT`; while flat it is recorded as a HOLD, never an entry (audit A2). EMA crossover and RSI reversion now declare their exits (A3). Tests: `packages/engines/src/strategy/strategy-runner.test.ts`, `packages/strategies/src/library.test.ts`                                                                                                                                                                                         |
| 3.4 | Time-in-trade exit → `TIME_EXIT`, measured from the entry fill (D2)            | COMPLETE | `08dddd7` | `ExitRules.maxHoldMinutes` in `packages/core/src/strategy.ts`, judged in `packages/engines/src/exit/exit-engine.ts` from the entry fill to the bar close, with `Position.openedAt` stamped from the fill in `packages/engines/src/position/position-engine.ts` (A6). Settable through `apps/api/src/control-plane/routes.ts` (A4) and part of the derived version in `packages/core/src/strategy-version.ts` (A5). Tests: `packages/engines/src/exit/exit-lifecycle.test.ts`, `packages/engines/src/position/position-engine.test.ts`, `apps/api/src/control-plane/routes.test.ts` |
| 3.5 | Trailing stop, reporting `STOP_LOSS`; mutable protective levels (D4)           | COMPLETE | `8ec709f` | `ExitRules.trailingStopPct`: the stop tightens after a bar is judged, effective from the next bar (design §5.1 Q3, audit A1), reporting `STOP_LOSS`; held in memory and in Mongo via `packages/db/src/positions-repository.ts` `setStopLoss`. Tests: `packages/engines/src/exit/exit-lifecycle.test.ts` — including the §5.1 bar reporting `TAKE_PROFIT`, mutation-checked by restoring trail-first — and `packages/db/src/repositories.integration.test.ts`                                                                                                                       |
| 3.6 | Per-strategy square-off opt-out, defaulting to square off (D6)                 | COMPLETE | `c6b0dbb` | `ExitRules.squareOffAtSessionEnd`, absent meaning true; `packages/engines/src/exit/exit-engine.ts` skips opted-out strategies at the square-off while stops, targets and time exits still apply, and the daily-loss gate is untouched (Q4). Opting out takes step-up in `apps/api/src/control-plane/routes.ts`, proven with the real verifier in `apps/api/src/auth/auth.test.ts`                                                                                                                                                                                                  |
| 3.7 | Manual emergency exit route, behind step-up (D5)                               | COMPLETE | `6022c98` | `POST /positions/:positionId/exit` in `apps/api/src/control-plane/routes.ts`, behind step-up, reporting `MANUAL_EMERGENCY` and closing the whole position; answers 404 when nothing was sent, including when risk refused it. `packages/engines/src/exit/exit-engine.ts` `exitNow`; `apps/api/src/serverless/runtime-projection.ts` answers false. Tests: `packages/engines/src/exit/exit-lifecycle.test.ts`, `apps/api/src/control-plane/routes.test.ts`, `apps/api/src/auth/auth.test.ts`                                                                                        |
| 3.8 | Integration: every simulated entry reaches a completed Trade — the "done when" | COMPLETE | `13d013f` | `packages/engines/src/exit/exit-completeness.test.ts`: real Strategy Runner (EMA crossover), Exit Engine, Order Manager, Position Engine and Trade Engine in memory — six entries end as six closed Trades with six different exit reasons, both orders and a position each, nothing open. Tied to `ExitReasonSchema`; mutation-checked by dropping EMA's `exit: true`                                                                                                                                                                                                             |

**Phase sign-off:** `pnpm test:integration` on `13d013f` — strict, against
real MongoDB and Redis — 1,055 tests, 0 skipped. Most of the phase was written before it
opened and staged uncommitted; it was ported task by task, its exact staged
form kept on branch `wip/phase-3-staged`. Design §8 audited it and §8.1
records what became of every finding: A1 and A2 contradicted the settled Q1
and Q3 and were fixed before their tasks closed.

**Not in this phase:** scale-out — closing part of a position (Q1).

### Done when

Every simulated entry eventually produces `ENTRY → EXIT → COMPLETED TRADE`. No
orphaned simulated entries.

---

## 9. Phase 4 — Deterministic replay

**STATUS: COMPLETE**

### Goal

Run the existing trading pipeline against historical candles.

### Rule

The same dataset, strategy, parameters and seed must produce the same result.

### Replay must include

```text
Market Data → Indicators → Strategy → Signal → Risk
→ Order → Fill → Position → Trade → P&L
```

### Tasks

Structured around the decisions in
[PHASE_4_DETERMINISTIC_REPLAY.md](design/PHASE_4_DETERMINISTIC_REPLAY.md), which
is the detailed design for this phase and keeps each task's dependencies. Q1
and Q2 block the tasks they name; Q3 blocks only the manifest's model names.

| ID  | Task                                                                                                                            | STATUS   | Commit               | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 4.1 | Port `ed71384`'s harness extension — ticks, Market Data, Session Manager, Market Bias, Exit Engine — and audit it (design §2.2) | COMPLETE | `b655476`            | `apps/api/src/golden/pipeline.ts` starts from raw ticks and runs the real Market Data Engine (1m and 5m aggregation, the end-of-day flush), Session Manager, Market Bias and Exit engines, with Phase 3's exit ports and placed-or-not handoff wired as the runtime wires them. `apps/api/src/golden/golden-run.test.ts` proves the feed half, both session edges, the three default exits, both sides, a market-view block and a flat close; `apps/api/src/golden/golden-record.json` reproduces byte for byte. Audit outcome in `docs/design/PHASE_4_DETERMINISTIC_REPLAY.md` §2.2 |
| 4.2 | Answer Q1 and Q2                                                                                                                | COMPLETE | `79ef35c`            | `docs/design/PHASE_4_DETERMINISTIC_REPLAY.md` §4.1 — Q1: an index is replayed as a synthetic instrument in index points, marked `synthetic: true` on the manifest; derivative strategies refused. Q2: one untimed `replay_runs` document per run in the research database, its Trades inside the run and never in `trades`                                                                                                                                                                                                                                                           |
| 4.3 | Trade Engine in the harness, fills projected in the runtime's order; the record carries completed Trades                        | COMPLETE | `5270a7a`            | `apps/api/src/golden/pipeline.ts` runs the Trade Engine, fills projected position → trade → strategy as the runtime does; `apps/api/src/golden/golden-record.json` carries three completed Trades (take-profit, stop on a short, square-off) with exit reason, `strategyVersion` and entry-bar source, and is otherwise unchanged. `apps/api/src/golden/golden-run.test.ts` proves linkage, reasons, stamps, and that Trades reconcile with realized P&L                                                                                                                             |
| 4.4 | Candle source: the same pipeline from stored bars, across trading days (D1, D6)                                                 | COMPLETE | `242d52a`            | `apps/api/src/golden/pipeline.ts` `runReplay` takes ticks or stored candles and a list of sessions; a stored bar enters at its close. `apps/api/src/golden/replay-source.test.ts` proves stored bars decide as the feed did, pins the one structural difference (the feed releases a session's final bar only after the close), and replays two days and the Budget Sunday. Days come from the bars (`apps/api/src/replay/sessions.ts`); `packages/engines/src/market-data/session-manager.ts` opens declared special sessions                                                       |
| 4.5 | Run manifest and result fingerprint (D5); answer Q3                                                                             | COMPLETE | `f289f4c`            | `apps/api/src/replay/run.ts` returns a manifest — dataset, strategy and version, seed, special sessions, synthetic symbols, the four model versions with the actual slippage and charge configs — and a sha256 fingerprint of manifest and record (`apps/api/src/replay/run.test.ts`). Q3: versions beside each model, pinned to their outputs by `packages/broker/src/model-versions.test.ts` and `packages/engines/src/risk/sizing-version.test.ts`                                                                                                                                |
| 4.6 | One strategy per run; refuse what cannot be replayed (D4, D8); lookahead guard (D7)                                             | COMPLETE | `23db533`            | `apps/api/src/replay/run.ts` refuses option-chain and derivative strategies, and any whose symbol or interval the dataset lacks (D8), and takes exactly one strategy (D4). `apps/api/src/replay/run.test.ts` proves the refusals, that appending a different later day changes no earlier decision or stop (D7, mutation-checked with a window that reads the future), and that bar order cannot move the fingerprint                                                                                                                                                                |
| 4.7 | Prove read-only: a run writes nothing to the trading collections (D3)                                                           | COMPLETE | `8193bac`            | `apps/api/src/replay/store.ts` reads `candles` and writes `replay_runs`, nothing else. `apps/api/src/replay/store.integration.test.ts` proves it structurally (no replay module names a trading repository) and against real MongoDB: orders, positions, trades, signals and risk_logs holding data are byte-identical after a run (mutation-checked)                                                                                                                                                                                                                                |
| 4.8 | Operator entry point over the research dataset, storing results per Q2                                                          | COMPLETE | `8193bac`, `56a801c` | `apps/api/scripts/replay.mts` over `apps/api/src/replay/store.ts`, keeping runs through `packages/db/src/replay-runs-repository.ts` (untimed, one per run, findable by fingerprint — `packages/db/src/replay-runs-repository.integration.test.ts`); reports signals, risk decisions, Trades by reason and the fingerprint                                                                                                                                                                                                                                                            |
| 4.9 | Acceptance: replay a known historical week twice — identical fingerprints, completed Trades                                     | COMPLETE | `56a801c`            | A real NIFTY week (4 days, 4 Trades) and month (19 days, 20 Trades across four exit reasons) from `neelkanth_research`, each replayed twice as dry runs with identical fingerprints, flat at the end — `docs/design/PHASE_4_DETERMINISTIC_REPLAY.md` §7. The first run exposed a synthetic index that could never fill, fixed in `apps/api/src/replay/run.ts`                                                                                                                                                                                                                        |

**Phase sign-off:** `pnpm test:integration` on `56a801c` — strict, against
real MongoDB and Redis — 1,104 tests, 0 skipped; and a real NIFTY week and
month from `neelkanth_research`, each replayed twice with identical
fingerprints and nothing written (design §7). 4.1 ported the harness extension
that `docs/architecture-baseline` carried inside `ed71384`.

### Done when

Running the same replay twice produces identical results. Replay must never
modify Paper or Live trading state.

---

## 10. Phase 5 — Pattern vocabulary

**STATUS: COMPLETE**

### Goal

Create a small deterministic, versioned pattern library.

Initial patterns may include `ORB_BREAKOUT`, `EMA_CROSS`, `RSI_REVERSION`,
`VWAP_RECLAIM`, `HIGH_VOLUME_BREAKOUT`, `BREAKOUT`, `REJECTION`, `REVERSAL`,
`CONSOLIDATION`, `TREND`, `GAP`, `RANGE`.

Each observation must include `patternId`, `detectorVersion`, timestamp, symbol,
timeframe, market context and data provenance.

### Rules

Patterns are deterministic, reproducible, versioned, and calculated only from
information available at that time. No ML clustering yet.

### Tasks

Structured around the decisions in
[PHASE_5_PATTERN_VOCABULARY.md](design/PHASE_5_PATTERN_VOCABULARY.md), which
is the detailed design for this phase and keeps each task's dependencies.

| ID  | Task                                                                                    | STATUS   | Commit    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --- | --------------------------------------------------------------------------------------- | -------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 5.1 | Port `ed71384`'s pattern library, sweep and observations store; audit it (design §2.2)  | COMPLETE | `2f041c6` | `packages/patterns` (contract, registry, the five detectors), `packages/engines/src/patterns/` (sweep, runner) and `packages/db/src/pattern-observations-repository.ts` ported from `ed71384`; baseline tests pass unmodified. The sweep reads the calendar from `core` (`sessionOpenTsFor` moved there, `packages/core/src/calendar.test.ts`); a Budget Sunday sweeps as its own session (`packages/engines/src/patterns/pattern-sweep.test.ts`); the params key is `canonicalJson`, pinned in `packages/core/src/pattern.test.ts`; the store's Mongo test probes and runs strict, 11/11. Audit outcome in `docs/design/PHASE_5_PATTERN_VOCABULARY.md` §2.3 |
| 5.2 | `HIGH_VOLUME_BREAKOUT` — the spec's name, declining untrustworthy volume (D2, D3)       | COMPLETE | `8dec8ac` | `packages/patterns/src/high-volume-breakout.ts` carries the spec's name; `hasTrustedVolume` in `packages/core/src/market.ts` (only `REAL`); detectors declare `volumeBars` and `packages/patterns/src/registry.ts` declines on any untrusted bar — `HIGH_VOLUME_BREAKOUT` over its lookback and the bar, `VWAP_RECLAIM` over the session (`packages/patterns/src/detectors.test.ts`); the sweep reports `declinedForVolume` (`packages/engines/src/patterns/pattern-sweep.test.ts`). Five mutants killed. Every stored index bar is `SUSPECT`, so on the real year both decline every warm bar — design D3                                                   |
| 5.3 | Observations carry market context and data provenance (D4)                              | COMPLETE | `1af0897` | `packages/core/src/pattern.ts` requires `dataProvenance` and `marketContext` on every occurrence and observation, and refuses provenance naming another bar (`packages/core/src/pattern.test.ts`); `provenanceOf` / `marketContextOf` in `packages/core/src/trade.ts` are the one reading of a bar, used by the registry and by `packages/engines/src/strategy/strategy-runner.ts`; stamped per occurrence across a sweep (`packages/engines/src/patterns/pattern-sweep.test.ts`); Mongo round trip strict, 11/11. Three mutants killed                                                                                                                      |
| 5.4 | Detector versions pinned to their outputs; definitions catalogued in `patterns` (D5)    | COMPLETE | `072abdb` | `packages/engines/src/patterns/detector-versions.test.ts` pins each detector's version to what it finds on a fixed integer series (every detector fires; five mutants killed, one per detector); `PatternDefinition` in `packages/core/src/pattern.ts`, `catalog()` in `packages/patterns/src/registry.ts`, and `packages/db/src/pattern-catalog-repository.ts` keep one definition per version in `patterns`, insert-once, reporting a changed rule as a conflict (`packages/db/src/pattern-catalog-repository.integration.test.ts`, strict 4/4). ORB fires on the break, not the state — design D8                                                         |
| 5.5 | Lookahead guard and determinism (D7)                                                    | COMPLETE | `5abcd3c` | `packages/engines/src/patterns/pattern-sweep-lookahead.test.ts`: on every one of 300 prefixes of a four-session series (every detector firing, the last session different), the prefix sweep equals the full sweep up to its last bar; a window reaching the rest of the session is killed. `packages/engines/src/patterns/pattern-sweep.ts` refuses bars out of order, duplicated, or from another series; repeat sweeps are identical. Design D7                                                                                                                                                                                                           |
| 5.6 | Operator sweep over the research dataset, research database only (D6)                   | COMPLETE | `c53b946` | `apps/api/src/patterns/sweep-store.ts` reads `candles` and writes `patterns` then `pattern_observations`, refusing the whole sweep on a catalogue conflict (a dry run checks read-only); `apps/api/src/patterns/sweep-store.integration.test.ts` (strict 7/7) proves no trading repository is named, trading collections unchanged, provenance stored, a re-run records nothing with the same fingerprint, a dry run keeps nothing. `apps/api/scripts/sweep-patterns.mts` writes only to `neelkanth_research` or a scratch database. Design D6                                                                                                               |
| 5.7 | Acceptance: sweep the real year twice — identical observations carrying every §10 field | COMPLETE | `9314c60` | The stored NIFTY and BANKNIFTY year (36,926 bars, 247 sessions each) swept twice from `neelkanth_research`, read-only: 4,362 observations, identical fingerprints, every one carrying `patternId`, `detectorVersion`, timestamp, symbol, timeframe, market context and data provenance naming its own bar. Recorded twice on a scratch copy: 4,362 new, then 0, same fingerprint. `VWAP_RECLAIM` and `HIGH_VOLUME_BREAKOUT` declined every warm bar on `SUSPECT` index volume. Strict `pnpm test:integration` at `9314c60`: 1,211 tests, 0 skipped. Record in `docs/design/PHASE_5_PATTERN_VOCABULARY.md` §6                                                 |

**Phase sign-off:** `pnpm test:integration` on `9314c60` — strict, against
real MongoDB and Redis — 1,211 tests, 0 skipped; and the stored NIFTY and BANKNIFTY year swept
twice from `neelkanth_research` with identical fingerprints, then recorded
twice on a scratch copy, the second adding nothing (design §6). 5.1 ported the
library, sweep and store that `docs/architecture-baseline` carried inside
`ed71384`.

### Done when

Sweeping the stored year twice yields identical observations, each carrying
`patternId`, `detectorVersion`, timestamp, symbol, timeframe, market context
and data provenance; a second recording adds nothing; and each detector's
version is pinned to what it detects.

---

## 11. Phase 6 — Counterfactual strategy evaluation

**STATUS: COMPLETE**

### Goal

Determine how the same market pattern behaves across different strategies.

```text
VWAP_RECLAIM
      ↓
┌───────────────┐
│ Strategy A    │
│ Strategy B    │
│ Strategy C    │
└───────────────┘
```

Evaluate occurrence count, entries, exits, win/loss, expectancy, drawdown,
costs, slippage and market regime.

### Tasks

Structured around the decisions in
[PHASE_6_COUNTERFACTUAL_EVALUATION.md](design/PHASE_6_COUNTERFACTUAL_EVALUATION.md),
which is the detailed design for this phase and keeps each task's dependencies.

| ID  | Task                                                                                                                                         | STATUS   | Commit    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6.1 | The replay returns its trail — complete Signals, risk decisions and Trades — record and fingerprint unchanged (D3)                           | COMPLETE | `ff1ab69` | `runReplayWithTrail` in `apps/api/src/golden/pipeline.ts` and `ReplayRun.trail` in `apps/api/src/replay/run.ts` hand out the complete Signals, risk decisions and Trades. `apps/api/src/replay/trail.test.ts` pins the fixed request's fingerprint to its pre-trail value; every Trade complete and linked to its opening Signal; every strategy Signal timed and stamped with its bar; every actionable Signal decided once. Golden record byte-identical; two mutants killed                                                                                                  |
| 6.2 | Eligibility: every registered strategy evaluated or excluded with its reason (D1)                                                            | COMPLETE | `7f3c906` | `apps/api/src/counterfactual/eligibility.ts` lists every registered strategy, eligible or excluded with its reason, by `replayExclusion` — the rule the replay's refusal in `apps/api/src/replay/run.ts` now throws on. `apps/api/src/counterfactual/eligibility.test.ts`: 8 strategies; EMA_CROSSOVER, RSI, ORB evaluated; three DERIVATIVE, two OPTION_CHAIN; agreement with the replay checked by running each type. Two mutants killed                                                                                                                                      |
| 6.3 | The regime label: index trend, versioned, volume-free, pinned, lookahead-proven (D4)                                                         | COMPLETE | `53d0bed` | `apps/api/src/counterfactual/regime.ts`: `REGIME_MODEL_VERSION` 1, the regime index's close against its EMA(21) through the shared fold, volume-free, continuous across sessions; `regimeAt` gives any bar the latest label at or before it. `apps/api/src/counterfactual/regime.test.ts`: every-prefix lookahead proof, volume-independence, pinned outputs; three mutants killed, one equivalent. Design D4                                                                                                                                                                   |
| 6.4 | Attribution and the matrix — relations, metrics, baseline, sample sizes (D5, D6)                                                             | COMPLETE | `7cdabdc` | `apps/api/src/counterfactual/attribution.ts` (ENTERED / SIGNALLED / HOLDING / FLAT, declared window, forward-only, session-bounded, regime at the bar) and `apps/api/src/counterfactual/matrix.ts` (rows per pattern, strategy, symbol, regime with ALL pools and a per-strategy baseline; n, wins, losses, win rate, gross, charges, slippage, net, expectancy, drawdown, hold, exits). `apps/api/src/counterfactual/matrix.test.ts`, 15 tests; five mutants killed. Design D5, D6                                                                                             |
| 6.5 | The counterfactual run: each strategy alone per symbol, manifest and fingerprint (D2, D7)                                                    | COMPLETE | `891e87a` | `apps/api/src/counterfactual/run.ts`: every eligible strategy replayed alone per symbol over the same dataset, the rest listed with their exclusion; sweep, regime, attribution and matrix; a manifest naming dataset, strategy versions and replay fingerprints, detector definitions and params, and every model; a fingerprint. `apps/api/src/counterfactual/run.test.ts`: baseline equals each strategy's own replay, relations sum to occurrences, order-independent fingerprint, declared models change the matrix; four mutants killed. Design D2, D7                    |
| 6.6 | Kept in `strategy_experiments`, research database only; operator CLI (D7)                                                                    | COMPLETE | `6163d32` | `apps/api/src/counterfactual/store.ts` reads `candles` and writes one `strategy_experiments` document; `packages/db/src/strategy-experiments-repository.ts` keeps it insert-once, untimed (strict 4/4). `apps/api/src/counterfactual/store.integration.test.ts` (strict): no trading repository named, trading collections unchanged, kept run equals the pure one, dry run keeps nothing; two mutants killed. `apps/api/scripts/counterfactual.mts` writes only to the research or a scratch database. Finding F2 in the design §5                                             |
| 6.7 | Fix F2: a strategy that declares no indicators runs on its own — the Indicator Engine publishes for every series a strategy is registered on | COMPLETE | `c657874` | `IndicatorEngine.track` in `packages/engines/src/indicators/indicator-engine.ts` and `provisionSeries` in `packages/engines/src/indicators/register-spec.ts`, used by `apps/api/src/engines/runtime.ts` and `apps/api/src/golden/pipeline.ts`: a series a strategy is registered on publishes on every closed bar. `packages/engines/src/indicators/indicator-engine.test.ts` and `apps/api/src/replay/run.test.ts` (ORB alone decides); three mutants killed; golden record and replay fingerprint unchanged. `docs/architecture/CURRENT_STATE.md` §5.9                        |
| 6.8 | Acceptance: the real year twice — identical fingerprints, and the question answered                                                          | COMPLETE | `954ace2` | The stored NIFTY and BANKNIFTY year (36,926 bars, 247 sessions) evaluated twice from `neelkanth_research`, read-only: identical fingerprints; EMA_CROSSOVER, RSI, ORB evaluated on each symbol, five strategies excluded with reasons; 129 matrix rows, `n` on every one, answering per pattern how each strategy entered, signalled, held or stood aside and what it earned. Kept twice on a scratch copy under the research fingerprint. Strict `pnpm test:integration` at `954ace2`: 1,261 tests, 0 skipped. Record in `docs/design/PHASE_6_COUNTERFACTUAL_EVALUATION.md` §7 |

**Phase sign-off:** `pnpm test:integration` on `954ace2` — strict, against
real MongoDB and Redis — 1,261 tests, 0 skipped; and the stored NIFTY and BANKNIFTY year
evaluated twice from `neelkanth_research` with identical fingerprints, every
strategy evaluated or excluded with its reason, then kept on a scratch copy
(design §7). Built here, on Phase 4's replay and Phase 5's sweep; 6.7 fixed
F2, a trading-core defect the phase found, on the operator's decision.

### Done when

Research can answer: "When this pattern occurred, how did each strategy behave?"

---

## 12. Phase 7 — Statistical validation

**STATUS: COMPLETE**

### Goal

Prevent small samples and overfitting from becoming fake conclusions.

### Requirements

Hypothesis registry, minimum sample size, confidence/statistical rules,
out-of-sample separation, multiple-comparison awareness, cost model, slippage
model, parameter versioning.

Never conclude `78% win rate` without also knowing sample size, period, market
regime, costs, slippage and out-of-sample status.

### Tasks

Structured around the decisions in
[PHASE_7_STATISTICAL_VALIDATION.md](design/PHASE_7_STATISTICAL_VALIDATION.md),
which is the detailed design for this phase and keeps each task's dependencies.

| ID  | Task                                                                                          | STATUS   | Commit    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --- | --------------------------------------------------------------------------------------------- | -------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7.1 | Statistics primitives, pinned to reference values (D1)                                        | COMPLETE | `1952399` | `apps/api/src/validation/stats.ts`: normal CDF and quantile, Wilson interval, exact binomial tail, sample spread, mean interval and one-sided z-test, Holm correction. `apps/api/src/validation/stats.test.ts` pins each against SciPy, R, statsmodels or exact values (binomial to 1e-12); four mutants killed. Design D1                                                                                                                                                                                                                                                   |
| 7.2 | A matrix cell carries its dispersion; counterfactual version 2 (D2)                           | COMPLETE | `fdfda8c` | `TradeStats` in `apps/api/src/counterfactual/matrix.ts` carries `netStdDev` and `perUnitStdDev` (sample, null below two Trades), tested in `apps/api/src/counterfactual/matrix.test.ts`; `COUNTERFACTUAL_VERSION` 2 in `apps/api/src/counterfactual/run.ts`. Design D2                                                                                                                                                                                                                                                                                                       |
| 7.3 | The hypothesis: schema, rules, fingerprint, registry (D3)                                     | COMPLETE | `ece6892` | `apps/api/src/validation/hypothesis.ts`: `HypothesisSchema` (cell, metric, direction, threshold, alpha, minimum sample with a floor of 30, in- and out-of-sample windows, run, pinned versions), `hypothesisFingerprint`, `nextHypothesisId`, `pinsFor`. `apps/api/src/validation/hypothesis.test.ts`: every refusal, fingerprint independence from registration time and key order, pins read off a real run; three mutants killed. Design D3                                                                                                                               |
| 7.4 | The gate: one out-of-sample test — minimum sample, interval, p-value, version check (D4, D5)  | COMPLETE | `4f1e278` | `apps/api/src/validation/gate.ts`: `testHypothesis` refuses a test before registration, a run outside its window, or a run under unpinned versions; returns INSUFFICIENT_SAMPLE below the minimum; judges a win rate by the exact binomial tail and Wilson interval, an expectancy by a one-sided z-test on the cell's spread; verdict out of sample only. `apps/api/src/validation/gate.test.ts`, checked against hand arithmetic; six mutants killed. Design D4, D5                                                                                                        |
| 7.5 | Families: Holm correction; a finding that cannot be said without its context (D6, D7)         | COMPLETE | `6503d16` | `apps/api/src/validation/family.ts`: `familyFindings` (Holm across every registered member, untested and too-small at p = 1; one alpha; edited or twice-tested claims refused) and `FindingSchema` / `describeFinding` (a finding without its n, period, regime, costs, slippage, versions or out-of-sample status cannot be said). `apps/api/src/validation/family.test.ts` against R's p.adjust; four mutants killed. Design D6, D7                                                                                                                                        |
| 7.6 | Kept in `strategy_experiments`, research database only; operator CLI (D8)                     | COMPLETE | `e1d920d` | `apps/api/src/validation/store.ts`: `registerHypothesis` (once, and never the same claim twice), `testRegistered` (in- and out-of-sample runs under the pinned settings, insert-once — a second test refused), `familyReport`; kept in `strategy_experiments` as HYPOTHESIS and HYPOTHESIS_TEST. `apps/api/src/validation/store.integration.test.ts` strict 4/4, trading untouched; the hypothesis fingerprint is the claim's substance. `apps/api/scripts/hypotheses.mts` register / test / report, research or scratch database only. Design D8                            |
| 7.7 | Acceptance: a family registered on the first half of the real year, tested once on the second | COMPLETE | `c93a97b` | Family `F-2026H2` — eight claims formed on the first half of the stored year (2025-09-29 .. 2026-03-27), registered before any test through `apps/api/scripts/hypotheses.mts`, tested once each on the second (2026-03-30 .. 2026-09-28) on a scratch copy: four SUPPORTED, one NOT_SUPPORTED, three INSUFFICIENT_SAMPLE; Holm across all eight; a re-registered claim and a second test refused; every finding rendered with its context. Strict `pnpm test:integration` at `c93a97b`: 1,303 tests, 0 skipped. Record in `docs/design/PHASE_7_STATISTICAL_VALIDATION.md` §6 |

**Phase sign-off:** `pnpm test:integration` on `c93a97b` — strict, against
real MongoDB and Redis — 1,303 tests, 0 skipped; and a family of eight claims formed on the
first half of the stored year, registered before any test, tested once each
on the second half through the CLI — four supported, one not, three refused
for sample size, a re-registration and a second test refused (design §6).
Built here, on Phase 6's counterfactual run.

### Done when

A family of hypotheses formed on the first half of the stored year, registered
before any test, is tested once each on the second half: every verdict carries
sample size, interval, p-value, costs, slippage, regime, versions and
out-of-sample status; small samples are refused; the family correction is
applied and shown; and a second test of a hypothesis is refused.

---

## 13. Phase 8 — Daily research

**STATUS: COMPLETE**

### Goal

Automatically analyse each completed trading day.

```text
Load candles → Compute features → Detect patterns → Find strategy signals
→ Find trades → Link entry to exit → Analyse outcome → Store evidence
```

Output: Daily Research Report, Pattern Observations, Strategy Observations,
Trade Evidence, Chart Specifications. **No PNG is the source of truth.**

### Tasks

Structured around the decisions in
[PHASE_8_DAILY_RESEARCH.md](design/PHASE_8_DAILY_RESEARCH.md), which is the
detailed design for this phase and keeps each task's dependencies.

| ID  | Task                                                                                                           | STATUS   | Commit    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --- | -------------------------------------------------------------------------------------------------------------- | -------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8.1 | The day's run: K sessions ending at D, reporting D alone; independent of later bars and of the batch (D1)      | COMPLETE | `b28f941` | `apps/api/src/research/day.ts`: `runDay` over the K = 5 sessions ending at D, reporting D alone; `evaluateMarket` split out of `apps/api/src/counterfactual/run.ts`. `apps/api/src/research/day.test.ts`: independent of bars after D and of where the loaded range begins, dependent on the declared lookback; three mutants killed. Design D1                                                                                                                                                                                                         |
| 8.2 | Trade evidence: entry to exit, excursions, what preceded the entry (D2)                                        | COMPLETE | `823826d` | `apps/api/src/research/evidence.ts`: `tradeEvidence` — entry Signal and bar, exit, outcome and costs, held bars, maximum favourable and adverse excursion, regime and patterns preceding the entry; `excursionOf`. `apps/api/src/research/evidence.test.ts`: on a real day and on a constructed one with occurrences on every boundary; three mutants killed. Design D2                                                                                                                                                                                 |
| 8.3 | Observations: day features, patterns compared across strategies, each strategy's day (D3)                      | COMPLETE | `a96de7d` | `apps/api/src/research/observations.ts`: `dayFeatures`, `patternObservations` (each occurrence put to every strategy, linked to Trade evidence), `strategyObservations` (every registered strategy, proposals, approvals, blocks by check, Trades). `apps/api/src/research/observations.test.ts`, 7 tests; two mutants killed. Design D3                                                                                                                                                                                                                |
| 8.4 | Chart specifications for the day and each Trade; volume overlays only on real volume (D4)                      | COMPLETE | `c761c83` | `apps/api/src/research/charts.ts`: `dayChart` and `tradeChart` — specifications, never images; strategy indicators as overlays; volume-derived overlays only on REAL volume, omissions annotated; every marker inside its span. `apps/api/src/research/charts.test.ts`, 6 tests; three mutants killed. Design D4                                                                                                                                                                                                                                        |
| 8.5 | The report: inputs fingerprinted, versioned, kept in `research_reports`; staleness (D5)                        | COMPLETE | `2e6c01e` | `apps/api/src/research/report.ts`: `buildDailyReports` (every section, inputs fingerprinted, content fingerprint), `isStale` (exactly the reports whose bars changed); `apps/api/src/research/report.test.ts`, two mutants killed. `packages/db/src/research-reports-repository.ts`: `research_reports`, one per (period, date, symbol, version), insert-once, revisions beside originals, `latestReading` for revisions (`packages/db/src/research-reports-repository.integration.test.ts`, strict 4/4). Design D5                                     |
| 8.6 | Every completed, unreported day, automatically and idempotently; CLI (D6)                                      | COMPLETE | `f9703ee` | `apps/api/src/research/store.ts`: `runDailyResearch` — every completed, unreported day; stale reports recomputed as new versions on request; idempotent. `apps/api/src/research/store.integration.test.ts` (strict 6/6): ten days once, nothing added on re-run, today left until its close, one revised bar recomputing exactly the five reports that read it as v2; two mutants killed. `apps/api/scripts/daily-research.mts` for a scheduler, research or scratch database only. Design D6                                                           |
| 8.7 | Acceptance: the real year reported; a re-run adds nothing; a revised bar is caught and recomputed as version 2 | COMPLETE | `11f9b1a` | The stored year researched through `apps/api/scripts/daily-research.mts` on a scratch copy: 494 reports (247 days × 2 instruments) in 57 s; a second run adding nothing; one revised NIFTY bar recomputing exactly the ten reports that read it — its day and the next four sessions, both instruments — as version 2 beside version 1; a stored report reproduced from `neelkanth_research` alone with the same fingerprint. Strict `pnpm test:integration` at `11f9b1a`: 1,345 tests, 0 skipped. Record in `docs/design/PHASE_8_DAILY_RESEARCH.md` §6 |

**Phase sign-off:** `pnpm test:integration` on `11f9b1a` — strict, against
real MongoDB and Redis — 1,345 tests, 0 skipped; and the stored year researched through the
CLI on a scratch copy: 494 reports, a second run adding nothing, one revised
bar recomputing exactly the ten reports that read it as version 2, and a
stored report reproduced from the research database alone (design §6). Built
here, on Phase 6's counterfactual run, one trading day at a time.

### Done when

Every trading day of the stored year has a report per instrument, produced by
one command that adds nothing when run again; each report is reproducible from
its day alone; and a revised bar marks exactly the reports that read it stale,
recomputed as new versions beside the old.

---

## 14. Phase 9 — Weekly / monthly / quarterly research

**STATUS: COMPLETE**

Aggregate daily evidence. Weekly: find recurring behaviour. Monthly: find
persistent weaknesses and opportunities. Quarterly: check whether findings
survive different market regimes. All windows use the trading calendar.

### Tasks

Structured around the decisions in
[PHASE_9_PERIODIC_RESEARCH.md](design/PHASE_9_PERIODIC_RESEARCH.md), which is
the detailed design for this phase and keeps each task's dependencies.

| ID  | Task                                                                                                                                          | STATUS   | Commit    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 9.1 | Trading-calendar windows from a declared calendar; coverage — gaps and unexpected days (D1, D2)                                               | COMPLETE | `0c4ec1f` | `apps/api/src/research/windows.ts`: ISO weeks, months and quarters; trading days from a declared calendar; `coverageOf` naming gaps and unexpected days; completeness; calendar fingerprint. `apps/api/src/research/windows.test.ts`, 11 tests (a Holi week of four days, the Budget Sunday in its week, 53 weeks in 2026); three mutants killed. Design D1, D2                                                                                                                                                                                                                                        |
| 9.2 | One aggregation over daily reports: pattern × strategy × regime, strategy, condition; day-level consistency (D3)                              | COMPLETE | `41db399` | `apps/api/src/research/aggregate.ts`: pairs per pattern × strategy × regime, strategies, conditions (strategy, entry regime, preceding patterns); every Tally with n, net, expectancy, costs and day-level consistency; Trades keyed by date. `apps/api/src/research/aggregate.test.ts`, 9 tests; three mutants killed. Design D3                                                                                                                                                                                                                                                                      |
| 9.3 | The questions: weekly recurrence, monthly weaknesses and opportunities, quarterly survival (D4)                                               | COMPLETE | `f66f21d` | `apps/api/src/research/questions.ts`: `weeklyAnswers` (recurrence against the week's trading days, what worked, repeated failure), `monthlyAnswers` (weaknesses and opportunities among conditions with enough Trades, extremes, regime sign change), `quarterlyAnswers` (SURVIVES / REGIME_DEPENDENT / UNSTABLE / INSUFFICIENT, with the rule that decided it); thresholds on every answer. `apps/api/src/research/questions.test.ts`, 12 tests; four mutants killed. Design D4                                                                                                                       |
| 9.4 | The window report: daily reports it read, versioned, kept in `research_reports`; staleness (D5)                                               | COMPLETE | `b59c6f4` | `apps/api/src/research/window-report.ts`: `buildWindowReport` (calendar, per-instrument coverage, aggregate, answers, the daily reports it read) and `isWindowStale` (a superseded daily or a filled gap; nothing outside its span). `apps/api/src/research/window-report.test.ts`, 9 tests, two mutants killed. `packages/db/src/research-reports-repository.ts` holds WEEK, MONTH and QUARTER beside DAY (strict 5/5). Design D5                                                                                                                                                                     |
| 9.5 | Every complete, unreported window, automatically and idempotently; CLI (D6)                                                                   | COMPLETE | `c6a1124` | `apps/api/src/research/periodic-store.ts`: `runPeriodicResearch` — every complete, unreported window; stale ones recomputed as new versions on request; idempotent. `apps/api/src/research/periodic-store.integration.test.ts` (strict 4/4): incomplete windows left, a re-run adding nothing, gaps named, one revised bar recomputing exactly its two weeks, nothing but `research_reports` changed. `apps/api/scripts/periodic-research.mts` requires a declared calendar. Design D6                                                                                                                 |
| 9.6 | Acceptance: the real year's weeks, months and quarters under the exchange's published calendar; a daily revision reaching exactly its windows | COMPLETE | `0205981` | The stored year's 71 windows (53 weeks, 13 months, 5 quarters) researched through `apps/api/scripts/periodic-research.mts` on a scratch copy under `apps/api/scripts/calendars/nse-2025-26.json`: coverage clean inside the data, gaps only at its edges; without a calendar the same weeks would show 19 gap days; a second run adding nothing; one revised bar recomputing exactly 2026-W10, W11, 2026-03 and 2026-Q1 as version 2; the settings calendar refused (F1). Strict `pnpm test:integration` at `0205981`: 1,392 tests, 0 skipped. Record in `docs/design/PHASE_9_PERIODIC_RESEARCH.md` §7 |

**Phase sign-off:** `pnpm test:integration` on `0205981` — strict, against
real MongoDB and Redis — 1,392 tests, 0 skipped; and the stored year's 71 weeks, months and
quarters researched through the CLI on a scratch copy under the exchange's
published calendar — coverage clean inside the data, a second run adding
nothing, one revised bar recomputing exactly its two weeks, month and quarter
(design §7). **No trading calendar is configured in settings** (finding F1):
windows are built from a declared calendar, never inferred from missing bars.

### Done when

Every complete week, month and quarter of the stored year has a report built
from the exchange's trading calendar — coverage stated, gaps named, each answer
carrying its `n` — produced by one command that adds nothing when run again;
and a revised daily report recomputes exactly the windows that read it.

---

## 15. Phase 10 — Research knowledge base

**STATUS: COMPLETE**

### Goal

Make accumulated research searchable.

Store research reports, patterns, pattern observations, strategy experiments,
backtests, walk-forward results, trade evidence, documents, chart specifications
and AI analysis. The knowledge base becomes the foundation for the AI agent.

### Tasks

Structured around the decisions in
[PHASE_10_KNOWLEDGE_BASE.md](design/PHASE_10_KNOWLEDGE_BASE.md), which is the
detailed design for this phase and keeps each task's dependencies.

| ID   | Task                                                                                                                                            | STATUS   | Commit    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10.1 | The knowledge document: kinds, facets, source reference, context-carrying text (D1, D2)                                                         | COMPLETE | `e18a07f` | `apps/api/src/knowledge/document.ts`: `KnowledgeDocumentSchema` (kind, subject, facets, source reference, text), `makeDocument`, `contextProblem` — a result without its n and date is refused. `apps/api/src/knowledge/document.test.ts`; two mutants killed. Design D1, D2                                                                                                                                                                                                                                                                                      |
| 10.2 | Rendering every source kind into documents — days, Trades, charts, windows, experiments, hypotheses and findings, detector definitions (D1, D2) | COMPLETE | `396a7be` | `apps/api/src/knowledge/render.ts`: daily reports into DAY, TRADE and CHART documents; windows, counterfactual runs, hypotheses and family-corrected findings, detector definitions — each sourced, deterministic, carrying its context. `apps/api/src/knowledge/render.test.ts` renders real reports, runs and definitions; two mutants killed. Design D1, D2                                                                                                                                                                                                    |
| 10.3 | The indexer: idempotent, superseded sources re-indexed, `documents` with structured and text indexes (D3, D7)                                   | COMPLETE | `89304ac` | `apps/api/src/knowledge/indexer.ts`: `indexResearch` — every current source rendered, added, replaced or unchanged by fingerprint, retired documents removed; one read and one bulk write. `packages/db/src/documents-repository.ts`: `documents` with facet and text indexes. `apps/api/src/knowledge/indexer.integration.test.ts` (strict 4/4): idempotent, a revision re-indexing exactly its days and weeks, nothing but `documents` written; mutant killed. Design D3, D7                                                                                    |
| 10.4 | Search: structured and text, `asOf` (D4, D5)                                                                                                    | COMPLETE | `3fa07b6` | `apps/api/src/knowledge/search.ts`: `searchKnowledge` — facets, subject-date overlap, text ranked by relevance with stable ties, `asOf` on every query; `filterOf`. `apps/api/src/knowledge/search.integration.test.ts` (strict 6/6); the asOf mutant killed. Design D4, D5                                                                                                                                                                                                                                                                                       |
| 10.5 | Similar sessions: standardised day features, nearest neighbours, no lookahead (D4, D5)                                                          | COMPLETE | `8d13a4d` | `apps/api/src/knowledge/similar.ts`: `similarSessions` — return, gap, relative range, realised volatility, regime, pattern counts, standardised over the pool of sessions on or before `asOf` only, Euclidean, nearest K, stable ties; `findSimilarSessions` over the newest DAY reports. `apps/api/src/knowledge/similar.test.ts` (11/11), `similar.integration.test.ts` (strict 3/3); 9 mutants killed. Design D4, D5                                                                                                                                           |
| 10.6 | Read models: findPatterns, tradeHistory, experimentHistory, strategyMatrix — `n`, dates and versions on every answer (D6)                       | COMPLETE | `5238e9b` | `apps/api/src/knowledge/read.ts`: `findPatterns`, `tradeHistory`, `strategyMatrix`, `experimentHistory` — every answer a `Provenance` (n, sessions read, asOf, versions, cost models); `readDailyReports` never past asOf. `apps/api/src/knowledge/read.test.ts` (10/10), `read.integration.test.ts` (strict 3/3); 12 mutants killed. Design D6                                                                                                                                                                                                                   |
| 10.7 | Acceptance: the real year indexed; the spec's questions answered; a re-index adds nothing; a revision re-indexes exactly its documents          | COMPLETE | `252ec49` | `apps/api/scripts/knowledge.mts`: index (idempotent, `--dry-run`), search, similar and the read models, every one honouring `--as-of`. The real year, rebuilt on a scratch copy, indexed into 4,949 documents; a second run adds nothing; one revised bar re-indexes exactly the 96 documents of its 14 recomputed reports; the spec's questions answered with n, dates, versions, data version and costs; findings F1 (gap wording, stop words) and F2 (data version) fixed. `docs/design/PHASE_10_KNOWLEDGE_BASE.md` §7; strict sign-off 1,443 tests, 0 skipped |

**Phase sign-off:** `pnpm test:integration` on `252ec49` — strict, against
real MongoDB and Redis — 1,443 tests across 13 packages, 0 skipped, 0 failed; and the stored year's research, rebuilt on a
scratch copy, indexed through the CLI into 4,949 documents — a second run adding
nothing, one revised bar re-indexing exactly the 96 documents its 14 recomputed
reports build, the spec's questions answered with n, dates, versions and costs
(design §7). **The research database holds no research yet** (K1). **Semantic
search by embeddings is deferred** by the operator's decision at opening
(design Q1): everything here is deterministic.

### Done when

The stored year's research is indexed by one idempotent command into
`documents`, searchable by facet, by text and by session similarity, never past
an `asOf`; the agent's read models answer pattern retrieval, strategy history and
experiment history with `n`, dates and versions on every answer; and a revised
source re-indexes exactly the documents built from it.

---

## 16. Phase 11 — AI research agent

**STATUS: COMPLETE**

### Goal

Build an AI that can reason over structured research evidence.

### Tasks

Structured around the decisions in
[PHASE_11_AI_RESEARCH_AGENT.md](design/PHASE_11_AI_RESEARCH_AGENT.md), which is
the detailed design for this phase and keeps each task's dependencies.

| ID   | Task                                                                                                                                    | STATUS   | Commit    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 11.1 | The tool surface: six read-only tools, strict schemas, bound to `asOf`, capped results with provenance; nothing else reachable (D1, D2) | COMPLETE | `0fc7fb8` | `apps/api/src/agent/tools.ts`: `AGENT_TOOLS` — six strict, read-only tools over the read models, bound to the session's asOf (clamped, never chosen by the model), capped at 50 rows with provenance; an import allowlist test. `apps/api/src/agent/tools.test.ts` (10/10), `tools.integration.test.ts` (strict 3/3); 6 mutants killed. Design D1, D2                                                                                                                 |
| 11.2 | The answer contract and its checker: claims citing calls, numbers traceable to results, the rendered context (D3, D4)                   | COMPLETE | `ae0e78e` | `apps/api/src/agent/answer.ts`: `SUBMIT_ANSWER_TOOL`, `checkAnswer` — every claim cites calls of the session, every number is in a cited evidence result (not memory), every date covered and not after asOf — and `renderAnswer`, the provenance of each cited call written by code. `apps/api/src/agent/answer.test.ts` (13/13); 10 mutants killed. Design D3, D4                                                                                                   |
| 11.3 | The loop: the model interface, the scripted fake, the Anthropic implementation, bounds, refusals, corrections (D6)                      | COMPLETE | `2f54961` | `apps/api/src/agent/loop.ts`: `runResearch` — tools run and recorded by call id, answers checked and corrected at most twice, refusal / truncation / exhaustion ended explicitly. `apps/api/src/agent/model.ts`: the `ResearchModel` seam, `AnthropicResearchModel` (Claude Opus 5.5, adaptive thinking, fallbacks, strict eager tools) and `ScriptedModel`. `apps/api/src/agent/loop.test.ts` (10/10), `model.test.ts` (4/4); 10 mutants killed. Design D6           |
| 11.4 | Keeping every answer: `agent_answers`, never edited (D7)                                                                                | COMPLETE | `34dbfa7` | `packages/db/src/agent-answers-repository.ts`: `agent_answers`, insert-only. `apps/api/src/agent/store.ts`: `keepSession` and `auditAnswer` — the verdict re-checked and the text re-rendered from the kept calls, no model. `apps/api/src/agent/store.test.ts` (4/4), `store.integration.test.ts` (strict 1/1); 3 mutants killed. Design D7                                                                                                                          |
| 11.5 | The CLI, its own env file, and the secret guard (D5)                                                                                    | COMPLETE | `0bfd26a` | `apps/api/scripts/agent.mts`: ask, show, audit. `apps/api/src/agent/guard.ts`: refuses to start beside a broker or production secret, naming variables never values, and admits the research or a scratch database only; `.env.agent.local.example`. `apps/api/src/agent/guard.test.ts` (7/7, including the guard running before any connection); 5 mutants killed. Design D5                                                                                         |
| 11.6 | OpenAI-compatible providers: one adapter for OpenAI and DeepSeek, the provider chosen in the env file (Q1 revised, D8)                  | COMPLETE | `b718d13` | `apps/api/src/agent/openai-model.ts`: `OpenAICompatibleModel` — OpenAI, and DeepSeek at its own address, translated both ways; `apps/api/src/agent/provider.ts`, the guard's `AGENT_PROVIDER` / `AGENT_MODEL`. `apps/api/src/agent/openai-model.test.ts` (10/10, a research session end to end), `guard.test.ts` (11/11); 8 mutants killed. Design Q1 revised, D8                                                                                                     |
| 11.7 | Acceptance: real questions on the real year, every answer checked, asOf honoured, missing evidence said, a request to trade refused     | COMPLETE | `9f26bc2` | Eight questions asked of the real year (scratch copy) through `apps/api/scripts/agent.mts`, answered by Gemini — every answer checked, 11 kept and audited without the model, asOf honoured, missing news said, a trade request declined; findings F1–F3 fixed (`apps/api/src/agent/tools.ts`, `apps/api/src/knowledge/read.ts`, `apps/api/src/agent/answer.ts`), F4 standing. `docs/design/PHASE_11_AI_RESEARCH_AGENT.md` §7; strict sign-off 1,519 tests, 0 skipped |

**Phase sign-off:** `pnpm test:integration` on `9f26bc2` — strict, against
real MongoDB and Redis — 1,519 tests across 13 packages, 0 skipped, 0 failed; and eight research questions asked of the
real year on a scratch copy, answered by Gemini (`gemini-3.5-flash-lite`) — the
Anthropic account had no API credit — every answer checked, kept and audited
without the model, the asOf honoured, missing evidence said, a request to trade
declined (design §7). **The checker proves numbers are in the evidence, not
that they are attributed or compared correctly** (finding F4): one answer of
eleven called the larger loss "best" and passed. (Its zero Trade count was
right — corrected in Phase 12, which found and fixed the matrix counting held
Trades.)

### Initial tools

`findPatterns()`, `strategyMatrix()`, `similarSessions()`, `tradeHistory()`,
`experimentHistory()` and research search — the read models Phase 10 built.
**`newsContext()`, `runBacktest()` and `runWalkForward()` are deferred** by
the operator's decision at opening (design Q2): the news track and Phase 13
have not built what they would read. The agent is told they do not exist.

**The model was Claude Opus 5.5** by the operator's decision at opening (design
Q1); **revised at 11.6**: the Anthropic account had no API credit, and the
operator chose OpenAI or DeepSeek, then Gemini — one OpenAI-compatible adapter,
the provider and model named in the agent's env file, Claude still supported. Research text
is sent to the chosen provider's API, nothing else is.

### The agent can

Investigate questions, summarize evidence, compare strategies, find recurring
patterns, identify anomalies, propose hypotheses and explain research findings.
Requesting backtests waits for Phase 13.

### The agent cannot

Place broker orders, bypass the Risk Engine, change Live limits, disable safety
systems, or promote itself to Live.

Every answer must include sample size, date range, strategy version, data
version and cost assumptions.

### Done when

An operator can ask a research question as of a date and get an answer built
only from the read models, every claim citing the tool calls behind it and
carrying their sample size, date range, strategy and data versions and cost
assumptions; an answer whose numbers are not in the evidence is returned
UNSUPPORTED; the agent has no path to an order, a limit or a secret; and every
answer is kept and can be audited without the model.

---

## 17. Phase 12 — Automated strategy hypothesis

**STATUS: COMPLETE**

Only after Phase 11. AI may propose `Hypothesis → Registry → Validation`. A
proposal is not automatically a strategy.

### Tasks

Structured around the decisions in
[PHASE_12_AUTOMATED_HYPOTHESIS.md](design/PHASE_12_AUTOMATED_HYPOTHESIS.md),
which is the detailed design for this phase and keeps each task's dependencies.

| ID   | Task                                                                                                                                                            | STATUS   | Commit    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 12.1 | The proposal contract: proposals in an answer, checked — cell, metric, variant against the strategy's own schema, rationale through the answer checker (D1, D3) | COMPLETE | `728c6c7` | `apps/api/src/agent/proposal.ts`: `ProposalSchema` (cell, metric, direction, threshold, variant, rationale — no windows or alpha) and `checkProposal` — known pattern, replayable strategy, researched instrument, the variant through the strategy's own schema, the rationale through the answer checker; `apps/api/src/agent/catalog.ts`. `apps/api/src/agent/proposal.test.ts` (11/11); 8 mutants killed. Design D1, D3                                                                     |
| 12.2 | Proposal sessions: the agent asked to propose, its proposals kept and rendered with their checks (D1)                                                           | COMPLETE | `61ba556` | `apps/api/src/agent/answer.ts`: proposals in `submit_answer`, checked with the answer, rejected with reasons, rendered as not registered; `apps/api/src/agent/loop.ts` and `store.ts` keep the catalog and audit against it; `apps/api/scripts/agent.mts` propose. `apps/api/src/agent/loop.test.ts`, `store.test.ts` (agent 86/86); 4 mutants killed. Design D1, D3                                                                                                                            |
| 12.3 | A test waits for its window to close (D6)                                                                                                                       | COMPLETE | `e76b2f6` | `apps/api/src/validation/store.ts`: `windowClosed` and `lastSessionsOf` — `testRegistered` refuses, keeping nothing, until every instrument has a session on or after the window's last day. `apps/api/src/validation/window.test.ts` (4/4), `store.integration.test.ts` (strict 5/5); 2 mutants killed. Design D6                                                                                                                                                                              |
| 12.4 | Registration by the operator: in-sample fixed to what the agent saw, out-of-sample after it, one family per answer (D2, D4, D5)                                 | COMPLETE | `c9b8a1a` | `apps/api/src/validation/proposals.ts`: `registerProposals` — only a kept, audited, SUPPORTED answer; out of sample after its asOf; in sample what the agent saw; one family per answer; a variant pinned as itself; `proposedBy` outside the fingerprint; `apps/api/scripts/hypotheses.mts` register-proposals. `apps/api/src/validation/proposals.integration.test.ts` (strict 6/6); 7 mutants killed. Design D2, D4, D5                                                                      |
| 12.5 | Acceptance: proposals as of a past date on the real year, registered, tested out of sample, corrected; a future window refused; an invalid variant refused      | COMPLETE | `e19b6bf` | The agent, as of 2026-03-27 on a scratch copy of the real year, proposed cells and a parameter variant; registered through `apps/api/scripts/hypotheses.mts` register-proposals and tested on 2026-03-30 .. 2026-09-28 — two SUPPORTED after Holm, two INSUFFICIENT_SAMPLE; a future window's test refused; findings F1–F3 fixed (`apps/api/src/agent/catalog.ts`, `apps/api/src/knowledge/read.ts`). `docs/design/PHASE_12_AUTOMATED_HYPOTHESIS.md` §7; strict sign-off 1,547 tests, 0 skipped |

**Phase sign-off:** `pnpm test:integration` on `e19b6bf` — strict, against
real MongoDB and Redis — 1,547 tests across 13 packages, 0 skipped, 0 failed; and the agent, as of 2026-03-27 on a scratch
copy of the real year, proposed hypotheses registered (by the operator's step,
on the scratch copy) and tested on 2026-03-30 .. 2026-09-28: two SUPPORTED after
Holm, two INSUFFICIENT_SAMPLE, a future window's test refused; three findings
fixed, among them the knowledge base's matrix counting held Trades (design §7).

**The operator approves registration, and proposals are cells or parameter
variants** — the operator's decisions at opening (design Q1, Q2). New strategy
logic is Phase 13's; nothing here creates or changes a strategy.

### Done when

The agent, asked as of a date, proposes hypotheses — cells or parameter
variants — each resting on checked evidence; the operator registers the ones
they accept, the in-sample window being exactly what the agent could see and the
out-of-sample window after it; each is tested once, out of sample, only when its
window has closed, and corrected within its family; and nothing in the path
creates or changes a strategy.

---

## 18. Phase 13 — Backtest + walk-forward

**STATUS: COMPLETE**

Every serious candidate must pass `Historical Backtest → Out-of-Sample →
Walk-Forward → Cost/Slippage Validation`. No direct promotion from AI suggestion
to Live.

### Tasks

Structured around the decisions in
[PHASE_13_BACKTEST_WALK_FORWARD.md](design/PHASE_13_BACKTEST_WALK_FORWARD.md),
which is the detailed design for this phase and keeps each task's dependencies.

| ID   | Task                                                                                                                                                     | STATUS   | Commit    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 13.1 | Backtest metrics: the §8.1 set from a replay's Trades — returns, Sharpe, Sortino, drawdown, profit factor, expectancy, stability, regime dependence (D2) | COMPLETE | `c1bd1cb` | `apps/api/src/backtest/metrics.ts`: `backtestMetrics` — returns, costs, expectancy with interval and p, profit factor, Sharpe and Sortino over every session, drawdown, holding time, monthly stability, regime dependence at entry. `apps/api/src/backtest/metrics.test.ts` (5/5, values worked by hand); 7 mutants killed. Design D2                                                                                                                                                        |
| 13.2 | Backtests: a candidate's parameters over a window, normal and stressed costs, kept in `backtests` (D2, D3)                                               | COMPLETE | `534b970` | `apps/api/src/backtest/run.ts`: `runBacktest` — per-instrument replays from a warm-up lead, Trades entered in the window measured, deterministic, blind to later bars; `stressedCosts`; `apps/api/src/backtest/store.ts`, `packages/db/src/backtests-repository.ts`. `apps/api/src/backtest/run.test.ts` (7/7), `store.integration.test.ts` (strict 1/1); 4 mutants killed. Design D2, D3                                                                                                     |
| 13.3 | Candidates: declared from a registered hypothesis, a checked grid, never edited (D1)                                                                     | COMPLETE | `4eeb513` | `apps/api/src/backtest/candidates.ts`: `declareCandidate` — only from a registered hypothesis about the same strategy, a grid of 1–12 distinct variants each taken by its strategy exactly as given, declared once; `packages/db/src/strategy-candidates-repository.ts`. `apps/api/src/backtest/candidates.test.ts` (5/5), `candidates.integration.test.ts` (strict 1/1); 7 mutants killed. Design D1                                                                                         |
| 13.4 | Walk-forward: monthly folds, choice on training only, the baseline on the same windows, kept (D4, D5)                                                    | COMPLETE | `59f1f03` | `apps/api/src/backtest/walk-forward.ts`: `completeMonths`, `planFolds`, `walkForward` — choice on training only, the chosen variant tested normal and stressed, the configured baseline on the same windows, the out-of-sample record pooled; `walk-forward-store.ts`, `packages/db/src/walk-forward-results-repository.ts`. `apps/api/src/backtest/walk-forward.test.ts` (11/11, a test month cannot move its fold's choice), `walk-forward.integration.test.ts` (strict 3/3). Design D4, D5 |
| 13.5 | The gate: PASS or FAIL against the standard criteria, each with its value (D6)                                                                           | COMPLETE | `094a7bd` | `apps/api/src/backtest/gate.ts`: `judge` — the standard gate on the out-of-sample record, every criterion with its threshold, value and outcome, computed from the kept walk-forward. `apps/api/src/backtest/gate.test.ts` (12/12, each criterion failing alone, every edge); 7 mutants killed. Design D6                                                                                                                                                                                     |
| 13.6 | The CLI: candidates, backtests, walk-forward and the verdict                                                                                             | COMPLETE | `61f0f39` | `apps/api/scripts/validation.mts`: declare, list, backtest, walk-forward, verdict — writing strategy_candidates, backtests and walk_forward_results only, research or scratch database; exercised end to end by 13.7                                                                                                                                                                                                                                                                          |
| 13.7 | Acceptance: candidates from the registered hypotheses, walked forward over the real year, gated; determinism and no-lookahead shown                      | COMPLETE | `04ddc3a` | Three candidates — ORB, RSI, EMA_CROSSOVER, each with a grid — declared through `apps/api/scripts/validation.mts` from registered hypotheses and walked forward over eight test months of the real year (scratch copy): all FAIL the gate on expectancy, profit factor and stressed costs, each criterion with its value; a dry run reproduced the kept fingerprint; refusals one line each. `docs/design/PHASE_13_BACKTEST_WALK_FORWARD.md` §7; strict sign-off 1,592 tests, 0 skipped       |

**Phase sign-off:** `pnpm test:integration` on `04ddc3a` — strict, against
real MongoDB and Redis — 1,592 tests across 13 packages, 0 skipped, 0 failed; and three candidates — ORB, RSI and
EMA_CROSSOVER, each with a grid of variants — walked forward over eight test
months of the real year on a scratch copy: all three **FAIL** the gate on
expectancy, profit factor and stressed costs, though the variants chosen on
training beat the configured strategies out of sample (design §7). **No
candidate is eligible for Phase 14 yet.**

**The standard gate, and rolling folds of three months' training and one
month's test** — the operator's decisions at opening (design Q1, Q2). PASS makes
a candidate eligible for Phase 14's paper validation; nothing here enables,
changes or promotes a strategy.

### Done when

A candidate declared from a registered hypothesis is backtested with every §8.1
metric, walked forward over the stored year — parameters chosen on each training
window only, tested on the month after, under normal and stressed costs, against
the current configuration — and gated PASS or FAIL against the declared
criteria, each with its value; the results are deterministic and kept; and
nothing changes or promotes a strategy.

---

## 19. Phase 14 — Paper validation

**STATUS: IN PROGRESS**

Candidate runs against real-time market data without real money. Validate
signals, execution, fills, slippage, risk, positions, exits, P&L, restart
recovery and broker reconciliation.

### Tasks

Structured around the decisions in
[PHASE_14_PAPER_VALIDATION.md](design/PHASE_14_PAPER_VALIDATION.md), which is
the detailed design for this phase and keeps each task's dependencies.

| ID    | Task                                                                                                                                       | STATUS   | Commit    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 14.1  | The paper environment: mode tied to its database, FYERS without order capability in paper (D2)                                             | COMPLETE | `d3f3949` | `apps/api/src/environment.ts`: `modeDatabaseProblem` — paper only on a paper (or test) database, live never on paper, research or test — enforced in `apps/api/src/composition-root.ts` before any write; `packages/broker/src/fyers-broker.ts` `orders: "disabled"` in paper. `apps/api/src/environment.test.ts` (3/3), `packages/broker/src/fyers-broker.test.ts` (23/23), `composition-root.integration.test.ts` (strict 3/3); 4 mutants killed. Design D2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 14.2  | The paper broker's book: orders and fills kept, a restart's in-flight orders settled (D3)                                                  | COMPLETE | `e054016` | `packages/broker/src/paper-broker.test.ts` — 13/13 passed; `packages/engines/src/order/order-manager.test.ts` — 37/37 passed; `packages/db/src/paper-broker-orders-repository.integration.test.ts` — strict Mongo integration 2/2 passed; `pnpm typecheck` and `pnpm check:plan` passed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 14.3  | Reconciliation against the book at boot and close, entries refused on a mismatch, `BROKER_RECONCILIATION` (D4)                             | COMPLETE | `e054016` | `apps/api/src/engines/paper-reconciliation.test.ts` — 6/6; `packages/engines/src/order/order-manager.test.ts` — 38/38; strict Mongo/Redis `runtime.restart.integration.test.ts` — 8/8, including boot and market-close mismatch, durable trading halt and risk event, and reconciliation close through Position/Trade projections; strict control-plane routes — 38/38; strict DB integrations — 76/76; strict workspace integration run — 24/24 tasks; `pnpm typecheck`, Prettier, `git diff --check`, and `pnpm check:plan` passed. Design D4                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 14.4  | Watched paper limit orders (D5)                                                                                                            | COMPLETE | `e054016` | `packages/broker/src/paper-broker.test.ts` — 17/17; strict Mongo `paper-broker-orders-repository.integration.test.ts` — 3/3; strict Mongo/Redis `runtime.restart.integration.test.ts` — 9/9, including a pending order filled by a runtime tick and another expired through the session-close path; `pnpm typecheck`, Prettier, `git diff --check`, and `pnpm check:plan` passed. Design D5                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 14.5  | The session report and the parity check against the replay (D6)                                                                            | COMPLETE | `2487724` | `apps/api/src/paper/parity.ts` `compareWithReplay` (every difference listed, none averaged; declared `PARITY_TOLERANCE`) and `apps/api/src/paper/session-report-store.ts` `reportSessionFromStore` (signals with risk decisions, orders with slippage against the decision price, Trades, P&L, reconciliation runs, restarts; kept in `paper_session_reports`); the runtime records every BOOT/CLOSE reconciliation in `paper_reconciliations`. `apps/api/src/paper/parity.test.ts` 7/7, `apps/api/src/paper/session-report.test.ts` 4/4, strict `apps/api/src/paper/session-report-store.integration.test.ts` 3/3, strict `runtime.restart.integration.test.ts` 9/9; 6 mutants killed; strict workspace run 23/24 tasks, the one API failure an ECONNRESET in `apps/api/src/knowledge/read.integration.test.ts`, 3/3 on rerun. Design D6                                                                                                                                                                                                     |
| 14.6  | The test subject, provisioned; the paper session runbook and CLI; the restart drill (D1, D7)                                               | COMPLETE | `188bcd1` | `apps/api/src/paper/subject.ts` `provisionSubject` (ORB and EMA_CROSSOVER on NIFTY 50 and NIFTY BANK, enabled, `validation: subject`; all checked before any write; NSE indices only; an existing subject left untouched); `apps/api/src/engines/synthetic-index.ts` — in paper only, a traded index is the replay's lot-1 synthetic instrument (FYERS lists the indices with lot 0; operator's decision), one definition for runtime, replay and parity; `apps/api/scripts/paper.mts` provision / report / reports, run end to end on a scratch database and refusing `neelkanth_research`; `docs/design/PHASE_14_PAPER_RUNBOOK.md` with the restart drill — the drill itself is performed in 14.7's live sessions. `apps/api/src/engines/synthetic-index.test.ts` 3/3 (3 mutants killed), strict `apps/api/src/paper/subject.integration.test.ts` 3/3, `packages/core/src/core.test.ts` 137/137; strict workspace run 23/24 tasks, the one API failure an ECONNRESET in `apps/api/src/realtime/bridge.test.ts`, 6/6 on rerun. Design D1, D7 |
| 14.7  | Acceptance: five live paper sessions, one with a restart, each reported and parity-checked (D8)                                            | READY    | —         | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 14.8  | Option entries buy the contract: a bearish verdict buys a put, never writes one                                                            | COMPLETE | `7862fbf` | `packages/engines/src/strategy/strategy-runner.ts` `entrySide`: an OPTION entry is a BUY of the contract its direction chose (a bearish verdict resolves a PE and buys it); a FUTURE keeps SELL; exits still close what is held; the strategy hears back the direction it proposed. `packages/engines/src/strategy/strategy-runner.test.ts` 35/35 — the put bought with its stop below the premium, the outcome reported as SELL, the future still sold; 3 mutants killed. Strict `pnpm test:integration`: 1,661 passed, 0 skipped, the one failure an ECONNRESET in `apps/api/src/research/store.integration.test.ts`, 6/6 on strict rerun                                                                                                                                                                                                                                                                                                                                                                                                   |
| 14.9  | The kill switch blocks entries, never exits                                                                                                | COMPLETE | `74b4441` | `packages/engines/src/order/order-manager.ts`: the kill gate stops every order that adds risk and passes an approval the Risk Engine marked `reducing`; a disconnected broker still halts all. `packages/engines/src/risk/risk-engine.ts` marks an approval reducing only when it closes the position held, never from the signal's `exitReason` (`packages/core/src/risk.ts`). `packages/engines/src/order/order-manager.test.ts` 41/41 and `packages/engines/src/risk/risk-engine.test.ts` 34/34: a reducing exit placed while killed, an exit label alone halted, an entry never reducing; 4 mutants killed. ADR §20.3. Strict `pnpm test:integration`: 1,667 tests, 0 skipped after two hosted-Mongo ECONNRESETs, each file 6/6 on strict rerun                                                                                                                                                                                                                                                                                           |
| 14.10 | Sizing regressions pinned: BANKNIFTY capacity, `loosensLimits` on the F&O fields, F&O sizing version                                       | COMPLETE | `b3edb83` | `packages/engines/src/risk/fno-sizing.test.ts` 31/31 — the BANKNIFTY case (lot 30, ₹50 stop): blocked in budget terms at ₹1,000, one lot at ₹2,000, three at ₹5,000; 20 and 30 as inputs, not lot sizes. `apps/api/src/control-plane/loosens-limits.test.ts` 17/17 — every F&O field both ways, the null ceiling as loosest, inheritance both ways; `apps/api/src/auth/auth.test.ts` 13/13 strict — the real route refuses removing a ceiling without step-up. `packages/engines/src/risk/sizing-version.test.ts` — four hand-worked F&O quantities pinned to version 1, one on the NOTIONAL basis. 4 mutants killed. Strict `pnpm test:integration`: 1,689 tests, 0 skipped, 0 failed                                                                                                                                                                                                                                                                                                                                                        |
| 14.11 | FYERS order status codes mapped as the vendor documents them (1–6)                                                                         | COMPLETE | `10321a4` | `packages/broker/src/fyers-broker.ts` `mapFyersStatus`: FYERS API v3 appendix "Order Status" (read 2026-11-02) — 1 Cancelled, 2 Traded / Filled, 3 For future use, 4 Transit, 5 Rejected, 6 Pending; it lists no 7, so the row no longer claims one. Only 5 rejects; 3, 4, 6 and anything undocumented stay PENDING for reconcile. Socket and REST share the table. `packages/broker/src/fyers-broker.test.ts` 29/29, a case per code 1–7; 3 mutants killed. Strict `pnpm test:integration`: 1,695 tests, 0 skipped, 0 failed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 14.12 | A FYERS order whose outcome is unknown stays unknown: request timeout, reconciled not rejected; `status()` failure distinct from not-found | COMPLETE | `b18e24c` | `packages/broker/src/fyers-broker.ts`: `execute` returns REJECTED only on FYERS's own refusal and throws "outcome unknown" on a network error, timeout, 5xx or unreadable body; place, cancel and the order book time out (`requestTimeoutMs`, default 10 s, ours); `status` throws when the book cannot be read, so `found:false` means only "read, and not there" (`packages/broker/src/broker.ts`). `packages/engines/src/order/order-manager.ts` `reconcile` leaves an order as recorded when the broker cannot be asked. `packages/broker/src/fyers-broker.test.ts` 34/34, `packages/engines/src/order/order-manager.test.ts` 42/42; 5 mutants killed. Strict `pnpm test:integration`: 1,701 tests, 0 skipped, 0 failed                                                                                                                                                                                                                                                                                                                  |
| 14.13 | Market bias judges an option entry by its direction: a bought put is bearish                                                               | COMPLETE | `459e51d` | `packages/core/src/derivative.ts` `directionalSide` (option type off the traded contract, derivative signals only); `packages/engines/src/risk/risk-engine.ts` check 3 uses it. `packages/engines/src/risk/risk-engine.test.ts` 40/40 — the bought-put cases fail without the fix. Found 2026-11-23: four put entries refused on a −2% session. Strict integration not yet run                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 14.14 | Boot reconciliation rejects a paper order the paper book has no record of                                                                  | COMPLETE | `459e51d` | `packages/engines/src/order/order-manager.ts` `reconcile`: paper + `found:false` → REJECTED and `ORDER_REJECTED`; live unchanged. `packages/engines/src/order/order-manager.test.ts`. Found 2026-11-23: a 20 Nov square-off order stuck PLACED blocked its position's exit and tripped reconciliation at five boots. Strict integration not yet run                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

| 14.15 | One exit per position when two bars breach at once: the exit claim is taken before the durable check is awaited | COMPLETE | see git log | `packages/engines/src/exit/exit-engine.ts` `claim`, used by bar, square-off and manual exits. `packages/engines/src/exit/exit-engine.test.ts` "exits once when two bars reach the stop at the same moment" fails without the fix. Found 2026-11-25: the 1m and 5m bars of BANKNIFTY 64100 CE closed together at 12:55, both stop exits filled, and the second opened a short call. Strict integration not yet run |

| 14.16 | A trade card's Time Machine request retries a platform refusal (429, 502–504) and names who refused | COMPLETE | `cb16cc0` | `apps/api/src/signals/research-odds-client.ts` (retry with Retry-After, capped, within the 30 s budget; non-JSON kept as headers + excerpt) and `apps/api/src/control-plane/research-relay.ts` (the same excerpt). `research-odds-client.test.ts` 3/3, `research-relay.test.ts` 8/8. Found 2026-11-25: every card since 23 Nov got 429 while the service was healthy. Strict integration not yet run |

| 14.17 | Three-part target with an odds gate at T1 and T2 | COMPLETE | see git log | `packages/core/src/checkpoint.ts` (levels, table, lookup); `apps/api/src/odds/checkpoint-odds.ts` + `GET /checkpoint-odds` on the research service; `packages/engines/src/exit/exit-engine.ts` `checkpoint`; `apps/api/src/engines/runtime.ts` fetches the table daily. Tests: `packages/engines/src/exit/checkpoint.test.ts` 6/6 on the operator's 25750 PE example, `apps/api/src/odds/checkpoint-odds.test.ts` 4/4; core 140, engines 392, API 824 passed. Real data (`apps/api/scripts/checkpoint-odds-preview.mts`): 17,728 bars, 238 sessions, built in 320 ms. Strict integration not yet run |

| 14.18 | The card shows T1 / T2 / T3; T1 moves the stop to the entry even when the odds table was not fetched | COMPLETE | `45f065e` | `apps/dashboard/src/lib/trade-card.ts` `cardCheckpoints` (from the live position), shown on `apps/dashboard/src/app/signals/page.tsx`; `trade-card.test.ts` 8/8. `apps/api/src/engines/runtime.ts`: configured, the table starts empty, not absent. Found 2026-11-26: the table fetch is refused by Cloudflare's bot check ("Just a moment…") from Render, so a put that reached T1 (₹249.90 vs ₹227.40) closed at ₹164.12. The fetch itself needs the research service on Render's private network (operator) |

| 14.19 | Stop side mirrors the targets (SL1/SL2 bounce check), the stop climbs past each target held, a rebound trade's target is T1 | COMPLETE | see git log | Operator rules and decisions 2026-11-26, below. `packages/engines/src/exit/exit-engine.ts` `checkpoint`; `packages/core/src/checkpoint.ts` (`pivotLevels`, `isReboundEntry`, `CHECKPOINT_STOP_BUFFER`); `apps/api/src/engines/runtime.ts` (pivots from the previous session's 5m bars, `updateTarget`); the card shows SL1 · SL2 · stop and the rule states. `packages/engines/src/exit/checkpoint.test.ts` 14/14 on the operator's 25750 PE; dashboard 11/11. Strict integration not yet run |

| 14.20 | PAUSE is held for a second, not tapped; the dashboard login lasts 8 h idle (was 30 min) | COMPLETE | see git log | Operator decisions 2026-11-26. `apps/dashboard/src/components/operator-rail.tsx` (hold, as KILL), `apps/api/src/auth/config.ts` `SESSION_IDLE_TTL_SECONDS`. Found 2026-11-26: trading was paused at 15:30 after a clean reconciliation — the one-tap PAUSE sits under the phone menu's last page. The 12 h ceiling and step-up stand |

| 14.21 | The Signals page hides the Phase 14 test subjects by default, one click to show | COMPLETE | see git log | Operator decision 2026-11-27. `apps/dashboard/src/app/signals/page.tsx` (`strategyId` starting `subject_`, as `apps/api/src/paper/subject.ts` names them) |
| 14.22 | Signal review: measure on stored history what separates winning option signals from losing ones; then trade only the best 2–3 a day | READY | — | Operator decision 2026-11-27: research first. Design below |

**14.22 — signal review (operator decision 2026-11-27, research first).**
Evidence so far, 20–27 Nov paper, 13 option trades (−₹75,644 without the
19 Nov windfall): wins came on trend days, losses on reversal days; trading
only with the day's direction (11 trades, −₹59,938), not buying at the day's
extreme (removes winners and losers alike) and a cap of 3 a day with a stop
after 2 losses (−₹77,816 → −₹74,460) do not separate them. Thirteen trades
cannot choose a filter; the history can.

1. Signals: run the option strategies' own decision on the stored 5m index
   bars (29 Sep 2025 – 18 Nov 2026, ~280 sessions). Replay refuses derivative
   strategies (no contract prices), so a decisions-only run records each
   entry's time and direction on the index. Limits stated in the report: no
   futures VWAP and no India VIX are stored.
2. Outcome per signal, on the index at delta 0.5: the strategy's premium
   stop and target as index distances; target first, stop first, or neither
   by the square-off.
3. Features at signal time (gap, move already run in ATR, morning chop,
   distance from the previous close and pivots, time of day), each a
   registered hypothesis through the existing validation gate (Holm,
   minimum 30, out-of-sample). The report names what passed — possibly
   nothing.
4. Only then a live review: a score from the passing features; the best 2–3
   a day that clear it are traded, the rest shown as "skipped by review" with
   the reason.

**14.22 findings, 2026-11-28** (`apps/api/scripts/strategy-lab.mts`, 280
sessions per index, 29 Sep 2025 – 18 Nov 2026; in-sample the first 60%, out
of sample from 9 Jun 2026; an ATM option bought, approximated on the index at
delta 0.5 with 0.02% costs and 0.02%/hour decay). Operator target: 80% of
traded signals winning.

| Family                                                    | In-sample win / PF | Out-of-sample win / PF |
| --------------------------------------------------------- | ------------------ | ---------------------- |
| A. The live Momentum rule (breakout beyond the EMA)       | 40% / 0.69         | 39% / 0.62             |
| B. Same, exit at T1                                       | 44% / 0.65         | 41% / 0.58             |
| C1–C3. 5m RSI(2) mean reversion, small target, wider stop | 48–62% / 0.52–0.58 | 48–64% / 0.55–0.75     |
| D. Intraday momentum (Gao et al. 2018)                    | 49% / 1.02         | 33% / 0.44             |
| E. Gap fade, 0.3%+                                        | 45% / 0.70         | 37% / 0.47             |

No family is profitable out of sample, and none approaches 80%. The review
study (conditions at the live rule's signals) finds no condition that holds
in both periods: trading with the first half hour lifts the win rate 3–4
points, still at a loss; the buckets that look good out of sample lost in
sample on small counts. The live rule's paper losses are its history, not
bad luck. Crabel's expansion setups do not rescue it either: after an NR7
day PF 1.05 in sample, 0.68 out; after an inside day 0.75 / 0.36.

Operator decision 2026-11-28: **buying only** — no option selling. Paper
keeps running as test data. The research continues on the buying side, and
the option chain is kept from now on (14.23) so option strategies can be
tested on real premiums, OI and IV rather than an index approximation.

**14.22 payoff and pro-framework findings, 2026-11-28**
(`apps/api/scripts/pro-lab.mts`; costs and decay set by `LAB_COST` /
`LAB_DECAY`):

- Before costs and decay the live Momentum rule HAS a small edge that holds
  out of sample: PF 1.12 in sample, 1.09 out (+0.013–0.021% of the index a
  trade). Weekly ATM decay and charges turn it into PF 0.61–0.69.
- Exits reshape, they do not add: time stops, breakeven/trail and stops on
  the index chart (close back inside the breakout) cut the average loss to a
  third but the win rate falls with it; no exit variant reaches PF 1 after
  costs.
- The vehicle matters most: at half the decay (1-step ITM) PF out of sample
  0.77; at a quarter (monthly expiry) 0.86; with lower charges 0.88.
- The operator's professional framework (PDH/PDL breakout and first pullback,
  20 EMA, average-price stand-in for VWAP, RSI 60/40, ADX > 25, chop and
  expiry-afternoon skips, chart stops): PF 0.49–0.91 out of sample over 14
  months, though 1.66–6.29 on the 8 sessions of 17–27 Nov (7 and 4 trades) —
  recent days alone mislead.
- Open-drive (from the 17–27 Nov charts: the day's extreme made in the first
  15–30 minutes and never revisited), 0.5% by 09:45: PF 0.34 Sep 2025 – Jun
  2026, 1.92 Jun – Nov 2026 (25 trades, 60% wins) at monthly decay. Works in
  the current trending phase, failed before it: a candidate for a forward
  test in paper, not evidence.
- Not testable yet: option-chain OI (kept from 30 Nov, 14.23) and India VIX.

**14.22 trained review (meta-labeling), 2026-11-28**
(`apps/api/scripts/meta-lab.mts`): 1,034 past signals of the live Momentum
rule, 18 conditions known at the signal, L2 logistic regression, costs of the
new vehicle (1-step ITM, 5+ days). Trained on the first 60%: the top 20–50%
by score reach PF 0.99–1.06 there and 0.87–0.91 on the last 40% (all signals:
0.87). Trained on the last 40%: PF 1.35–2.55 there (up to 68% winners), 0.58–
0.96 on the first 60% (all: 0.92). The review learns its own period and does
not carry: price-derived conditions do not separate the rule's winners from
its losers. What is left untested is information the store does not hold
yet — option-chain OI and IV (kept from 30 Nov, 14.23), India VIX (the FYERS
fetch on 2026-11-28 answered 401, the token expired after Friday's session;
retry on a trading morning), market breadth from the heavyweight stocks'
history, and news.

| 14.24 | Payoff fix on the buying side — option strategies buy 1-step ITM on an expiry 5+ days away; the open-drive strategy as a paper experiment | COMPLETE | see git log | Operator decisions 2026-11-28. Code complete; the paper config is applied by `apps/api/scripts/apply-payoff-fix.mts --apply` after deploy. `minDaysToExpiry` on `DerivativeTarget` (`packages/core/src/derivative.ts`), `nearestOption` (`packages/broker/src/fyers-instruments.ts`, test: skips an expiry closer than N days), the runtime's contract choice AND subscription (`apps/api/src/engines/runtime.ts`), the five option strategies' params. `packages/strategies/src/open-drive.ts` + `.test.ts` 6/6. `apps/api/scripts/apply-payoff-fix.mts` (dry run unless `--apply`): strikeOffset -1, minDaysToExpiry 5, premium stop/target ×0.7 to keep the index distance; creates "NIFTY / BANKNIFTY Open-Drive (experiment)". Judge open-drive after 20+ paper trades |
| 14.23 | Keep the option chain (NIFTY, BANKNIFTY; 21 strikes; price, OI, change in OI, IV, volume, bid/ask) every 5 minutes of the session | COMPLETE | see git log | Operator decision 2026-11-28. `apps/api/src/engines/option-chain-archiver.ts` (one per underlying per clock-aligned slot, never awaited by trading) + `.test.ts` 3/3; `packages/db/src/option-chain-snapshots-repository.ts` (`option_chain_snapshots`, unique on underlying + instant); wired in `apps/api/src/engines/runtime.ts`. ~150 documents a day |
| 14.25 | The indices' heavyweight stocks: NIFTY's eleven largest, BANK NIFTY's five banks; all streamed for data; how many move with a signal | COMPLETE | see git log | Operator decision 2026-11-28; the stocks' 5m history downloads on a trading morning. ("BankNifty depends on the big banks"). `packages/core/src/heavyweights.ts` (`INDEX_HEAVYWEIGHTS`, `heavyweightBreadth` — null below half the basket) + `lesson.test.ts`; subscribed in `apps/api/src/engines/runtime.ts` (`ALL_HEAVYWEIGHTS`, data only). Their 5m history for the learner: `scripts/backfill-candles.mts --interval=5m --real-volume` once the FYERS token is valid |
| 14.26 | Every entry signal's conditions kept: index move from the open and on the day, heavyweights with/against, the day's events, the US overnight, the morning news tone, expiry day | COMPLETE | see git log | `packages/core/src/lesson.ts` (`SignalFeaturesSchema`, `signalFeatures` — one function for live and history); `apps/api/src/learning/lesson-desk.ts` (in memory, never awaited by an order) + `.test.ts` 4/4; `signal_contexts` (`packages/db/src/lessons-repository.ts`), PAPER |
| 14.27 | The judge: a fixed menu of 18 lessons per index, each tested on the first 60% of sessions and again on the last 40% it never learned from; Holm across every lesson tried; every weekday after the close | COMPLETE | see git log | `apps/api/src/learning/judge.ts` (menu, permutation p-value, Holm, verdicts PASSED / FAILED / WAITING_FOR_DATA) + `judge.test.ts` 8/8; `history-signals.ts` (the Momentum replica of the 14.22 labs); `run-learner.ts`; `research-routes.ts` (`GET /lessons`, `LearnerScheduler` 16:45 IST); `scripts/learn.mts`. First dry run 2026-11-28: 1,034 signals, 280 sessions; 9 lessons testable on price alone, all FAILED; the rest WAITING_FOR_DATA |
| 14.28 | Lessons in paper: the Lessons page; a PASSED lesson applied by the operator behind step-up; the Risk Engine's `lesson` check blocks the entries it blocks; each applied lesson's record since | COMPLETE | see git log | `packages/engines/src/risk/risk-engine.ts` check 3b (entries only; logged only when a lesson is in scope) + 3 tests; `apps/api/src/learning/routes.ts` (`GET /lessons`, `POST /lessons/:id/apply` and `/stop`, step-up, PASSED only) + `routes.integration.test.ts` strict 3/3; `apps/dashboard/src/app/lessons/page.tsx` |
| 14.29 | Option Greeks on the Signals page: each option card's delta, gamma, theta, vega and IV at the buy and live, IV read back from the premium; what moved the premium since the buy (index, time, IV) | COMPLETE | see git log | Operator decision 2026-11-30 ("live check a premium greek in signal tab"). Display only: nothing in the order path reads a card. `packages/core/src/greeks.ts` (Black-Scholes on the index spot, IV by bisection, `premiumMove` — three parts that add up) + `greeks.test.ts` 11/11 (textbook values, parity, IV round trip); `TradeCard.greeksAtBuy` (`packages/core/src/trade-card.ts`), set by the runtime when the card is made (`apps/api/src/engines/runtime.ts`); `apps/api/src/signals/card-greeks.ts` + `.test.ts` 4/4; `GET /trade-cards` serves `greeks` live from the feed's prices (`readPrice`, `apps/api/src/control-plane/routes.ts`; a card from before reads the index from its 1m bar) — `routes.test.ts` strict 40/40; `apps/dashboard/src/app/signals/page.tsx` `GreeksBlock` (at buy / now, the premium's move, theta in rupees a lot and the index move a day that covers it). FYERS's chain carries no IV (checked on the 30 Nov snapshots). Today's real cards: NIFTY 25850 CE a day from expiry IV ~21%, delta 0.51, theta −53 a day on a 131 premium |
| 14.30 | The card's estimates use the contract's own delta, not the assumed 0.5: an index strategy's premium stop and target, and the Time Machine's index levels for an option strategy | COMPLETE | see git log | Operator decision 2026-11-30. Display only, as 14.29. `cardWithGreeks` and `estimateDelta` in `apps/api/src/signals/card-greeks.ts` (the delta at the buy, two decimals; under 0.05 the assumed 0.5 stands) + 3 tests in `card-greeks.test.ts`; the runtime builds the card with it and asks the odds at it (`apps/api/src/engines/runtime.ts`); `summarizeOdds` names the delta used (`apps/api/src/signals/card-odds.ts`) + 1 test in `card-odds.test.ts`. Strict run: api 1,110 passed; the one failure is `skills-acceptance` fo-scan, which cannot fetch `public.fyers.in` from this machine ("unable to verify the first certificate") — untouched by this change |
| 14.31 | The Positions page hides the Phase 14 test subjects by default, one click to show; an index holding is named in words and marked as index points | COMPLETE | see git log | Operator report 2026-11-30 ("63812 is not a price" — it is the BANK NIFTY index: the subjects hold the index by design, PHASE_14 D1). `apps/dashboard/src/app/positions/page.tsx`; `isTestSubject` and `indexName` in `apps/dashboard/src/lib/trade-card.ts` (shared with the Signals page) + 2 tests in `trade-card.test.ts`. Display only |
| 14.32 | An option position past its expiry is settled at its value at expiry — intrinsic from the index's close that day, ₹0 when it expired out of the money — recorded in the paper book and the orders alike and closed through the Position and Trade Engines, exit reason `EXPIRY`; at boot and after each expiry | COMPLETE | see git log | Operator decision 2026-11-30. `apps/api/src/engines/expiry-settlement.ts` (symbol terms, value on the index close, the plan) + `.test.ts` 6/6; wired in `apps/api/src/engines/runtime.ts` (at boot before reconciliation; once a minute after); `EXPIRY` exit reason and a price that may be 0 for it (`SettlementPriceSchema`, `packages/core/src/trade.ts`; orders, fills, trades); `PositionEngine` keeps an earlier day's settlement out of today's counters the daily-loss gate reads + 3 tests; `TradeCardsRepository.expiryOfContract` (the master drops expired contracts); one-off `apps/api/scripts/settle-expired.mts` (dry run showed BANKNIFTY26NOV62700CE → 0, −₹37,341.66; NOT applied: the deployed code refuses a 0 price — the new code settles it at its first start) |
| 14.33 | The ₹20,000 week (operator 2026-11-30, "real mode has only 20k"): paper capital ₹20,000 shared by all strategies, daily loss ₹2,000, NIFTY option strategies only (a BANK NIFTY lot ~₹39,000 and the index-holding strategies do not fit), the 14.24 payoff fix applied | COMPLETE | see git log | Operator answers 2026-11-30: NIFTY options only; daily loss ₹2,000; as many positions as fit ₹20,000; the payoff fix yes. `apps/api/scripts/apply-20k-week.mts` (dry run unless --apply; prints the values to restore), applied to `neelkanth_paper` 2026-11-30 after `apply-payoff-fix.mts --apply`: capital ₹20,000 shared (every `allocatedCapital` removed), ₹2,000 daily loss, ₹20,000 a trade; on: the five NIFTY option strategies and NIFTY Open-Drive; off: the five BANK NIFTY ones, BANKNIFTY Open-Drive, the two test subjects and the two ORB strategies. Effective at the API's next start |
| 14.34 | The trade card shows every level in rupees — T1, T2, T3, the stop (and SL1, SL2) — for the position held, or one lot before a fill | COMPLETE | see git log | Operator request 2026-12-01 ("show rupee levels on the card"), after testing rupee-amount stops and targets on 14 months (505 NIFTY Momentum trades): every size loses more after costs than today's percentages (−₹130 to −₹166 a trade vs −₹124); the entries' edge before costs (+₹23 to +₹180 a trade) is smaller than the costs. `rupeeLevels` in `apps/dashboard/src/lib/trade-card.ts` (the held quantity, else one lot; an index strategy's option estimates) + 5 tests in `trade-card.test.ts`; the "In rupees" row in `apps/dashboard/src/app/signals/page.tsx`. Display only: the strategies' stops and targets are unchanged |
| 14.35 | Levels, lines, areas and chart patterns professionals use (previous day, opening range, pivots, CPR, Camarilla, round numbers, swing structure and trendlines, the noise area; candle and swing patterns) — defined once in `@neelkanth/core`, then tested on the 14 months of 5m index bars against placebo levels (does price react there more than anywhere?) and as option-buying trades after costs, learn/test, Holm | COMPLETE | see git log | Operator request 2026-12-01. Definitions: `packages/core/src/chart-levels.ts` + `chart-levels.test.ts` 9/9 (no level before it is known: the opening range after its last bar, a swing once confirmed). Lab: `apps/api/scripts/chart-lab.mts` (280 sessions per index, 29 Sep 2025 – 18 Nov 2026; test from 9 Jun 2026; 100 placebo runs; costs of 1-step ITM 5+ days). Findings: (1) no level family makes price turn more than made-up levels nearby once Holm-corrected (every test-period Holm p = 1.000); the formula levels (pivots, CPR, Camarilla, round numbers, previous day and week) sit at chance, 56–62% against 57–60%; the levels the market made that day (swing highs and lows, trendlines, opening range, initial balance, noise area) run a few points above placebo in both periods and both indices (swing levels 60% vs 53% NIFTY, 60% vs 57% BANK NIFTY), none significant alone. (2) None of 79 option-buying rules (bounce and break at each level, candle patterns alone and at a level, double tops and bottoms, EMA crosses, the opening-range box, the noise-area breakout) clears PF 1 in both periods with significance; the closest, NIFTY's noise-area breakout (Zarattini, Aziz & Barbon 2024), PF 1.06 / 1.02, Holm p 1.000. Double tops win 67–69% on NIFTY and still lose (PF 0.95 / 0.91). (3) "A narrow CPR is a trend day" is reversed here: the narrowest-CPR third of days had the SMALLER ranges in both periods, both indices (NIFTY 0.83% vs 1.08% out of sample). `packages/core/src/chart-verdicts.ts` is generated from the run (--write) for the live chart's labels |
| 14.36 | Live charts on the dashboard — NIFTY, BANK NIFTY and the option bought — 5m candles streaming over the socket, with the 14.35 levels, lines, areas and patterns drawn, each labelled with its backtest verdict | COMPLETE | see git log | Operator request 2026-12-01. TradingView `lightweight-charts` 5.2.1 (the original tech plan's choice; 5.3.0 was three weeks old), its attribution logo kept. `GET /chart` (`apps/api/src/control-plane/routes.ts`, cached per closed bar; `routes.test.ts` strict, `route-coverage.test.ts`) built by `apps/api/src/charts/chart-analysis.ts` + `.test.ts` 6/6 from the 14.35 definitions: previous day and week, pivots, the CPR band, Camarilla, today's open, the opening-range box, the initial balance, round numbers, swing levels, trendlines (ended at the close that broke them), EMA 9/20/21, the noise area (matched to earlier days by clock time — the stored live days miss bars), candle patterns, double tops and bottoms (marked once), EMA 9/21 crosses; on an option only its candles and the trade's buy, stop and T1–T3. Dashboard: `apps/dashboard/src/app/charts/page.tsx` (the Charts tab: NIFTY, BANK NIFTY, the option held or carded; group toggles; the backtest's finding for every group switched on), `apps/dashboard/src/components/live-chart.tsx` (candles, price lines, shaded areas as a series primitive, markers; the forming bar from the socket's ticks, a refetch on each closed 5m bar), `apps/dashboard/src/lib/chart.ts` + `chart.test.ts` 6/6. Checked on 1 Dec's real NIFTY, BANK NIFTY and 26000 PE bars. Display only |
| 14.37 | One lot a trade; only the NIFTY option strategies on (operator 2026-12-02, after one 2-lot stop cost ₹4,415 — more than twice the ₹2,000 daily limit, which blocks new entries and cannot cap an open one) | COMPLETE | see git log | `apps/api/scripts/apply-one-lot.mts` (dry run unless --apply; prints the values to restore), applied to `neelkanth_paper` 2026-12-02: `fnoMaxLotsPerTrade` 5 → 1, capital ₹30,000 as the operator set it; off again: the five BANK NIFTY strategies, BANKNIFTY Open-Drive, the two test subjects, the two ORB strategies (switched back on from the dashboard on 1 Dec). Effective at the API's next start |
| 14.38 | The paper broker reads its pending LIMIT orders from the book once per process, not on every tick — the per-tick read, serialized, queued faster than the database answered: the API's memory climbed ~2 MB a minute from the open to ~350 MB and the process died, every ~75 minutes of every session since at least 16 Nov | COMPLETE | see git log | Found 2026-12-02 from Render's memory graph (flat ~190 MB before 09:00, then +~2 MB a minute to ~350 MB and a restart, every ~75 minutes) and `paper_reconciliations` BOOT rows (4–6 a session since at least 16 Nov; one on a weekend). `PaperBroker.onMarketTick` (`packages/broker/src/paper-broker.ts`) read the book from the database on every tick, serialized, so the queue grew faster than the reads answered; now the book is read once per process (`hydratePending`) and a tick with nothing pending returns at once. `paper-broker.test.ts`: 500 ticks together cause one read; a LIMIT placed after the read still fills; the restart test still resumes a kept PENDING order. Broker 181/181, API 1,137 strict. Both of that day's stop exits had run within two minutes of a restart |
| 14.39 | Parameters and candle patterns on the 14 months (operator request 2026-12-02: "EMA 9/20 or 5/15 or 6/15 … which of hammer, shooting star … is more accurate") — each setting chosen on the first 60% and reported on the last 40% | COMPLETE | see git log | `apps/api/scripts/param-lab.mts` (280 sessions per index; costs of 1-step ITM 5+ days). (1) Momentum, breakout bars 5–20 × EMA 5–50, 48 settings: the best on learn falls on test (NIFTY N=15 EMA 50, PF 1.13 → 0.90; BANK NIFTY N=5 EMA 34, 0.99 → 0.79); 1 and 3 of 48 above PF 1 on test, median 0.87 / 0.88; longer breakouts with slower EMAs are less bad than the live N=10 EMA 21 (NIFTY N=15 EMA 34: 1.12 / 0.96 vs 0.94 / 0.84), none profitable on both. (2) EMA crosses, 10 pairs, alone and with the day: the fast pairs asked for (5/15, 6/15, 5/13) are the worst, PF 0.61–0.75 on test; the slower ones that lead on learn fail on test (BANK NIFTY 12/26: 1.31 → 0.55). (3) 37 candle patterns and contexts: nothing beats any-bar base rates once Holm-corrected; the textbook ones are coin flips (engulfing 49–53%, shooting star after a rise 49%); NIFTY's hammer after a fall went the WRONG way (31% right on test; red 24%); the one consistent in both periods, BANK NIFTY's inverted hammer after a fall (66% / 67% against 51% / 49%; 70% at a level, 30 cases), has Holm p 0.41 — a candidate to watch, not evidence |
| 14.40 | The chart says the trend in words and names each candle by it; candle patterns start switched off and are drawn as plain dots, never green or red arrows; a candle counts only when its bar is at least half the ATR(14) (operator 2026-12-02: "the chart is bearish, why a green hammer?") | COMPLETE | see git log | Display only. `ChartAnalysis.trend` in `packages/core/src/chart-levels.ts` (the close against the EMA 20 and its slope over three bars); `apps/api/src/charts/chart-analysis.ts` + `.test.ts` 9/9 (a falling day reads DOWN, a hammer in it is named "Hammer in a downtrend", a tenth-size one is not drawn, an option has no trend); `apps/dashboard/src/app/charts/page.tsx` (the trend line under the title), `apps/dashboard/src/components/live-chart.tsx` (muted dots), `apps/dashboard/src/lib/chart.ts` + `chart.test.ts` 7/7 (the Patterns group off, its legend leads with what 14.39 found). Tested with the trend too — `apps/api/scripts/param-lab.mts` part 4, rejection candles with and against the EMA 20 trend, as option trades after costs: NIFTY PF 0.66–0.87 learn, 0.72–0.83 test; BANK NIFTY 0.68–0.94 learn, 0.51–1.10 test (the one above 1, a bearish candle in an uptrend, was 0.68 on learn) — trading a candle with the trend does not rescue it |
| 14.41 | Chart patterns as skill 1 (`research/Chart_Patterns_Guide.pdf`) defines them — double top and bottom, head and shoulders and its inverse, ascending, descending and symmetrical triangles, rising and falling wedges, bull and bear flags; the failed breakout ("trap") as its own variant — defined once in `@neelkanth/core` (ATR ZigZag pivots, a signal only on a close beyond the line, entry, stop and target from the geometry, then target hit, stopped, failed or expired), tested on the 14 months against random-walk counts, ±30% settings and as option trades after costs, learn/test, Holm; drawn on the live chart with each verdict (operator 2026-12-03, approach A over the Python kit in `research/backtest_kit/`) | COMPLETE | see git log | Display and research only. Definitions: `packages/core/src/chart-patterns.ts` + `chart-patterns.test.ts` 25/25 (each pattern on a drawn shape, a wick through the line gives nothing, the output at bar t unchanged when later bars are cut, target hit / stopped / failed / expired, the trap). Ported from `research/backtest_kit/src/patterns.py` and checked against it: on the kit's own NIFTY, BANK NIFTY, BTC and ETH hourly files every count matches, 44 of 44, once a flag read off one bar by two pause lengths is counted twice as the kit did (here it is one flag). Lab: `apps/api/scripts/pattern-lab.mts` (280 sessions, 21,000 5m bars per index; test from 9 Jun 2026; 20 random walks from the same bars; costs of 1-step ITM 5+ days; p 1 under 10 trades). (1) Random walks draw every pattern about as often as the market: real/random 0.62–1.17, flags 0.48–0.68 — fewer on real bars. (2) As option trades, all eleven: NIFTY PF 0.74 learn / 1.05 test (411 trades), BANK NIFTY 0.96 / 1.19 (396) — random walks 0.78–0.84; with the daily trend (V1), reward:risk ≥ 2 (V2), both (V3), a 0.8-pole flag target (V4) and the trap (V5: 0.69 / 0.59 and 0.90 / 0.61 — reversing a failed break loses) every test-period row has Holm p 1.000; no pattern profits in both periods with significance. (3) ±30% on k, the buffer and the double-top tolerance: learn PF 0.64–0.99 / 0.72–1.16, test 0.86–1.08 / 0.94–1.24 — no profitable island. `packages/core/src/chart-pattern-verdicts.ts` generated by `--write`. Chart: `apps/api/src/charts/chart-analysis.ts` + `.test.ts` 12/12 (each pattern whose close broke its line today: its lines from today's first bar, stop, target, where it stands, a failed break marked; replaces the 14.35 swing double top on the chart), `apps/dashboard/src/lib/chart.ts` + `chart.test.ts` 9/9 (the Chart patterns toggle, on; its legend leads with the finding and each pattern's verdict). The kit and the guide kept under `research/` without their downloaded data and trade logs |
| 14.42 | Skill 4's loss guards (operator 2026-12-03, option A, "3 losses and 2× weekly cap"): after 3 losing trades in a row in one session, no new entries for the rest of it; once the week (from Monday IST) has lost twice the daily loss limit, none until Monday; every entry sized so its stop can lose no more than the day's and the week's limits have left; exits never blocked by any of it; on the P&L page, the guards' state and each strategy's expectancy E = W×R − (1 − W), break-even win rate 1 ÷ (1 + R), risk per trade as a share of capital, losing runs and worst drawdown | COMPLETE | see git log | Pure arithmetic once, in `packages/core/src/loss-guards.ts` + `.test.ts` 15/15 (Monday-IST week; the streak counts today's closes only and a breakeven ends it; defaults 3 and 2 × `maxDailyLoss`; expectancy, break-even, runs, drawdown from zero), read alike by paper and its replay. Limits: `maxLossStreak`, `maxWeeklyLoss` optional in `RiskLimitsSchema` (`packages/core/src/risk.ts`), checks `weeklyLoss` and `lossStreak` after `dailyLoss`; `packages/engines/src/risk/resolve-limits.ts` + `.test.ts` carries them through a strategy override. Gate: `packages/engines/src/risk/risk-engine.ts` + `risk-engine.test.ts` (9 new: pause at 3, pass at 2 with both checks logged in order, weekly cap at 2 × daily, the operator's own values, an exit after 6 losses and a ₹50,000 week still approved, an unreadable record fails closed, sized to the day's ₹300 room and the week's ₹200, one share over the room refused; "approves just under the limit" now uses a stop that fits the ₹1 left), optional port `readRecentLosses` in `packages/engines/src/risk/ports.ts`. Sizing model 2: `packages/engines/src/risk/sizing.ts` holds the risk budget to the loss room (`fno-sizing.test.ts` 3 new; `sizing-version.test.ts` re-pinned, a fourth and fifth case worked by hand). Wired: `apps/api/src/engines/runtime.ts` (trades closed since Monday through `TradesRepository.findClosedSince`, `packages/db/src/trades-repository.ts`), `apps/api/src/golden/pipeline.ts` (the replay's own trades on its clock). Replay record unchanged byte for byte: `apps/api/src/replay/trail.test.ts` re-pinned for the manifest's sizing label only (with "1" the old hash returns), `run.test.ts` names model 2. Step-up: `apps/api/src/control-plane/routes.ts` `loosensLimits` treats a higher streak, a higher weekly cap or clearing a tighter one as loosening (`loosens-limits.test.ts` 4 new). Panel: `GET /risk/guards` from `apps/api/src/control-plane/risk-guards.ts` + `.test.ts` 4/4 (90 days of closed trades); `apps/dashboard/src/lib/risk-guards.ts` + `.test.ts` 5/5 (under 30 trades no verdict), `apps/dashboard/src/components/risk-guards-panel.tsx` on `apps/dashboard/src/app/pnl/page.tsx`. Not run here, no MongoDB on this machine: the new `findClosedSince` case in `packages/db/src/trades-repository.integration.test.ts` and the `/risk/guards` case in `apps/api/src/control-plane/routes.test.ts`. Read from `neelkanth_paper` 2026-12-03 (read only): capital ₹40,000, daily loss ₹6,000, `fnoRiskPerTrade` 1, 1 lot a trade — not the ₹20,000 / ₹2,000 14.33 records, which is left as written and reported; the week stands up ₹11,472 (Monday's +₹24,707), today 1 loss (−₹1,992), so the next entry is held to ₹4,008 at its stop |
| 14.43 | Skill 5 straddle regime, shown and recorded, not used to block trades (operator 2026-12-03, "A and C"): the at-the-money straddle at the strike nearest the index at 09:20, held all day; its VWAP, weighted by the two legs’ volume in each 5 minutes; both legs; the chain’s change-in-OI put/call ratio; the ATM IV read from the premium; SIDEWAYS / TRENDING / UNKNOWN by the skill’s rule (UNKNOWN before 09:45) — defined once in `@neelkanth/core`, computed from the 14.23 archive, shown on the Charts page, kept with every entry signal; a lab that runs the skill’s §4 tests and says "too few sessions" below 40. Nothing in the order path reads it | COMPLETE | see git log | Operator decision 2026-12-03. `packages/core/src/straddle-regime.ts` (`straddleDay`, `straddleDays`, `straddleAt`, `straddleReading`, version "1": the strike and expiry locked at the first snapshot from 09:20 and never rolled; the VWAP weighted by the legs’ volume since the previous snapshot; SIDEWAYS = below its VWAP with call and put both lower than 15 minutes earlier, TRENDING = above it and higher than 15 minutes earlier, the direction from the index against its average since the open; every reading from snapshots at or before it) + `straddle-regime.test.ts` 14/14 (truncation, hand-worked VWAP, IV round trip). Live: `apps/api/src/engines/straddle-desk.ts` + test 5/5, fed by the archiver’s `keep` and rebuilt from the archive after a restart (`apps/api/src/engines/runtime.ts`); the reading kept on each entry’s `signal_contexts` row (`SignalContextSchema.straddle`, `apps/api/src/learning/lesson-desk.ts` + 2 tests) and judged by nothing. `GET /straddle` (`apps/api/src/control-plane/routes.ts`; today’s, else the latest session kept; `routes.test.ts` strict, not run here; `apps/api/src/serverless/route-coverage.test.ts`, which now lists 14.42’s `/risk/guards` too); `OptionChainSnapshotsRepository.latestAsOf` (`packages/db/src/option-chain-snapshots-repository.integration.test.ts`, not run here). Charts page: `apps/dashboard/src/components/straddle-panel.tsx`, `apps/dashboard/src/lib/straddle.ts` + test 4/4. Lab: `apps/api/src/learning/straddle-lab.ts` + test 8/8 (the next hour inside premium × √(60 ÷ trading minutes left); precision, base, lift, recall; ranges resample whole sessions and are withheld under 10; HOLDS only on a learn lift and a test range above zero, from 40 sessions), `apps/api/scripts/regime-lab.mts` (reads only). First run 2026-12-03 on `neelkanth_paper`: 4 sessions per index, 471 readings, every verdict TOO_FEW_SESSIONS (4 of 40); the rule called 2–7 readings a day SIDEWAYS, 0–30 TRENDING, 42–68 UNKNOWN; paper’s 13 trades on the two indices: 4 entered TRENDING (₹−3,446), 7 UNKNOWN (₹+14,796), none SIDEWAYS. Found before building: 14.23 says IV is kept, but none of the 615 snapshots has it (FYERS’s chain sends none) — read from the premium here, 14.23 left as written. core 233, engines 419, api 960 passed (212 skipped: no MongoDB or Redis here), dashboard 78, typecheck 24/24. Strict integration not yet run |
| 14.44 | Skill 5 history now: rebuild the straddle for past sessions from FYERS 5-minute history of an expiry still listed, in the archive’s snapshot shape, kept in `neelkanth_research`; then 14.43’s lab on them | COMPLETE | see git log | Operator decision 2026-12-03 ("A and C"). Probed 2026-12-03 (read-only): FYERS serves a listed option’s history from its listing — the December monthly (both indices) from 3 Aug 2026 — and `oi_flag=1` adds OI as a seventh column; expired contracts cannot be fetched. So every rebuilt session reads the December monthly (one to five months out), not the archive’s nearest expiry; the same contract as the archive for BANK NIFTY only from 25 Nov (said "exact" on 2026-12-03 before the probe: wrong). `apps/api/src/learning/straddle-rebuild.ts` + test 4/4; `apps/api/scripts/rebuild-straddle-history.mts` (`--underlying`, keeps each index as soon as it is built; paced for the Standard plan’s 50 calls a minute). Kept 2026-12-03/04 in `neelkanth_research.option_chain_snapshots`: NIFTY 85 sessions, 6,314 snapshots, 260 FYERS calls; BANK NIFTY 85 sessions, 6,206 snapshots, 326 calls (3 Aug – 3 Dec). Checked against the archive on the four sessions both hold, BANK NIFTY’s identical contract: the same strike every day, straddle within 0.2%, VWAP within 0.1%, legs within 0.5%, the same regime on 272 of 304 readings (89.5%). Found: a far expiry lists only every 500th/1000th strike until it nears, so its "nearest" strike sat up to 1,050 points from the index — not an at-the-money straddle. The lab now judges only sessions locked within half a strike step of the index (NIFTY 50, BANK NIFTY 100) and names the rest (`atTheMoney`, `offTheMoney` in `apps/api/src/learning/straddle-lab.ts`), and sets each direction call beside the better of always-up and always-down on the same readings (`HitRate.naive`); `straddle-lab.test.ts` 10/10, both mutation-checked. At the money: NIFTY 35 of 85 (from 30 Sep), BANK NIFTY 24 of 85 (mostly from Nov). Lab run 2026-12-04 (`scripts/regime-lab.mts --db=neelkanth_research --bars-db=neelkanth_research,neelkanth_paper`): every verdict TOO_FEW_SESSIONS (35 and 24 of 40). Read, not a verdict: SIDEWAYS lift −2.7pp NIFTY (95% −12.4 to +7.7), +0.5pp BANK NIFTY (−12.2 to +14.3); TRENDING −3.3pp NIFTY (−8.0 to +1.7), −1.2pp BANK NIFTY (−7.3 to +5.8); trending’s direction 57.1% vs 56.4% always-one-side NIFTY, 45.0% vs 52.8% BANK NIFTY; change in OI’s side 57.1% vs 53.4% NIFTY, 54.7% vs 54.3% BANK NIFTY. No rebuilt session is an expiry day (one expiry, still ahead), so §5’s expiry-day check cannot be made from it. 14.43’s filter stays shown and recorded only |
| 14.45 | Skill 3 A: the video's golden cross — EMA 10/30 on NIFTY 3-minute candles, a call or put 200 points in the money, 20-point stop, 40-point target, out at 15:15, six a day, signal on the close and the order at the next open — tested by skill 3 §3: costs, learn 60% / test 40%, months, ±30% on each setting, trade order reshuffled, the full metrics table, its gate | COMPLETE | see git log | Operator decision 2026-12-04 ("A, B and C … otherwise A + B"). A year of 1-minute index bars backfilled into `neelkanth_research` (2025-12-05 – 2026-12-03, 91,500 a symbol, 244 sessions; FYERS's last year only; the 16 days without data are holidays missing from the settings list). `apps/api/src/learning/golden-cross-lab.ts` (3-minute bars from 1-minute ones; the shared `@neelkanth/indicators` EMA; the option priced by Black-Scholes at a fixed IV on the nearest expiry — no expired option history can be fetched; `OPTION_CHARGES`; metrics, reshuffled drawdowns, the ±30% sweep, the gate) + `golden-cross-lab.test.ts` 13/13, four rules mutation-checked (daily cap, 15:15, the strike 200 in, stop before target); `apps/api/scripts/golden-cross-lab.mts` (reads only). Run 2026-12-07, NIFTY, one lot (65), IV 13%, 0.5 pt slippage a fill: 718 trades, 36.1% won, realised RR 1.54, PF 0.87, net ₹−84,703, max drawdown ₹1,22,595 (reshuffled 95th ₹1,26,952) against ₹20,000; test PF 0.96, 4 of 6 test months lost; the gate (≥30 trades, PF ≥ 1.3, most months profitable, drawdown ≤ 10% of capital) fails three of four, and Phase 13’s PF ≥ 1.1 too. The same on the index-points reading (PF 0.88, test 1.01) and with a 60-point target (0.96, test 1.04). Every ±30% neighbour loses (PF 0.80–0.95): no island, no edge near the spec. Expiry days worst (PF 0.79). BANK NIFTY, for comparison: PF 0.71, test 0.61. The video reported ~47% won at ~1.5R; here 36% at 1.54R. Found: paper charges an option fill at `DEFAULT_CHARGES`, intraday-equity rates (STT 0.025% against options’ 0.1%, exchange 0.003% against 0.035%), ~₹60 a NIFTY round trip short — on these trades enough to lift the test PF from 0.96 to 1.03; not changed here. STT on options to be confirmed against the current Finance Act |
| 14.46 | Skill 3 B: the checks skill 3 §3 asks for that Phase 13’s backtest lacks — realised reward to risk, costs’ share of gross, longest losing streak, longest time under water, the trade order reshuffled into a range of drawdowns, and each setting moved 30% either way — computed for every candidate by the validation pipeline, from one implementation the 14.45 lab shares | COMPLETE | see git log | Operator decision 2026-12-04. `apps/api/src/backtest/robustness.ts` (`runStats`, `shuffledDrawdowns` — 1,000 reshuffles, seeded — `sensitivityGrid`: the exact ±30% move where the strategy’s own schema accepts it, else its nearest whole number, else left out; `sensitivityReading` BROAD / ISLAND / NO_EDGE; `sensitivity`) + `robustness.test.ts` 5/5, two rules mutation-checked. `BacktestMetrics` v2 (`apps/api/src/backtest/metrics.ts`): `realisedRR`, `costShare`, `longestLosingStreak`, `longestUnderwaterTrades`, `shuffledDrawdown` on every backtest and walk-forward; `metrics.test.ts` hand-worked; v1 results kept as they were and still read. `sensitivityFromStore` (`apps/api/src/backtest/store.ts`: bars read once, each variant backtested); `scripts/validation.mts` `sensitivity` command and a second line of the new figures under every backtest and walk-forward. The 14.45 lab now reads the same streak and reshuffle code: its run 2026-12-07 reprints identical. First run 2026-12-07, `EMA_CROSSOVER` 10/30, NIFTY 5m, Jan–Jun 2026: 139 trades, PF 0.41, realised RR 1.09, losing streak 8, reshuffled drawdown 16,425 / 16,806 / 18,140; all 8 neighbours lose (PF 0.34–0.41): NO_EDGE. Gate thresholds unchanged: skill 3’s PF ≥ 1.3 is reported by the 14.45 lab beside Phase 13’s 1.1. The store wrapper has no Mongo-gated test of its own; covered here by that run. api 985 passed (212 skipped: no MongoDB or Redis), typecheck 24/24 |
| 14.47 | Skill 3 C: the golden cross as a NIFTY paper strategy (3-minute candles in the live engine) | BLOCKED | — | reason: not eligible — operator decision 2026-12-04, "if possible"; 14.45 failed its gate and Phase 13’s, and only a PASS makes a candidate eligible for paper (Phase 13 D6). Opens only on a passing result or the operator’s explicit decision to paper a failed candidate |
| 14.48 | The virtual book as the 17th strategy, a paper strategy separate from the other 16 in everything (operator 2026-12-08, "16 work separately and this one works separately"): CE and PE, its own ₹40,000, ₹1,000 risk, one lot, one open per side, its own 2-loss stop — not in the 16's shared ₹20,000 nor under their 3-loss guard; in the trading process on Render (no PC, no session), orders through the Risk Engine with its own limits to the paper broker, decided within seconds of a close, odds from the deployed research service (D16, 17.9); replayable for parity | IN PROGRESS | — | Opened by the operator's explicit decision 2026-12-08 to paper the failed candidate (Phase 13 D6): "A, keep recording on the PC but develop … both side … easy to off any CE side or PE side" — 17.13 failed five of six criteria (CE PF 0.65, PE 1.31). Each side switchable off on its own; the PC run keeps recording alongside. Needs its own design first; the research service deployed (17.9, the operator's steps) before it can trade. Requirements: `docs/superpowers/specs/2026-12-08-virtual-book-check-design.md` §6. Taken up by the operator 2026-12-15 ("deploy virtual book in live": a paper strategy on Render, the 17.17 confluence deciding the buys); design approved by the operator 2026-12-15: `docs/superpowers/specs/2026-12-15-virtual-book-paper-strategy-design.md` — D2 its own risk envelope (the operator's decision over the rule that a strategy's limits may only be stricter than the global ones; the 16's envelope unchanged), D3 the book's own rule buys first with the 17.17 confluence recorded beside it, D4 the research service on an instance that does not sleep first (the operator's step). Built in the design's order §5. **14.48.1 done 2026-12-15** — the rule moved, unchanged, to `packages/strategies/src/virtual-book-rule.ts` (`planLevelsAt`, `priorSession`, `chartReading`, `checkSignal`, `DEFAULT_PLAN_RULE`, `DEFAULT_SIGNAL_RULE`) and the confluence's pure layers to `virtual-book-confluence.ts`; `apps/api` decides by them (`odds/blind-walk.ts` `plansAt` refuses through `OddsRefusal` as before, `virtual-book/day.ts`, `settings.ts` spreads the shared rule defaults; `virtual-book/signal.ts` removed). Tests moved with the code: `packages/strategies` 8 files, 114 passed; `apps/api/src/virtual-book/` and `src/odds/` 22 files, 184 passed (205 before, 23 moved, 2 added — one pins the settings fingerprint the kept books were recorded under); both packages build and typecheck; `virtual-book.mts` and `blind-walk.mts` load the rebuilt modules. **14.48.2 done 2026-12-15** — `packages/core/src/setup-odds.ts` (`SetupOddsPlan`, `SetupOddsQuestion`, `SetupOdds`, `SetupOddsAnswer`); `MarketContext.setupOdds` and `ContextSnapshot.setupOdds` (the odds a decision stood on, kept on the signal for a replay); the contract's `requiresSetupOdds`, `oddsPlans(context, state)` and `contextBars`; the runner (`strategy-runner.ts`) asks each plan's odds at the candle's IST close through the new port `readSetupOdds`, in parallel, bounded at 30 s (`setupOddsTimeoutMs`, injected timer), and decides such strategies after every other one on the series, so the wait never delays the 16; any plan unanswered — no source, a refusal, the bound, an answer without odds — and the candle is not analysed, recorded as a HOLD `undecided: <reason>`; a candle closing while the last is still asked is recorded so; a strategy that asks for more bars than the window gets them and every other the same newest bars as before. `apps/api/src/virtual-book/live-odds.ts` `setupOddsReader(ask)` is the port over `POST /odds` with the PC run's resampling (`BOOK_ODDS_REQUEST`, now shared with `virtual-book.mts`). Tests: `packages/engines/src/strategy/` 4 files, 67 passed (13 new in `setup-odds.test.ts`); `live-odds.test.ts` 6; core, strategies, contracts 234 + 10 + 114 passed; golden 20 passed; build, typecheck and eslint clean. **14.48.3 done 2026-12-15** — `packages/strategies/src/virtual-book.ts`, the 17th registered type `VIRTUAL_BOOK` (5m, `derivative` OPTION, `requiresSetupOdds`, `contextBars` 160): one config per side (`side` CE or PE, default PE as the PC money book), every param defaulted so it parses from `{}`; `oddsPlans` is the side's plan at the candle (the PC run's `planLevelsAt`), none from `lastCandle` 14:30 or when today's grid or the previous session is incomplete; `analyze` buys where the PC run's `check.all` holds (`buyRule: BOOK`, D3) and records 17.17's confluence beside it (`buyRule: CONFLUENCE` buys on it instead), as `verdict.detail` (levels T1–T3, the odds, the reading, the check, the confluence) and the index stop/target as `verdict.underlyingLevels`. Parity: `apps/api/src/virtual-book/paper-parity.test.ts` runs the strategy and `runBookDay` on the same day and odds — it buys exactly the candles the PC rule passes, on both sides, nothing from 14:30, and with CONFLUENCE exactly `confluenceDay`'s buys; five mutants (filters ignored, sides swapped, confluence without the prior session, window short, direction flipped) all killed. Tests: strategies 9 files, 130 passed (16 new); parity 4. **14.48.4 done 2026-12-15** — risk books, D2: `packages/core/src/risk-book.ts` (`RiskBook`, `VIRTUAL_BOOK_RISK` ₹40,000 / ₹1,000 a trade with option charges / one lot / one open per strategy / done after 2 losing trades), `StrategyConfig.riskBook` (outside `strategyVersionOf`), risk check `riskBook`; the Risk Engine checks a book's entries against the book alone — the day stop, one open, the loss at the stop with both legs' charges, the book's cash, the lot cap — after the session, market-bias and lesson checks, fail-closed when the book or its state cannot be read; exits pass as before. The runtime reads the global guards, the open count and the account's capital without the book's trades and positions (`apps/api/src/engines/risk-books.ts`), so the 16 are guarded exactly as before; `/risk/guards` the same; `POST /strategies` takes `riskBook` (a known book; not patchable). Tests: `risk-book.test.ts` 13, `risk-books.test.ts` 9, `findInRiskBooks` against a scratch database 1 (members disabled or deleted still the book's); engines risk + strategy 10 files, 185 passed; API eligibility and report counts 14 → 15 (VIRTUAL_BOOK, excluded as DERIVATIVE); build, typecheck, eslint clean. **14.48.5 done 2026-12-15** — premium levels: `packages/core/src/premium-levels.ts` `carryOntoPremium` (`P + Δ·d + ½Γ·d²` to the tick, refused unless stop < entry < each target nearest-first), now the PC run's `premiumPlan` too, so the two carry a plan alike; `underlyingLevels.marks` (T1, T3) and `Signal.premiumLevels`; the runner carries the verdict's index levels onto the contract where it prices it (Greeks at the candle's close, as the PC run) — the signal's stop and target are the premium stop and T2 — and records a HOLD `the plan's levels do not carry onto <contract> at <premium>` when they do not, as the PC run skips them (not reported as a fault). Exits — a conflict with the design, resolved here and reported: D5 assumed a 15:20 `TIME_EXIT` in `exitRules`, but `exitRules` had none, the account's square-off (15:12) would close the book's positions first, and the Exit Engine's checkpoints (14.17, 14.19) would sell it at a third of the way to T2, exit at SL1/SL2 or move its stop — none of which the PC run does. Added two per-strategy exit rules: `squareOffAt` (a strategy's own square-off minute; the book's 15:20 = the 15:15 candle's close) and `checkpoints: false`; absent, every strategy behaves exactly as before; setting a later square-off or declining checkpoints takes step-up (`loosensExits`, as opting out of the square-off). Tests: core `premium-levels.test.ts` 9; engines `underlying-levels.test.ts` 6, checkpoints declined 5, own square-off minute 4 — exit, strategy, risk 15 files, 251 passed; routes 7 new; five mutants (opt-out ignored, own minute ignored, carried levels unused, refusal as a fault, targets' order unchecked) all killed; build, typecheck, eslint clean. **14.48.6 done in code 2026-12-15** — `composition-root.ts` gives the runner `readSetupOdds` over a research odds client of the book's own (25 s inside the runner's 30 s bound) whenever `RESEARCH_API_URL` and `RESEARCH_API_TOKEN` are set; `scripts/virtual-book-configs.mts` stores "Virtual book PE" and "Virtual book CE" disabled (every param written out, `buyRule: BOOK`, risk book `VIRTUAL_BOOK`, `squareOffAt` 15:20, `checkpoints: false`; dry run unless `--apply`; paper database only; a stored side left alone) — the dashboard's form cannot set a risk book or exit rules. For 14.48.7: `apps/api/src/virtual-book/paper-compare.ts` and `scripts/virtual-book-parity.mts` compare a day's paper decisions with the PC run's candle by candle — `SAME`, or the step they part at (`PLAN_DIFFERS`, `ODDS_DIFFER`, `UNDECIDED`, `DECISION_DIFFERS`, one-sided) — and exit 1 on a `DECISION_DIFFERS` or no decisions; run end to end on scratch databases (one of each verdict, then dropped). Operating steps: the design's §8. Tests: `paper-compare.test.ts` 11, and the parity fixture found `SAME` on every candle by the comparison; API typecheck and eslint clean. Whole suites after 14.48.2–6: API 167 files, 1,434 passed, 3 failed — `routes.test.ts` "serves today's straddle regime…" (failing before 14.48: the fixture gives each snapshot its own expiry and `straddleDay` keeps only the locked one; not changed here) and two `research-cli-refusals` backfill tests timing out under the whole run's load (that file alone 25 of 25); db 14 files, 94 passed, none skipped, at three workers (at the default, files time out connecting while the others build their indexes). **Next: 14.48.7, the operator's** — the research service on a non-sleeping instance (D4), this build deployed with the two research variables on the API, the configs stored, one full session with the PC run alongside, then the parity check |

**14.25–14.28 — the learning system (operator decisions 2026-11-28).** Asked
for "our own learning system", option A: the system learns and SHOWS; the
operator applies.

- **What it learns from.** Each past signal of the live Momentum rule (four
  in five paper signals) with its conditions, and its result after the new
  vehicle's costs. Paper's own signals keep their conditions too
  (`signal_contexts`), and each applied lesson shows its record since.
- **How it judges.** A fixed menu of lessons — heavyweights with the trade,
  skip event days, the US overnight, the morning news, expiry day, the
  index's day, time windows — round thresholds chosen before any data was
  read. Nothing is fitted (the 14.22 meta-lab's trained review failed out of
  sample). A lesson passes only if it improves the trades in the first 60% of
  sessions AND the last 40%, and the test period's difference survives a
  permutation test at Holm's threshold for every lesson tried that run.
- **What it may do.** Nothing by itself. A PASSED lesson waits on the Lessons
  page until the operator applies it, behind step-up; it then blocks paper
  entries through the Risk Engine's `lesson` check, and can be stopped. A
  lesson that cannot judge (an input missing) blocks nothing: lessons are an
  improvement the operator chose, not a safety check, and R&D must not be
  required for trading (ADR §5.6).
- **Where it stands (2026-11-28, dry runs, 1,034 signals, 280 sessions).**
  On price alone the nine testable lessons all failed. With the calendar (20
  events) and 499 US closes loaded, fifteen were testable and all failed —
  but one improved BOTH periods on BOTH indices: "take a trade only when the
  US moved with it overnight" (NIFTY PF 0.91 → 1.10 learning, 0.85 → 1.09
  test; BANK NIFTY 0.84 → 1.06, 0.91 → 1.01), p = 0.076 against Holm's 0.004:
  not proven, worth more data. Event days are too rare in 14 months (8–12
  blocked trades, 15 needed): a longer history decides them — FYERS keeps 8+
  years of 5m bars (1.8 Q2), but the expiry rule before 2025-09 (Thursday) and
  the calendar's earlier dates must come first. The heavyweight lessons wait
  on the stocks' 5m history (a trading-morning download), the news lessons on
  weeks of morning reads.

**14.19 — operator rules 2026-11-26** (entry 40, stop 20, target 100 → T1 60,
T2 80; SL1 33.3, SL2 26.7):

1. Stop side: crossing SL1 or SL2 (thirds of the way to the stop, before T1)
   asks for the chance of a bounce — one part back toward the entry before
   the final stop. Below 40% → exit now (`STOP_LOSS`, "SL1 crossed, chance
   of a bounce n%"). Otherwise wait. Each level judged once.
2. Holding at T1 moves the stop a little ABOVE the entry; holding at T2, a
   little above T1 — 10% of a part (T1 → 42, T2 → 62), so a fall back exits
   in profit. The T1 and T2 chances are now asked with the stop one part
   back.
3. A call bought within 0.25% of today's floor-pivot S1 (a put near R1),
   judged on the first bar after the fill, is a rebound trade: its target
   becomes T1, persisted on the position.

**14.17 — three-part target (operator decisions 2026-11-25, final).** One
entry, never added to and never partly sold.

- Levels: the way from entry to the strategy's own target in equal thirds.
  Example: entry ₹218.01, target ₹348.72 → T1 ₹261.58, T2 ₹305.15, T3
  ₹348.72.
- At T1: the chance of T2 before falling back to the entry. Below 40% → sell
  everything now (`TAKE_PROFIT`, "checkpoint T1, chance of T2 n%"). Otherwise
  hold everything and move the stop to the entry price.
- At T2: the same for T3, the stop two parts back. T3 is the ordinary target.
- The chances come from the research service's `/checkpoint-odds`: from the
  last 180 days of stored 5m NIFTY and BANKNIFTY bars, by direction, hour of
  the session and move size; an option's third is taken to the index at delta
  0.5. The trading process fetches the table once a day and decides from
  memory: no exit waits on the research service (D16). No table, or no case
  with 30+ samples → hold (the gate only ever exits early).
- Off in replay and the golden record (no table port), so both are unchanged;
  paper parity (14.5) will name a checkpoint exit as a difference.
- Superseded the same day's first answers (1R/2R levels, 40/40/20 partial
  sales): the operator chose one exit for the whole position.

**14.13–14.15 were found by the 2026-11-23 and 2026-11-25 paper reviews**, on
the running paper path, and come before 14.7's sessions for the same reason as
14.8.

**14.8–14.12 were found by the 2026-10-30 architecture audit** and come before
14.7's sessions: 14.8 and 14.9 change what the paper pipeline does, so sessions
run before them would validate a pipeline that is about to change. 14.8 is a
defect on the running path — every bearish option entry was a SELL of the put
its direction chose. 14.11 and 14.12 touch only Live's order path; they are
here because Phase 15 cannot promote onto them.

**No candidate has passed Phase 13, so Phase 14 validates the paper pipeline
itself, on a test subject that is never promotable, on real-time market data**
— the operator's decisions at opening (design Q1, Q2). The acceptance runs in
calendar time: the operator keeps the process up through market hours and the
FYERS market-data token current.

### Done when

The paper runtime runs only on a paper database, cannot place a real order, and
keeps a broker book that survives a restart; reconciles it at boot and close,
failing closed on a mismatch; and, over five live sessions of a test subject —
one restarted mid-session — reports every signal, order, fill, Trade and P&L,
with the replay of the same bars agreeing decision for decision and every
difference named.

---

## 20. Phase 15 — Promotion

**STATUS: READY**

```text
Research → Candidate → Historical validation → Walk-forward → Paper
→ Promotion candidate → Human approval → Live
```

Live requires every safety gate.

### Live readiness

The 2026-10-30 audit found Live's broker path materially narrower than
[ARCHITECTURE_DECISION.md](architecture/ARCHITECTURE_DECISION.md) §13.2, §15,
§16 and §19 require. Promotion cannot land a strategy on it, so these come
first, one at a time, each proven in paper before Live. Decisions and open
questions:
[LIVE_READINESS_AND_EXTENSIONS.md](design/LIVE_READINESS_AND_EXTENSIONS.md)
§3–§4, whose §11 lists the external facts a task must verify before it is
built.

| ID    | Task                                                                                                                        | STATUS  | Commit | Evidence                                                                                                 |
| ----- | --------------------------------------------------------------------------------------------------------------------------- | ------- | ------ | -------------------------------------------------------------------------------------------------------- |
| 15.1  | Partial fills: a partly filled order is recorded and projected by its filled quantity                                       | READY   | —      | —                                                                                                        |
| 15.2  | Broker capability ports — positions, order book, trade book, funds — and Live reconciliation on them                        | READY   | —      | —                                                                                                        |
| 15.3  | Order-socket health watched; a silent feed recovered, not only logged                                                       | READY   | —      | —                                                                                                        |
| 15.4  | FYERS token lifecycle: real expiry, 401 classified and surfaced, the schedule in IST                                        | READY   | —      | —                                                                                                        |
| 15.5  | The rate limiter on the Live REST path                                                                                      | READY   | —      | —                                                                                                        |
| 15.6  | Instrument master refreshed daily; freeze quantity and order slicing; BSE F&O                                               | READY   | —      | —                                                                                                        |
| 15.7  | The §13.2 Live gates, and Live allowed only on a named Live database                                                        | READY   | —      | —                                                                                                        |
| 15.8  | Broker margin as an F&O sizing capacity, its basis recorded (§20.4)                                                         | READY   | —      | —                                                                                                        |
| 15.9  | Risk checks: decision-price staleness, trades and orders per day, concentration, unrealised loss                            | READY   | —      | —                                                                                                        |
| 15.10 | Step-up for every loosening: enabling a strategy, clearing its risk rules, market hours                                     | READY   | —      | —                                                                                                        |
| 15.11 | OAuth `state` checked; logger redaction completed; the dashboard shows the real mode                                        | READY   | —      | —                                                                                                        |
| 15.12 | The F&O ban list: fetched from the exchange's publication, a Risk Engine block on new entries, fail closed when unknown     | READY   | —      | —                                                                                                        |
| 15.13 | SEBI's retail algo framework: what binds is verified and cited, the order-rate threshold enforced below it                  | READY   | —      | —                                                                                                        |
| 15.14 | Price bands and circuit limits: a LIMIT order outside the band refused before it is sent                                    | READY   | —      | —                                                                                                        |
| 15.15 | Kill cancels working entry orders; flatten-all is a separate action behind step-up                                          | READY   | —      | —                                                                                                        |
| 15.16 | Confirm-each-order mode for a newly promoted strategy: an order's fingerprint confirmed before it is sent; exits never held | READY   | —      | —                                                                                                        |
| 15.17 | Per-strategy P&L snapshots populated (CURRENT_STATE §5.3)                                                                   | READY   | —      | —                                                                                                        |
| 15.18 | The daily P&L snapshot survives a process down at the close, backfilled from Trades (§5.4)                                  | READY   | —      | —                                                                                                        |
| 15.19 | Signal outcomes written back to the signal (§5.5)                                                                           | READY   | —      | —                                                                                                        |
| 15.20 | The session calendar settable behind step-up from the exchange's published calendar; the §5.6 holiday guard                 | READY   | —      | —                                                                                                        |
| 15.21 | `/health` and `/readiness` separated; Live readiness requires feed, order socket, token and clean reconciliation            | READY   | —      | —                                                                                                        |
| 15.22 | Probe what is suspected: the accepted `orderTag` format, the `options-chain-v3` spot row, the connect race                  | READY   | —      | —                                                                                                        |
| 15.23 | Documentation brought to the code: ADR §15's option-chain endpoint; CURRENT_STATE re-audited                                | READY   | —      | —                                                                                                        |
| 15.24 | Promotion: a candidate that passed Phases 13 and 14 goes Live with human approval, watched by Phase 16                      | BLOCKED | —      | reason: no candidate has passed the Phase 13 gate (§18), and Live requires 15.1–15.23 and Phase 16 first |

---

## 21. Strategy development rule

Adding strategies is NOT its own uncontrolled roadmap. For every new strategy:

```text
Strategy Definition → Required Data → Implementation → Unit Tests
→ Historical Replay → Cost Model → Statistical Validation
→ Walk-Forward → Paper
```

For option strategies additionally verify lot size, expiry, strike selection,
OI, volume quality, IV, bid/ask spread, slippage, charges and liquidity.

---

## 22. News track

News is parallel data infrastructure.

```text
Market Track                    News Track
    ├── Historical Data             ├── Ingestion
    ├── Trade                       ├── Classification
    ├── Replay                      └── Market linkage
    └── Research
         └──────────────┬──────────────┘
                        ↓
                     Research
```

News must not block the core market-data → trade → replay path. Its tasks are
Phase 20 (§34).

---

## 23. What Claude must do before every task

1. Read this PLAN.md.
2. Identify the current phase.
3. Identify the exact task.
4. Read only the relevant architecture/spec sections.
5. Inspect the actual working branch.
6. Find existing implementation.
7. Reuse existing contracts.
8. Identify dependencies.
9. Implement only the current task.
10. Run relevant tests.
11. Report what changed.
12. Report what remains blocked.

---

## 24. What Claude must NEVER do

Jump to a later phase. Build AI early. Invent missing data. Fabricate broker
behaviour. Create duplicate architecture. Create a second strategy framework.
Create duplicate repositories. Rename the project. Rename packages without
explicit approval. Rewrite working code unnecessarily. Add microservices just
for appearance. Bypass the Risk Engine. Connect AI directly to the broker. Mark
a task complete without acceptance evidence.

---

## 25. Current task

Claude must always end its planning analysis with:

```text
CURRENT PHASE:
CURRENT TASK:
WHY THIS TASK:
DEPENDENCIES:
FILES TO INSPECT:
FILES TO CHANGE:
ACCEPTANCE TEST:
TASK STATUS SET TO:
NEXT TASK:
```

Only one task should be actively implemented at a time. `TASK STATUS SET TO:`
exists so that closing a task and updating its row in §4/§5 are the same action
rather than two — which is how a board and its code drift apart.

---

## 26. Definition of done

A phase is complete only when:

1. Implementation exists.
2. Tests exist.
3. Relevant tests pass.
4. Existing behaviour is not unintentionally broken.
5. Acceptance criteria pass.
6. Documentation reflects the actual state.
7. No known blocker is hidden.
8. The git diff contains only related changes.

---

## 27. Current priority

Phases 0 to 13 are complete. The immediate priority is **Phase 14 — Paper
validation**; it has no candidate to paper-trade until one passes the Phase 13
gate. Its next tasks are 14.9–14.12, then Phase 16 (so the live sessions are
watched), then 14.7's five live sessions.

Do not begin Phase 15 until Phase 14's acceptance criteria pass. Do not begin
research phases until replay and Trade outcomes are trustworthy. Do not build
the AI research agent before the research knowledge base exists.

---

## 28. Source of truth

Priority order:

1. This PLAN.md
2. [ARCHITECTURE_DECISION.md](architecture/ARCHITECTURE_DECISION.md)
3. [RND_RESEARCH_SPECIFICATION.md](architecture/RND_RESEARCH_SPECIFICATION.md)
4. Existing source code
5. Tests
6. Older planning documents

If two documents conflict:

- **PLAN.md wins for implementation order.**
- **ARCHITECTURE_DECISION.md wins for architectural decisions.**
- **RND_RESEARCH_SPECIFICATION.md wins for detailed research behaviour.**

**Never silently choose between conflicting documents. Report the conflict.**

---

## 29. Document roles

The architecture and research documents are not execution plans and must not be
read as one. They hold detailed reference material for every feature; what they
do not hold is the answer to "what do I build now".

```text
                    PLAN.md
                       │
              "WHAT DO I BUILD NOW?"
                       │
          ┌────────────┼────────────┐
          ↓            ↓            ↓
   CURRENT_STATE      ADR        RND SPEC
   "What exists?"    "Why?"    "How should R&D behave?"
```

| Document                                                                                   | Answers                          | Never contains |
| ------------------------------------------------------------------------------------------ | -------------------------------- | -------------- |
| `docs/PLAN.md`                                                                             | What to build now, in what order | —              |
| [`architecture/CURRENT_STATE.md`](architecture/CURRENT_STATE.md)                           | What exists today                | Phase ordering |
| [`architecture/ARCHITECTURE_DECISION.md`](architecture/ARCHITECTURE_DECISION.md)           | Why it is shaped this way        | Phase ordering |
| [`architecture/RND_RESEARCH_SPECIFICATION.md`](architecture/RND_RESEARCH_SPECIFICATION.md) | How R&D must behave              | Phase ordering |

**Status lives in exactly one file — this one.** Drift between N documents is
arithmetically impossible only at N = 1. It previously stood at three, which is
how a single commit could implement `0.5.4`–`0.5.6` and, in that same commit,
leave a board saying they had not been started.

---

## 30. Phase 16 — Operator notifications (Telegram)

**STATUS: IN PROGRESS**

A track (§4). **Depends on:** nothing on the main line; it consumes the
existing event bus. Recommended before 14.7, so the five live sessions are
watched.

Outbound only, never on the order path, every message from a real event and
naming its mode. Decisions in
[LIVE_READINESS_AND_EXTENSIONS.md](design/LIVE_READINESS_AND_EXTENSIONS.md) §5.

| ID   | Task                                                                                                                                                            | STATUS      | Commit    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 16.1 | ADR §21 decided: the event catalogue and severities, outbound only, no inbound commands; answer design Q1–Q2                                                    | COMPLETE    | `7e233c8` | `docs/architecture/ARCHITECTURE_DECISION.md` §21 DECIDED: outbound only, two catalogues. `docs/design/LIVE_READINESS_AND_EXTENSIONS.md` §5.1: D8 two chats (Q1, task 16.8), D9 INFO on and silent (Q2, as built), D10 research and lifecycle events (Q3 and task 16.9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 16.2 | Notifier port and Telegram transport: optional config, token redacted, timeout, bounded queue, retry-after honoured                                             | COMPLETE    | `d5b2a96` | `apps/api/src/notifications/notifier.ts`: `notify` synchronous, never throwing, never awaiting delivery; a 200-message queue, CRITICAL first, lowest severity dropped first and counted, paced 1/s, `retry_after` honoured, 3 attempts, permanent refusals not retried. `apps/api/src/notifications/telegram.ts`: plain-text `sendMessage`, mode first, INFO silent, 4,096-character cut, 10 s timeout, token scrubbed from every reason (Bot API read 2026-11-02). `packages/config/src/index.ts`: `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`, together or not at all; `packages/logger/src/index.ts` redacts `botToken`; boot states on or off. `apps/api/src/notifications/notifier.test.ts` 13/13, `apps/api/src/notifications/telegram.test.ts` 9/9, `packages/config/src/config.test.ts` 21/21; 7 mutants killed. Strict `pnpm test:integration`: 1,728 tests, 0 skipped, 0 failed |
| 16.3 | Bus events for what only logs today: feed silent and recovered, trading halted and resumed, broker token missing or expiring                                    | COMPLETE    | `e141445` | `packages/contracts/src/events.ts`: FEED_SILENT / RECOVERED, TRADING_HALTED / RESUMED with their source, BROKER_TOKEN_MISSING / RESTORED — 21 events (`packages/contracts/src/contracts.test.ts`). `apps/api/src/engines/runtime.ts` announces trading switches on the transition only, reconciliation halts included, and feed silence once per episode; `apps/api/src/control-plane/controls.ts` types the source; `apps/api/src/engines/token-watch.ts` is edge-triggered and holds a boot-time loss until the bus exists. Token expiring deferred to 15.4 (design §5 D3). `apps/api/src/engines/token-watch.test.ts` 7/7; strict `apps/api/src/engines/runtime.restart.integration.test.ts` 11/11 and `apps/api/src/control-plane/routes.test.ts` 38/38; 6 mutants killed. Strict `pnpm test:integration`: 1,737 tests, 0 skipped, 0 failed                                           |
| 16.4 | The catalogue wired from the bus: CRITICAL immediate, WARNING coalesced, INFO as it happens; deduplicated; `[PAPER]` / `[LIVE]` on every message                | COMPLETE    | `99353f9` | `apps/api/src/notifications/catalogue.ts`: design §5.2 from bus events alone — CRITICAL halts, system errors (message only), daily-loss limit, and in-session disconnects and token loss; WARNING coalesced rejections, risk-block bursts, feed silence, 50 % and 80 % loss once a day, resume; INFO silent fills, closes with reason and signed P&L, market open, recoveries. Subscribed in `apps/api/src/composition-root.ts` before the token watch attaches and the feed connects; `riskLimits()` on the runtime. INFO on provisionally until 16.1. `apps/api/src/notifications/catalogue.test.ts` 9/9; 7 mutants killed. Strict `pnpm test:integration`: 1,746 tests, 0 skipped, 0 failed                                                                                                                                                                                            |
| 16.5 | Scheduled in IST: the pre-open token message and the post-close summary                                                                                         | COMPLETE    | `a9fe928` | `apps/api/src/notifications/daily.ts`: on the IST clock, once a trading day — the 09:00–09:15 token message (missing or expired a WARNING; present INFO, expiry stated unknown until 15.4) and the from-15:45 summary of Trades, P&L, rejections, risk blocks and reconciliation, read from storage, a mismatch a WARNING. Clock-driven because MARKET_CLOSE precedes the close reconciliation. `apps/api/src/composition-root.ts` wires it, with one `lookupFyersToken()` for broker and message. A restart after 15:45 repeats the summary until 16.6. `apps/api/src/notifications/daily.test.ts` 11/11; 6 mutants killed. Strict `pnpm test:integration`: 1,757 tests, 0 skipped, 0 failed                                                                                                                                                                                             |
| 16.6 | Every message kept in `notifications`, sent or failed; `GET /notifications`                                                                                     | COMPLETE    | `fe3bd24` | `apps/api/src/notifications/notifier.ts` reports every outcome — sent, failed, dropped, with attempts and reason; kept by `packages/db/src/notifications-repository.ts` (`createdAt` a BSON Date for the 90-day TTL, indexes for recent and once-only); `GET /notifications` in `apps/api/src/control-plane/routes.ts`. The daily messages carry a dedupeKey and skip one already delivered, closing 16.5's restart repeat (`apps/api/src/notifications/daily.ts`). Strict `packages/db/src/notifications-repository.integration.test.ts` 4/4 and `apps/api/src/control-plane/routes.test.ts` 39/39; 5 mutants killed. Strict `pnpm test:integration`: 1,767 tests, 0 skipped, 0 failed                                                                                                                                                                                                   |
| 16.8 | Two chats (design §5.1 D8): operations and trades; `TELEGRAM_TRADES_CHAT_ID` optional, trades to the operations chat while it is absent                         | COMPLETE    | `0a771ec` | `apps/api/src/notifications/catalogue.ts` tags entry fills and closes `trades`, the rest operations; `apps/api/src/notifications/telegram.ts` sends to each message's chat; `chatOf` in `apps/api/src/notifications/create.ts` sends trades to operations while `TELEGRAM_TRADES_CHAT_ID` (`packages/config/src/index.ts`, optional, refused alone) is unset; `packages/db/src/notifications-repository.ts` records the chat. Unit tests in `catalogue.test.ts`, `telegram.test.ts`, `notifier.test.ts`, `config.test.ts`; the record on scratch MongoDB; three routing mutants killed                                                                                                                                                                                                                                                                                                    |
| 16.9 | Research and lifecycle notifications (D10): answer Q3 — where each event is raised, how it reaches the notifier off the order path, which chat — then wire them | COMPLETE    | `e92fca1` | Q3 decided as design §5.1 D11: the CLI that keeps a result notifies, from its own process, never for a dry run — `apps/api/src/notifications/cli.ts`, messages in `apps/api/src/notifications/research.ts`. Wired in `validation.mts` (declare; walk-forward kept), `paper.mts` (report kept), `periodic-research.mts` (weekly). Promotion events deferred to Phase 15; finding and improvement until defined. `cli.test.ts`, `research.test.ts`; `apps/api/src/notifications/cli-scripts.integration.test.ts` on scratch MongoDB, a notify-on-dry-run mutant killed                                                                                                                                                                                                                                                                                                                      |
| 16.7 | Acceptance: one paper session delivers every category to a test chat; with Telegram unreachable, no decision changes                                            | IN PROGRESS | `c57f89b` | Automated half: `apps/api/src/notifications/acceptance.integration.test.ts` — the real paper runtime on scratch MongoDB and Redis, one scripted session; every §5.2 category reaches its chat and is kept; with Telegram hung or refusing, Trades, positions, realized P&L and the daily-loss counter are identical and no step waits. Open until the live half: 14.7's first paper session into a real test chat, its `GET /notifications` checked against the same categories                                                                                                                                                                                                                                                                                                                                                                                                           |

16.7 is the phase's acceptance, so it runs after 16.8 and 16.9.

### Done when

During a paper session the operator receives, in Telegram, every halt, every
rejection, every fill and close with its reason, the feed and token warnings,
and the day's summary; each is kept and readable; and a Telegram outage is
proven to change nothing the trading path does.

---

## 31. Phase 17 — Setup odds (the "Time Machine")

**STATUS: IN PROGRESS**

A track (§4). **Depends on:** Phases 4, 7 and 13 (complete).

For one plan — entry, stop, target, now — how often does the target come
before the stop, by resampling past sessions and by the plan's own rule over
real history, never blended. Underlyings only: an option plan's odds are the
index's. Decisions in
[LIVE_READINESS_AND_EXTENSIONS.md](design/LIVE_READINESS_AND_EXTENSIONS.md) §6.

| ID    | Task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | STATUS      | Commit    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 17.1  | Answer design Q1–Q4: historical expiry dates, resampling scheme, cost basis, where a plan comes from                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | COMPLETE    | `3ff0c25` | Decided by the operator 2026-11-16, recorded in `docs/design/LIVE_READINESS_AND_EXTENSIONS.md` §6.1: D10 per-bar draws with the history beside them (Q2), D11 gross R in index points (Q3), D12 the operator types the plan (Q4), D13 expiry days not separated in version 1 (Q1, the fact still to verify)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 17.2  | The pool from stored candles: full sessions from the calendar, special sessions excluded, strictly before the plan's date                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | COMPLETE    | `3ff0c25` | `apps/api/src/odds/pool.ts` `buildPool`: sessions strictly before the plan's date; bars per session from the session's own hours (75 for NSE at 5m); a weekend or declared special session, and any session off the regular grid, left out and listed with its reason. `apps/api/src/odds/pool.test.ts` 7/7; the mutant that admits the plan's own day killed. API suite 104 files passed, integration suites skipped (no scratch MongoDB or Redis in this run)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 17.3  | The resampling engine: seeded, stop before target on a shared bar, outcomes and R, bands                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | COMPLETE    | `3ff0c25` | `apps/api/src/odds/resample.ts` `resample`: seeded per-bar draws from the same time of day within a window, as ratios to the close before; the stop checked before the target; a gap through the stop scored at −1R and counted; target first, stop first, neither, average R; every replay run on to the close for the p5–p95 bands of where the day ends. `apps/api/src/odds/resample.test.ts` 13/13; the target-before-stop mutant killed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 17.4  | History through the existing replay, the plan expressed as a strategy configuration                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | COMPLETE    | `3ff0c25` | `apps/api/src/odds/history.ts` `historyOf`: the plan’s rule as a strategy configuration, run through `runHistoricalReplay` over the sessions strictly before the plan’s date, without slippage or charges (D11); the plan’s side counted as target, stop or neither with its R, the other side counted apart; the replay’s fingerprint carried. `apps/api/src/odds/history.test.ts` 5/5 against the real replay, ORB at its defaults                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 17.5  | The verdict against break-even `1 / (1 + R)`; Phase 7's intervals and INSUFFICIENT_SAMPLE                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | COMPLETE    | `3ff0c25` | `apps/api/src/odds/verdict.ts`: `judgeResampled` — the target's share of decided replays against `1 / (1 + R)`, graded at the declared 5 and 15 points, and no interval, because replays are not independent observations (D6); `judgeHistory` — the average R of every time the rule fired, with Phase 7's interval of a mean: FAVOURABLE or UNFAVOURABLE once it clears zero, INCONCLUSIVE until then, INSUFFICIENT_SAMPLE under 30 trades; the share of decided trades still reported with its Wilson interval against the rule's own break-even. D14 was found on the real year: EMA_CROSSOVER long on NIFTY 50 fired 357 times, 50 decided at 56 % against 33 %, average 0.02R — the share alone had read FAVOURABLE_STRONG. `apps/api/src/odds/verdict.test.ts` 13/13. Design D5, D6, D14                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 17.6  | Manifest and fingerprint; kept in the research database; operator CLI; read-only proven                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | COMPLETE    | `3ff0c25` | `apps/api/src/odds/run.ts` `runSetupOdds`: both methods from one request; the manifest names the plan and its entry bar, the pool's dates, exclusions and sources, seed, window, the rule and its strategy version, the verdict policy and every model version; fingerprint the sha256 of canonical manifest and result. `apps/api/src/odds/store.ts` `setupOddsFromStore`: reads `candles` strictly before the plan's date, keeps one `strategy_experiments` document, kind SETUP_ODDS, never overwritten (D15; `packages/db/src/strategy-experiments-repository.ts`). `apps/api/scripts/odds.mts`: the operator CLI, refusing any database but research or scratch before it connects. `apps/api/src/odds/run.test.ts` 9/9; strict `apps/api/src/odds/store.integration.test.ts` 5/5 — every trading collection identical after a run, and the plan's own day, held in the database, never reaching it; `apps/api/src/research-cli-refusals.test.ts` 15/15, 2 failing with the guard removed. Design D7, D15                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 17.7  | Acceptance: plans on the real year run twice with identical fingerprints; a lookahead mutant killed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | COMPLETE    | `3ff0c25` | Three plans on the real year (`neelkanth_research`, 276 full sessions to 2026-11-13), each run twice through `apps/api/scripts/odds.mts` as a dry run, fingerprints identical: LONG NIFTY BANK with ORB over all sessions `3374ac6c`; SHORT NIFTY 50 as of 2026-03-30 over the last 60 sessions, seed 11, `f4c159b3`; LONG NIFTY 50 with EMA_CROSSOVER as of 2026-09-29 `1b76c58b`. Lookahead mutants killed: the pool admitting the plan's own day (`apps/api/src/odds/pool.test.ts`, 1 failing) and the history's date filter loosened (`apps/api/src/odds/history.test.ts`, 2 failing); the store test above holds the plan's day in the database and gets the fingerprint of the run without it. Strict `pnpm test:integration` on 2026-11-16, against real MongoDB and Redis: 1,901 tests across 13 packages, 0 skipped, 0 failed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 17.8  | The research service: a separate process on the research database serving a plan's odds; the trading API relays to it (D16)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | COMPLETE    | `ad35325` | `apps/api/src/research-api/main.ts`, `environment.ts` and `routes.ts`: its own process and configuration, refusing any database but research or scratch by name before it connects; a shared secret on every route but the health probes; `POST /odds` bounded at the boundary and a refused plan answered 400 in the operator's words (`apps/api/src/odds/refusal.ts`), `GET /odds/coverage`. `apps/api/src/control-plane/research-relay.ts`: the trading API relays behind its session guard and runs no research code — 503 when unconfigured, unanswered, unreadable or refused; `packages/config/src/index.ts` takes `RESEARCH_API_URL` and `RESEARCH_API_TOKEN` together or not at all. `apps/api/src/research-api/environment.test.ts` 5/5, strict `apps/api/src/research-api/routes.integration.test.ts` 5/5 (the pure run's fingerprint; trading collections identical; nothing kept unless asked), `apps/api/src/control-plane/research-relay.test.ts` 6/6, `packages/config/src/config.test.ts` 27/27. Run for real on 2026-11-17: relay, service and `neelkanth_research` over HTTP gave the CLI's fingerprint `3374ac6c` for the same plan in about 7 s; a wrong secret and a stopped service each answered 503. Design D16, §6.3                                                                                                                                                                                                                                                                                                                       |
| 17.9  | The dashboard's Time Machine page; the research service deployed and a plan run from the deployed dashboard                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | IN PROGRESS | `ad35325` | Built: `apps/dashboard/src/app/time-machine/page.tsx` (the plan's form, both methods side by side, each verdict in plain words, the limits always shown) and `apps/dashboard/src/lib/odds.ts` (the form checked before it is sent, the wording); `apps/dashboard/src/lib/odds.test.ts` 8/8; the static export builds `/time-machine`. Open: the page has not been seen in a browser, and the research service is not deployed — the operator's steps are design §6.3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 17.10 | The blind walk (operator 2026-12-07, "a practice test … every 5 min blind candle in the Time Machine"): one session walked candle by candle — at each 5-minute close a CE plan (long the index) and a PE plan (short it), set from the bars up to that candle alone, each asked of the Time Machine; only once every plan is set is the rest of the day read, to say what happened to each                                                                                                                                                                                                                                                                                                                                                                                   | COMPLETE    | —         | `apps/api/src/odds/blind-walk.ts`: `plansAt` (entry at the close; the stop beyond the swing of the day's last 3 candles, never nearer than 1 ATR(14); target 2R from the rounded stop), `blindWalk` (pass 1 sets every plan and asks the Time Machine's own `runSetupOdds` of the sessions before the day; pass 2 grades them stop-first, a candle reaching both levels counted as the stop and marked), `closedBars` (a bar stored while still forming is left out) and `frozenClose` (the day's flat closing bars, named in the manifest with the pool's count). `apps/api/src/odds/blind-walk.test.ts` 27/27; 32 mutants killed: 5 at first, 19 a review found surviving, 8 on the review's changes. `apps/api/scripts/blind-walk.mts` reads only and refuses any database but research or scratch before it connects (`apps/api/src/research-cli-refusals.test.ts` +3). Run on 2026-12-07 from `neelkanth_research`, its 75 bars backfilled on 12-08: 74 candles, 148 plans in 13 s, fingerprint `17395c3a`; three plans re-asked of `apps/api/scripts/odds.mts` gave identical counts. CE odds averaged 28.5 % target first, 60.0 % stop first, 11.6 % neither, against the day's 28, 35 and 11 of 74; PE 32.0 %, 63.4 %, 4.6 % against 20, 52 and 2 — one day's path, not a test of the odds. Found: 85 of the 290 pool sessions, 2026-08-03 to 12-04, end in flat bars and a one-way last bar, from the day NSE's closing auction session began; 12-07 does not. API suite 144 files passed; the integration suites skipped (no MongoDB or Redis in this run) |
| 17.11 | The virtual book (operator 2026-12-07/08, "a new strategy … Time Machine + Greeks … its own 40K"): at every 5-minute close the blind walk's plans are checked against the rule — before 14:30, stop ≤ 1.5 ATR, the Time Machine's target first ≥ 30% — and two chart filters (not on the wrong side of the CPR; no level within 1R toward the target); every three-condition signal is shadowed with one lot, and the PE ones passing both filters are bought in a ₹40,000 book, one open per side, ≤ ₹1,000 risk with charges (₹800 at first, raised by the operator 2026-12-08), done for the day after two losing trades (from 2026-12-10), the option one strike out of the money, stop and targets carried onto the premium by the Greeks, out at T2, the stop or 15:20 | COMPLETE | —         | Design `docs/superpowers/specs/2026-12-08-virtual-book-design.md` (approved 2026-12-08); plan `docs/superpowers/plans/2026-12-08-virtual-book.md`. Built: `apps/api/src/virtual-book/` — `signal.ts` (the conditions, the CPR and room readings), `grade.ts` (stop first, gap fills, T1/T3), `premium.ts` (Greeks levels; weekly symbols), `money.ts` (option charges, sizing), `day.ts` (`runBookDay`: shadow, money book, one per side, on-time gate), `report.ts`, `store.ts`, `status.ts` (the day's one status file, operator 2026-12-09: a detailed section for every candle — each side's plan, the Time Machine's odds, every check with its value, the option, why it was or was not bought, the money and shadow trades; two order mutants killed); tests 12 + 10 + 5 + 7 + 14 + 4 + 8, a mutant killed in each module (the daily stop: counting a loss before it closes is caught). `apps/api/scripts/virtual-book.mts` (`day`, `live`, `report`, `status --follow`) refuses any database but research or scratch (`research-cli-refusals.test.ts` +3). `day --date=2026-12-07 --basis=premium`: 103 shadow trades (CE 47, PE 56), no money trade (no PE plan passed both filters); the 44 shared with the 12-07 Greeks check have identical contract, entry, stop and T2. Live session 2026-12-09, end to end on the PC runner (`logs/virtual-book/runner.sh`, CE and PE, no daily stop that day): 69 candles decided on time from 09:45, `BOOK.md` rewritten after each; money book two PE trades — 12:35 out at T2 +₹1,073, 14:10 stopped −₹591 — closing ₹40,482; shadow CE 50 signals +₹12,089 (all failed the filters), PE 46 −₹8,419 (the 4 passing both filters +₹971); after-close backfill, walk and report exit 0                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 17.12 | The virtual book's own dashboard, apart from the 16's (operator 2026-12-08): its signals (every candle's CE and PE plan, the conditions and filters, bought or why not, "day stopped"), its trades and positions, balance and P&L, the T1/T2/T3 table for CE and PE; its own charts — NIFTY 5-minute and the option bought — with everything the book uses drawn on them: entry, stop, T1–T3 lines, the CPR band, the previous day's levels, pivot, R1, S1, round hundreds, the initial-balance box, the day's extreme, each signal marked with its outcome; reachable from the phone                                                                                                                                                                                        | BLOCKED     | —         | reason: shows the paper strategy of 14.48, which waits on 17.13. Requirements: `docs/superpowers/specs/2026-12-08-virtual-book-check-design.md` §7                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 17.13 | The virtual book's Phase 13 check (operator 2026-12-08, "check first, then paper", option A): CE and PE on Black-Scholes premiums at IV 13% (and 10%, 16%), 0.5 point slippage a fill, lot 75 to the 2025-12-30 expiry and 65 after, walked forward over the stored months — six settings, one chosen on three training months, run on the next — the test months judged by Phase 13's own gate, version 1                                                                                                                                                                                                                                                                                                                                                                   | COMPLETE    | —         | **Verdict FAIL, five of six** — run 2026-12-08, `virtual-book.mts check --db=neelkanth_research`, 2025-09-30 … 2026-12-07, 291 sessions (the two Diwali evening sessions skipped), test months Jan–Nov 2026: trades 383 ✓; expectancy ₹0.10 a trade, p 0.50 ✗; PF 1.00 ✗; max drawdown ₹32,718, 81.8% of ₹40,000 ✗; stressed −₹110 a trade ✗; against the approved settings (₹2.90) ✗. By side, read after the fact and not a verdict: CE 155 trades, 27.7% won, PF 0.65, −₹33,537; PE 228, 43.9% won, PF 1.31, +₹33,574, drawdown ₹12,712 (31.8%), longest losing run 10. 5 of 11 months gained. IV 10% PF 1.08, IV 16% PF 0.91: FAIL both. The folds chose odds ≥ 35% / 1.5 ATR six times, 30% / 1.25 ATR four, the approved once. At ₹1,000 a trade the gate's 10% (₹4,000) is four losses in a row. Run twice: fingerprint `c5068ca18a41…` both times. `npx vitest run src/virtual-book/ src/backtest/ src/research-cli-refusals.test.ts` 141 passed, 5 skipped (integration suites, no MongoDB). Design `docs/superpowers/specs/2026-12-08-virtual-book-check-design.md` (approved 2026-12-08); plan `docs/superpowers/plans/2026-12-08-virtual-book-check.md`. Built: `apps/api/src/backtest/gate.ts` `judgeOutOfSample` (the same criteria, `judge` now calls it; gate version 1); `apps/api/src/virtual-book/check-options.ts` (lot by expiry, the weekly expiry with holidays, the master's strike, Black-Scholes bars) + test 9; `apps/api/src/virtual-book/check.ts` (`CHECK_GRID`, `toPhase13Trades`, `walkForwardBook`, `bookTradesFor`) + test 9, a lookahead mutant killed; `virtual-book.mts check`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 17.14 | The virtual book's daily learner (operator 2026-12-08: "learn daily from market, propose changes, i approve"; TypeScript, as the ADR's one TypeScript monorepo): after each session it re-tests the book's settings — the odds minimum, the stop's ATR, the two filters, the daily stop, CE / PE — on the stored months with the new day, and proposes a change only when it wins on both the earlier and the recent months and passes Phase 13's gate; nothing changes until the operator approves | BLOCKED | — | reason: after 14.48 (one task at a time; an approved change goes into the paper strategy's settings), or while 14.48 waits on calendar time. Needs its own design; builds on 17.13's check (`apps/api/src/virtual-book/check.ts`) and the Lessons pattern (14.25–14.28: the system learns and shows, the operator applies) |
| 17.15 | The virtual book on four timeframes (operator 2026-12-09, "test with 1min, 3min, 5min and 1hr candle same process … which timeframe gives best result"): the blind walk, the rule, the filters, the money and shadow books on 1-, 3-, 5- and 60-minute candles side by side — each its own ₹40,000 book and records (keyed by interval; the 5-minute records as before), each with its own `BOOK.md` and report, run live by the PC runner, and the timeframes compared; the Time Machine reads history at the candle's own interval | IN PROGRESS | — | Opened by the operator's explicit decision 2026-12-09 ("just dive in"; the 5-minute run unchanged whatever happens). The same settings in bars on every timeframe (ATR period, swing bars, the odds window); 3m joins the candle intervals. Built 2026-12-09: 3m and 60m candles made from the stored 1m and 5m bars (a 09:15 hourly bar is not on the epoch grid the core keeps); `virtual-book.mts --interval` and `compare`; the PC runner runs the four side by side and writes each one's BOOK.md, report.txt, report.md and the day's compare.md. Replaying 2026-12-09: 5m matches the live day exactly; 60m gave no signal (its 2-ATR target had 0–13% odds on the hours left, under the 30% bar); 3m bought 12 times. Evidence still to come: the live day 2026-12-10 on all four |
| 17.16 | The virtual book's max-3-a-day paper book (operator 2026-12-09: "in real mode we buy max 3 to 5 in single one day so we need a more positive side signal otherwise this are west of time … make this type proper"): a third book beside MONEY and SHADOW that takes at most 3 of the day's three-condition signals, one position at a time — only those with the day's move (the index on the trade's side of the open) and with 3 or more of six trend signs at the signal candle (beyond the 15-minute opening range; at an edge of the day's range; kept > 0.63 of the range; efficiency > 0.34; > 93% of candles on one side of VWAP; ADX(14) on 5m > 37) — out at 1R or the stop, done for the day after 2 losses; on premium with the book's charges and a slippage allowance; forward-tested on paper and judged against the same rule's history before any thought of real money | BLOCKED | — | reason: after 17.15 (one task at a time); needs its own design. Opened by the operator 2026-12-09 ("yes open the max-3-a-day paper book task"). Evidence for opening it, read-only (`logs/virtual-book/2026-12-09/real-mode-selection.md`): 290 days of 5-minute signals carried to premium (premium risk 0.44 × the index's; outcome the same on 266 of 293 real premium trades of 7–9 Dec; charges ≈ 0.09R a lot), first 194 days then the last 97 — this rule about 2.4 trades a day, 56% then 59% won, +0.03R then +0.09R a trade after charges, the only one of six rules positive in both; with 0.25 point slippage a side −0.01R then +0.04R. The operator's 80% winners come only with a 0.3R target (77–78% won), which needs 84% to break even. The same question for the 16 strategies' signals is 14.22, whose 2026-11-28 findings found no price-only condition that held in both periods |
| 17.17 | The virtual book's confluence decision (operator 2026-12-14, "make strategy and combine with current powerful developed strategy … every 5min candle … give me all most preferred signal", and "ok go ahead and build the strategy"; from two order-flow videos and a four-layer proposal: candlestick, chart structure, order flow, liquidity): at every 5-minute close each side's plan of the blind walk read through the layers candles can show — the candle's pattern (`candlePatternAt`), the structure (the last two confirmed ZigZag highs and lows: UP, DOWN, MIXED), a chart pattern broken on the candle or the two before (`detectChartPatterns`), and the book's own CPR and room readings — each FOR, AGAINST or NEUTRAL; decided NO_TRADE without the book's three conditions, CONFLICT when layers disagree, NO_TRADE when only against, WAIT when none agrees, else BUY_CE / BUY_PE; the day's preferred signals ranked by layers for, then the Time Machine's odds; every layer judged against the three conditions on the index in gross R, the earlier two thirds of the days and the last third apart. Order flow and liquidity are NO_DATA, never guessed from candles (17.18). Research only: nothing reaches the Risk Engine, and the book and its live run are unchanged | IN PROGRESS | — | Opened by the operator's explicit decision 2026-12-14 while 17.15 waits on its live evidence. Built: `apps/api/src/virtual-book/confluence.ts` (`candleLayers`, `structureOf`, `confluenceOf`, `confluenceDay`, `preferredSignals`, `bucketStats`; version 1) and `virtual-book.mts signals` (reads only; shares the check's walk cache; refuses any database but research or scratch, and any candle but 5 minutes — `apps/api/src/research-cli-refusals.test.ts`, `signals` added to both checks, 4/4). `apps/api/src/virtual-book/confluence.test.ts` 15/15; `src/virtual-book/` and `src/odds/` 22 files, 205 tests passed; 5 mutants killed — the candle reading the day's later bars (the first fixture let it survive and was sharpened), a CONFLICT bought, a stale pattern counted, WAIT bought, the day itself taken as the session before. Known beforehand: every candle and chart pattern alone is `tradable: false` in `packages/core/src/chart-verdicts.ts` and `chart-pattern-verdicts.ts`. Evidence still to come: `signals --from=2025-09-30 --to=2026-12-07 --walk-cache=…` on `neelkanth_research`, each layer's earlier and later avg R beside the baseline's |
| 17.18 | Order flow and liquidity recorded (the confluence's layers 3 and 4): NIFTY's current-month future subscribed with market depth, every tick and depth update kept in the research database; from them per 5-minute candle the delta (trades at the ask less trades at the bid), bid/ask imbalance and absorption (heavy one-sided aggression that does not move price); judged against 17.17's decision: a first reading at 30 recorded sessions, on the next candle only, and the verdict on trades at 120 (operator 2026-12-15) | IN PROGRESS | — | Opened by the operator's explicit decision 2026-12-15 ("yes, start 17.18 and write the probe script") while 17.15 waits on its live evidence and 14.48 on its deployment steps. Audit and design: `docs/superpowers/specs/2026-12-15-order-flow-recording-design.md`. Found by it: FYERS serves 50-level depth live, one symbol on the Standard plan, which this future is; no depth or trade history; and no trade-by-trade feed is documented, so the delta can only be estimated. The SDK's own depth client writes a partial update to the wrong level (run locally), so it is not used. **17.18.1, the probe: written, not yet run on a market** — `apps/api/scripts/probe-fyers-depth.mts`, read-only, the one real FYERS call this row asked for; tried against a local fake server with known answers (partial updates, a sequence gap, a refusal, a disconnect, a killed run) and a scripted data socket. Evidence still to come: its answers on a real session, in the design's §4. Nothing else is built until then. Decided by the operator 2026-12-15 ("run the recorder on my PC, 30 and 120 sessions is fine"): the recorder is a process of its own on the operator's PC, for which `docs/architecture/ARCHITECTURE_DECISION.md` §13.1 and §10.3 are amended; rule 6 (no Live broker credentials in R&D) is not. Market by order and true iceberg queues are in no FYERS feed and are not planned |
| 17.19 | Calibrated predictions from candles alone (operator 2026-12-15, Phases 6, 8 and 9 of the ten-phase request): at every 5-minute close the probability that NIFTY is UP, DOWN or SIDEWAYS 1, 3 and 5 candles later, each prediction sealed before its outcome is read; walked forward by month; judged by Brier score and calibration against the training averages, knowing the direction kept apart from knowing that it will move; a percentage shown only where that judgement passed; the candle, chart and indicator groups compared. Research only: no signal, no order, no trading collection. Order flow is `NO_DATA` | IN PROGRESS | — | Opened by the operator's explicit decision 2026-12-15 ("yes, build the candle-only prediction engine now"), ahead of 17.18.5 in the order the recording design gave, while 17.18 waits on its probe and a market session. Design, with every parameter fixed before a result was read: [spec](superpowers/specs/2026-12-15-candle-prediction-design.md). **Built 2026-12-15, not yet run on the stored year:** `apps/api/src/prediction/walk.ts` and its neighbours, `apps/api/src/prediction/walk.test.ts`, and the CLI `apps/api/scripts/predict.mts`, which reads only the research or a scratch database (`apps/api/src/research-cli-refusals.test.ts`) and writes only files. Changing the bars after a candle leaves its prediction identical. On simulated years a random walk passed nothing in 60 of 60, and a planted drift that is right about 59% of the time was found in 8 of 8; one right about 53% was found in 1 of 16, so a fail will not prove there is nothing. **To close:** `predict.mts walk-forward` on the stored NIFTY year, its answer recorded here whichever it is. This PC holds no `.env.local`, so it was not run |
| 17.20 | Predicted candles on the Charts page, and their record (operator 2026-12-16: "show a predict candle in chart and also track a report like total 59 candle and 35 candle predict right and 24 predict wrong"): each finished day's predictions kept once in `strategy_experiments` and never changed; on the page a stored day's candles with the predicted candle at each, green or red where the direction was proven on the months before, grey and without a percentage where it was not; right, wrong and barely-moved counted per day and in total. Finished days only; a live prediction at each close is a later step | IN PROGRESS | — | Opened by the operator's explicit decision 2026-12-16 ("yes, start steps 1 and 2, show unproven in grey"), while 17.19 waits on a run over the stored year and 17.18 on its probe. [Spec](superpowers/specs/2026-12-16-prediction-chart-design.md). **Built 2026-12-16, not yet run on the stored year:** `apps/api/src/prediction/record.ts` and `predict.mts record`, `GET /predictions` and `GET /predictions/day` on the research service with their relay, and `apps/dashboard/src/components/prediction-panel.tsx`. A candle now has one prediction whichever way it is asked for (D1), which changed 17.19's `day`. `apps/api/src/prediction/record.test.ts`, `apps/api/src/prediction/record.integration.test.ts` and `apps/dashboard/src/lib/predictions.test.ts` hold the rules: a kept day is never changed, and an unproven percentage never leaves the service. On simulated candles in a scratch database 185 days were recorded, recorded again with nothing added, and read by the built page in a browser: a random walk came out 51% right and grey, a planted momentum 63% right and green one candle ahead. **To close:** `predict.mts record` on `neelkanth_research`, after 17.19's run. No day is recorded by itself: the operator runs it once the day's candles are stored |
| 17.21 | Support and resistance as zones (operator 2026-12-16, "add the zone test", from a video's Savitzky-Golay method): nearby confirmed swings grouped into a zone, the times price has tested it and how hard it was turned away both counted from past candles only; then whether a zone tested three times or more with a strong rejection turns price more often than a single swing level and than made-up zones, and whether its bounce, its break and its failed break make money as bought options after costs. NIFTY and BANK NIFTY 5-minute candles, learn and test months apart, Holm across its own tests. A research command beside `apps/api/scripts/chart-lab.mts`, not an engine of its own. Passes only if zones beat made-up ones AND clear PF 1 after costs, in both periods and on both indices. Research only: nothing in the order path reads it | IN PROGRESS | — | Started ahead of 17.19's run by the operator's explicit decision 2026-12-17 ("back test this"), while 17.19 and 17.20 wait on the same stored year. [Design](superpowers/specs/2026-12-17-zone-test-design.md), every number fixed before a stored candle was read. Built 2026-12-17, not yet run on stored prices: `apps/api/src/learning/zone-lab.ts` and `apps/api/scripts/zone-lab.mts`, 20 tests, 21 of 21 deliberate breakages caught. On simulated prices 0 of 60 random pairs of indices held or paid, and planted zones bouncing about 15 points above made-up ones were found every time, about 5 points mostly not. Needs `MONGO_URI` for the stored year. Already known: 14.35 tested the last swing high and low alone (bounce PF 0.60 and break 0.82 on NIFTY's test months, 0.62 and 0.83 on BANK NIFTY's) and 14.41 the failed break of a chart pattern (0.59 and 0.61); neither counted tests or rejection. The video's own filter is run beside it and decides nothing: it is centred, so each turn it marks uses later candles. On a random walk it looked right 81% of the time five candles on (window 11) entered at the turn, and 50% once the turn could be known. With order flow it waits on 17.18. These months have been studied often, so a pass earns a forward test, not trust |
| 17.22 | Live predicted candles (operator 2026-12-18, "why not work in live data i need this", then "yes, add 17.22 and start live predicted candles"; step 3 of the 17.20 design): at every 5-minute close of today, the 17.19 engine's prediction for the next 1, 3 and 5 candles drawn on the Charts page, with the day's right and wrong so far. Today's candles are read by the trading API from its own database and sent through the existing relay; the research service never reads the trading database or FYERS. The models are fitted once a day for each index in a worker thread of the research service, never in a request. A live prediction is the one `predict.mts record` keeps for the same candle. Refuses when the stored sessions miss the trading day before. Research only: nothing in the order path reads it | IN PROGRESS | — | Opened by the operator's explicit decision 2026-12-18, while 17.19, 17.20 and 17.21 wait on runs over the stored year. [Design](superpowers/specs/2026-12-18-live-predicted-candles-design.md). Measured on a simulated year before building: the walk and its models take 28.5 s, and the features of every stored session 15.5 s, which is why the fit runs once a day in a worker and the patterns are read for today's candles only. Grey until 17.19's rule proves a direction. **Built 2026-12-18, not yet deployed or seen on a real session:** `apps/api/src/prediction/live.ts`, `apps/api/src/prediction/live-service.ts` and `apps/api/src/prediction/live-worker.ts`; `POST /predictions/live` on the research service; `GET /research/predictions/live` on the relay, which reads today's 5-minute candles from the trading API's own database; and the live view in `apps/dashboard/src/components/prediction-panel.tsx`. `apps/api/src/prediction/live.test.ts`, `apps/api/src/prediction/live-service.test.ts`, `apps/api/src/control-plane/research-relay.test.ts` and `apps/api/src/research-api/routes.integration.test.ts` hold the rules: a finished day predicted live is exactly what `record` keeps (D1); one fit a day, with today's patterns read for today alone (D3); a missing day before refused by name (D4); a candle not closed yet waits and is counted apart (D5); nothing is kept (D6). 19 deliberate breakages of those rules were each caught by a test. On a simulated year in a scratch database the built service answered PREPARING, then READY after 42.6 s with both indices fitted in workers at once, its health check answering within 12 ms meanwhile; the built page drew a running day at 1360 and 390 px wide, with the waiting predictions in the empty slots to the right. **To close:** deploy both services, then see the page on a real session. It needs the day before backfilled, and the first request of a day waits about a minute for the fit |

**Phase sign-off:** Strict `pnpm test:integration` on 2026-11-16, against real MongoDB and Redis: 1,901 tests across 13 packages, 0 skipped, 0 failed. Run on the tree committed as `05eb9af`, on branch `feat/setup-odds-time-machine`, which also carries the ORB entry-window and trend-filter settings (`12b576a`) and the backfill tool's database guard (`7d9b31f`).

**Reopened 2026-11-16 by the operator's decision D16:** the odds are also served to the dashboard, by a separate research service (17.8, 17.9).

### Done when

A plan's odds are reported by both methods, each with its sample size and
limitations, judged against break-even, reproducible from its fingerprint, and
blind to its own day and anything after it; and the operator can run one from
the deployed dashboard, served by a research service that shares neither a
process nor a database with trading.

---

## 32. Phase 18 — NSE F&O scanner

**STATUS: IN PROGRESS**

A track (§4). **Depends on:** 15.2 (broker ports), 15.6 (instrument master
refresh), 15.12 (the F&O ban list).

**Taken up ahead of those three by the operator's decision of 2026-11-16**
(design §7.1 D7): until 15.12 lands, every scan is labelled PARTIAL.

Candidates, never signals. Every instrument selected or rejected with its
reason and the timestamp of its data. Decisions in
[LIVE_READINESS_AND_EXTENSIONS.md](design/LIVE_READINESS_AND_EXTENSIONS.md) §7.

| ID   | Task                                                                                                                     | STATUS   | Commit    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---- | ------------------------------------------------------------------------------------------------------------------------ | -------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 18.1 | Answer design Q1–Q2; measure the FYERS history rate limit (Phase 1 Q3)                                                   | COMPLETE | `be48fda` | Decided by the operator 2026-11-16 and recorded in `docs/design/LIVE_READINESS_AND_EXTENSIONS.md` §7.1: D7 built ahead of 15.2, 15.6 and 15.12, every scan PARTIAL until the ban list is verified; D8 a pre-open scan on daily bars, kept in the research database and served by the research service (Q1, Q2). The FYERS limit is the published one, read 2026-11-17 and recorded in §11.1 — Data APIs 5 a second, 50 a minute, 5,000 a day on Standard — and deliberately not probed (D10): past the per-minute limit more than three times, the account is blocked for the day                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 18.2 | The universe from the instrument master: active F&O underlyings and the indices                                          | COMPLETE | `be48fda` | `apps/api/src/scanner/universe.ts` `buildUniverse`: every F&O underlying from the broker's public symbol files, each with the nearest future outside the minimum time to expiry and the symbol whose bars are scanned — joined by the underlying's token, not by a table of names (D9); every underlying a member or a rejection with its reason, unreadable rows counted. `apps/api/src/scanner/universe.test.ts` 6/6; 4 mutants killed (the minimum time ignored, an expired contract kept, options taken as futures, a missing cash symbol let through). On the real files of 2026-11-17: 224 members — 6 indices, 218 stocks — 0 rejected, 0 unreadable rows                                                                                                                                                                                                                                                                                                                                                                                                            |
| 18.3 | Conditions from the Phase 5 detectors; each instrument selected or rejected with its reason and data time                | COMPLETE | `9e71d28` | Q3 decided by the operator 2026-11-17 — design D11, D12. `packages/core/src/primitives.ts` and `market.ts`: `1d`, research only; `packages/strategies/src/registry.ts` and `packages/engines/src/market-data/candle-aggregator.ts` refuse it; `packages/core/src/bar-validation.ts` accepts the 05:30 IST stamp FYERS gives a daily bar; `packages/engines/src/patterns/pattern-sweep.ts` spans sessions on it. `apps/api/src/scanner/scan.ts` `runScan`: every member a candidate with the conditions that held and their evidence, or a rejection with its reason, every condition's verdict and the bar's time; blind to the scan day; fingerprinted. `apps/api/src/scanner/scan.test.ts` 9/9 with 4 mutants killed (warm-up ignored, members unsorted, stale data accepted, the scan day seen); `pattern-sweep.test.ts` daily window, its mutant killed; registry, aggregator, bar-validation and history tests for the guards and the stamp                                                                                                                            |
| 18.4 | Indian filters from verified sources: the ban list, OI and volume liquidity, price band; a partial scan labelled PARTIAL | READY    | —         | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 18.5 | Scan runs kept; operator CLI                                                                                             | COMPLETE | `9e71d28` | `apps/api/src/scanner/store.ts` `scanFromStore` (reads daily `candles` strictly before the scan day, keeps a `SCAN` experiment only when asked) and `apps/api/scripts/scan.mts` (research or scratch only, refused before connecting; `--dry-run`, `--all`). Served (D13): `apps/api/src/research-api/routes.ts` `POST /scan`, `GET /scan/coverage`; relayed by `apps/api/src/control-plane/research-relay.ts`; the dashboard's Scanner page `apps/dashboard/src/app/scanner/page.tsx`. Strict `apps/api/src/research-api/routes.integration.test.ts` 10/10 (the pure scan's fingerprint over HTTP, blind to a bar of the scan day, trading collections identical, nothing kept unless asked, twice identical); `research-relay.test.ts` 7/7; `research-cli-refusals.test.ts` 18/18; `apps/dashboard/src/lib/scan.test.ts` 4/4; the static export builds `/scanner`. Run for real 2026-11-17 on `neelkanth_research`: a year of daily bars (2025-11-17 .. 2026-11-16) for the 224 members — 248 sessions each, NIFTYFPI150 66 (listed 2026-08-12, reported PARTIAL_HISTORY) |
| 18.6 | Acceptance: a pre-open scan run twice, identical; nothing the scanner writes is read by the order path                   | COMPLETE | `7383444` | Run twice identical: strict `apps/api/src/research-api/routes.integration.test.ts` (the same scan over HTTP twice, equal to the pure run, blind to a bar of the scan day); and for real on 2026-11-17, `apps/api/scripts/scan.mts --date=2026-11-17 --dry-run` twice on `neelkanth_research` — byte-identical printouts, fingerprint `f18ad5cf`: 224 members judged on the bars of 2026-11-16, 21 candidates, 203 with no condition held, none stale or missing; PARTIAL (the ban list, 18.4). Unreachable by the order path: `apps/api/src/scanner/isolation.test.ts` 3/3 — the scanner imports no trading repository or collection, and nothing outside it and the research service imports it or names a `SCAN` record (a trading module importing it fails the test); the strict route test finds every trading collection identical after a scan                                                                                                                                                                                                                       |

### Done when

A pre-open scan of the F&O universe names every candidate and every rejection
with its reason and data time, excludes banned and expiring instruments, is
reproducible, and cannot reach an order.

---

## 33. Phase 19 — Operator skills (Claude Code)

**STATUS: IN PROGRESS**

A track (§4). **Depends on:** the CLI each skill wraps; 19.4 waits for Phases
17 and 18.

Code decides, Claude explains: each skill wraps an existing CLI and adds no
logic. A skill never places or cancels an order, toggles trading, changes a
limit or setting, reads `.env*`, or touches a Live database — nor a paper one,
except the paper report's two reads (design §8 D6). Decisions
in [LIVE_READINESS_AND_EXTENSIONS.md](design/LIVE_READINESS_AND_EXTENSIONS.md)
§8.

| ID   | Task                                                                                                                | STATUS      | Commit    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---- | ------------------------------------------------------------------------------------------------------------------- | ----------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 19.1 | Skill conventions: layout under `.claude/skills/`, the never-list, what a skill must not claim                      | COMPLETE    | `4ef5923` | Conventions in `.claude/skills/README.md`: layout, the six sections, the never-list repeated verbatim, what no skill may claim. Held by `scripts/check-skills.mjs` (`pnpm check:skills`): frontmatter name and description only (no allowed-tools), sections present, never-list undrifted, every shell line one command matching an ALLOW entry exactly, `--db` research or scratch only. ALLOW starts empty; each entry cites its CLI's refusal. `scripts/check-skills.test.mjs`: 34 tests (`pnpm test:scripts`), and 7 mutants of the rules each killed. Design §8 D5 and §8.2 Q1: the paper report conflicts with D3; the strict reading holds until decided |
| 19.2 | Board status and next task; the paper session report                                                                | COMPLETE    | `8832ccf` | Skills `board-status` (`scripts/check-plan.mjs`, then PLAN.md as written; a conflict is reported, never chosen) and `paper-report` (`apps/api/scripts/paper.mts` `reports` and `report --dry-run` against `neelkanth_paper` only; provision and a kept report stay the operator's). Design §8 D6 decides §8.2 Q1 as reading (b). `paper.mts` refuses any database but paper or scratch before connecting; `apps/api/src/paper-cli-refusal.test.ts`, 5 tests, 4 failing with the guard removed. `check-skills`: per-entry databases, no citation for a CLI that reaches no database. 47 tests (`pnpm test:scripts`)                                               |
| 19.3 | Replay; candidates and verdicts                                                                                     | COMPLETE    | `3c32f84` | Skills `replay` (`scripts/replay.mts`, always `--dry-run`) and `candidate-verdicts` (`scripts/validation.mts` `list` and `verdict` only; declare, walk-forward and `backtest --save` stay the operator's). Both CLIs refuse any database but `neelkanth_research` or scratch, from `--db` or `MONGO_URI`, before connecting; `apps/api/src/research-cli-refusals.test.ts` spawns them, 9 tests, 7 failing with the guards removed. `check-skills`: required flags (`--db` always), `--db` written out never a placeholder, each refusal citation checked to land on a refusal. 41 tests (`pnpm test:scripts`)                                                    |
| 19.4 | Setup odds, the scanner, a research question                                                                        | IN PROGRESS | `9e71d28` | Setup odds held: skill `setup-odds` (`.claude/skills/setup-odds/SKILL.md`) wraps `apps/api/scripts/odds.mts`, always with the research database and a dry run (`05eb9af`). The scanner held: skill `fo-scan` (`.claude/skills/fo-scan/SKILL.md`) wraps `apps/api/scripts/scan.mts` the same way; its ALLOW entry in `scripts/check-skills.mjs` cites the CLI's refusal; `pnpm check:skills` passes with 6 skills. Open: a research question                                                                                                                                                                                                                      |
| 19.5 | Acceptance: each skill on a scratch database reproduces its CLI's numbers verbatim; a refused command stays refused | IN PROGRESS | `9e71d28` | Six of seven skills held: `apps/api/src/skills-acceptance.integration.test.ts` runs each SKILL.md's own command lines on seeded scratch databases — they run, print the same twice, print every documented Output field, and stay refused on a trading database. 26 tests with `fo-scan` (strict, 2026-11-17), none skipped; the scan's run passes the machine's `NODE_EXTRA_CA_CERTS` through, a trust store and not a credential, because it reads the broker's public symbol files. Open until 19.4's last skill passes it                                                                                                                                    |

### Done when

The operator can ask Claude for the board, a session report, a replay, a
verdict, setup odds, a scan or a research answer, and gets the CLI's own
numbers with their limits stated, through skills that cannot touch trading.

---

## 34. Phase 20 — Corporate announcements (the News track)

**STATUS: IN PROGRESS**

A track (§4, §22). **Depends on:** 20.1's answers; nothing is ingested before
them.

Official sources only, provenance on every item, never a trigger. Decisions in
[LIVE_READINESS_AND_EXTENSIONS.md](design/LIVE_READINESS_AND_EXTENSIONS.md) §9.

**Revised 2026-11-28 by the operator** (for the learning system, 14.25–14.28):
news sites' public RSS headlines — title and link, never the article — are
collected too, and the US indices' daily closes come from Yahoo's chart data,
the one outside source (§9 D1, §10 revised). Still never a trigger: the day
context can block an entry only through a lesson the operator applied.

| ID    | Task                                                                                                                                                                                                                                                                                                                   | STATUS      | Commit      | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 20.1  | Verify access and terms of use for NSE and BSE announcements and SEBI circulars; record each answer with its source                                                                                                                                                                                                    | IN PROGRESS | —           | NSE refused an automated read on 2026-11-28 (timeout; Business Standard and Moneycontrol 403); BSE and SEBI not yet checked. Meanwhile, by the operator's decision: Economic Times (2 feeds), Livemint, Google News per heavyweight, and RBI's press releases (`apps/api/src/research-api/news/feeds.ts`) Operator 2026-12-04: more free RSS sources (ET and Livemint sections, Google News topic searches) added under 20.12 (`docs/design/NEWS_PAGE_AND_EVENT_REMINDERS.md` §5) |
| 20.2  | Decide retention: the `news` collection's 30-day TTL is too short for research                                                                                                                                                                                                                                         | COMPLETE    | see git log | A new untimed `news_items` in the RESEARCH database (`packages/db/src/news-items-repository.ts`); the trading database's `news` (30-day TTL) is left unused                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 20.3  | Ingestion: source, URL, publication and ingestion times; idempotent                                                                                                                                                                                                                                                    | COMPLETE    | see git log | `apps/api/src/research-api/news/rss.ts`, `collector.ts` (every 10 min 07:00–16:00 IST weekdays, hourly otherwise; Google News per heavyweight every 30 min), `newsId` = sha256 of the canonical URL, `$setOnInsert`; fixtures copied verbatim from each feed; `news-repositories.integration.test.ts` strict 5/5                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 20.4  | Symbol mapping; announcements in the knowledge base, behind the agent's `newsContext` tool                                                                                                                                                                                                                             | IN PROGRESS | —           | Mapping done: `news/symbols.ts` (the 11 heavyweights by title, "SBI Life"/"HDFC Life" excluded; topics RBI, FED, BUDGET, RESULTS, US_MARKETS, CRUDE, FII) + `symbols.test.ts`, held to the core list. Knowledge base and `newsContext` not built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 20.5  | Optional: no new entries in a stock on its results day, declared behind step-up                                                                                                                                                                                                                                        | READY       | —           | Now expressible as a lesson (`SKIP_EVENT_DAY` RESULTS, 14.27) — applied only if the judge passes it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 20.6  | Acceptance: a week ingested twice, nothing duplicated, every item with provenance; no order path reads `news`                                                                                                                                                                                                          | READY       | —           | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 20.7  | The morning read: at 08:40 IST weekdays the AI reads the headlines since the last close into day flags and heavyweight tones, every flag citing the headlines it rests on                                                                                                                                              | COMPLETE    | see git log | `apps/api/src/research-api/news/morning-read.ts` (≤120 headlines, temperature 0, JSON; a flag citing an id not sent, or a stock outside the list, is dropped and noted) + `morning-read.test.ts` 12/12; `morning_reads`. Provider and key from the research service's env (`AGENT_PROVIDER`, `AGENT_MODEL`, `GEMINI_API_KEY`…); a broker or production secret in that env disables the read (ADR §13.3). RBI, Budget and Fed days are taken from the calendar only (`eventKindsOn`)                                                                                                                                                                                                                                                                                                                                                                                                  |
| 20.8  | The event calendar: RBI policy decisions, the Union Budget, US Fed decisions, each date with its source                                                                                                                                                                                                                | COMPLETE    | see git log | `apps/api/src/research-api/news/market-events.json` (2025-09 → 2026-12; RBI from its resolution press releases, FOMC from federalreserve.gov — on the next Indian session —, the 2026 Budget from newsonair.gov.in after indiabudget.gov.in and PIB refused) + `market-events.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 20.9  | The US overnight: the S&P 500 and Nasdaq close-to-close moves, by the Indian session that follows                                                                                                                                                                                                                      | COMPLETE    | see git log | `apps/api/src/research-api/news/overnight.ts` (Yahoo chart data, 2 years on the first run; 08:00 IST weekdays) + `overnight.test.ts` 8/8; `overnight_moves`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 20.10 | The day context: events + US overnight + morning read, served to the trading process                                                                                                                                                                                                                                   | COMPLETE    | see git log | `apps/api/src/research-api/news/day-context.ts`; `GET /day-context` and `GET /news` in `apps/api/src/research-api/routes.ts` (+ integration tests, strict); the runtime fetches it (`apps/api/src/signals/research-odds-client.ts` `researchDayContextClient`, `apps/api/src/learning/lesson-desk.ts`), never on an order's path; `scripts/news.mts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 20.11 | The pre-market check at 09:13 IST (the operator's pre-market-checklist skill, 2026-11-30): India VIX, NIFTY and BANK NIFTY gap from their current-month futures' pre-open price, heavyweights up vs down — one FYERS quotes call — with the US overnight closes (20.9); kept per day, on Telegram and the Signals page | COMPLETE    | see git log | Operator's pre-market-checklist skill, 2026-11-30. `packages/core/src/pre-market.ts` (readings, verdicts in the skill's words, overall agree/conflict) + `pre-market.test.ts` 6/6; `FyersBroker.getQuotes` (`packages/broker/src/fyers-broker.ts`, GET `/data/quotes`, 50 a call) + 2 tests; `apps/api/src/pre-market/pre-market-desk.ts` (09:13, once more at 09:16 on the open's prices when no future had a pre-open price; one quotes call of 21 symbols) + `.test.ts` 5/5; `pre_market_checks` (`packages/db/src/pre-market-repository.ts`); `PRE_MARKET_CHECK` event + Telegram (`apps/api/src/notifications/catalogue.ts`, test); `GET /pre-market` (`routes.test.ts` strict); the Signals page panel. FYERS carries no US futures and no GIFT Nifty (NSE, BSE, MCX only — research 2026-11-30); US futures wait on an operator decision on the Yahoo exception. Display only |
| 20.12 | News page, wider feeds and event reminders — part 1 of 3 (operator 2026-12-04): a News tab with market-moving headlines in six categories from wider free RSS feeds, upcoming scheduled events with times, a reminder banner and a ringing Telegram reminder 15 minutes before each timed event; display only | IN PROGRESS | — | Design `docs/design/NEWS_PAGE_AND_EVENT_REMINDERS.md`, plan `docs/superpowers/plans/2026-12-04-news-page-part-1.md`. Started ahead of the main line (§4) and with new RSS sources ahead of 20.1 (§34) by operator decision 2026-12-04, reported in design §9; 14.44 paused for it. Built 2026-12-04 on `feat/news-page`, plan tasks 1–11: event times and the 2027 RBI and FOMC dates (`apps/api/src/research-api/news/market-events.json`, `market-events.test.ts` 7/7); 8 section feeds and 28 Google News topic searches, each checked to answer (`apps/api/src/research-api/news/feeds.ts`); event windows, topic slots and feed health (`event-windows.ts`, `feed-health.ts`, `scheduler.ts`); the morning read kept on its own feeds plus any heavyweight headline (`NewsQuery.feedsOrSymbols`); categories checked by eye on a read-only export of 363 headlines, 126 kept as 113 stories (`apps/api/src/research-api/news/categories.ts`, `market-view.ts`, `fixtures/news-2026-12-04.json`); `GET /events`, `GET /news?view=market` and their relay (`research-relay.test.ts` 9/9); `EVENT_REMINDER` that rings (`apps/api/src/notifications/catalogue.ts`) from `apps/api/src/pre-market/event-reminder-desk.ts` (`.test.ts` 7/7); the News tab and banner (`apps/dashboard/src/app/news/page.tsx`, `apps/dashboard/src/lib/news.ts` 8/8; `next build` passes). `pnpm typecheck` 24/24 (at concurrency 2: the default ran out of memory on this machine); `pnpm test` api 1001 passed, 218 skipped, 2 timeouts in `research-cli-refusals.test.ts` under parallel load (18/18 alone); dashboard 82/82; contracts 10/10. **Not yet done:** `pnpm test:integration` (no MongoDB or Redis here — the routes, service and repository suites for 20.12 skipped; the routes were run once against a stub database), and the page not yet looked at in a browser |

### Done when

Official announcements arrive with their provenance, are mapped to the
instruments they concern, are searchable by the research agent, and can never
cause an order.
