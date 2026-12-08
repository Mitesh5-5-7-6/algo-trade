# The virtual book's Phase 13 check — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A PASS or FAIL for the virtual book (CE and PE traded) on Phase 13's gate, from the stored months, walked forward, on modelled option premiums.

**Architecture:** The book's own `runBookDay` trades each stored session on option bars priced by Black-Scholes from the index; a fold loop chooses one of six settings on three training months and runs it on the next month; the pooled test months go through Phase 13's own `backtestMetrics` and gate. The blind walks (the slow part) are computed once and cached to a file.

**Tech Stack:** TypeScript, vitest, the repo's `@neelkanth/core` Greeks, `apps/api/src/backtest/*`.

**Spec:** `docs/superpowers/specs/2026-12-08-virtual-book-check-design.md`

## Global Constraints

- Reads only; refuses any database but `neelkanth_research` or a scratch `neelkanth_it_*` / `neelkanth_ci_*` (the CLI's existing guard).
- Settings: the book's defaults (₹40,000, ₹1,000 risk, 2-loss stop, filters on) with **`tradeSides: ["CE", "PE"]`**.
- IV 0.13 (results also at 0.10 and 0.16); slippage 0.5 point a fill; stressed: slippage ×2, charges ×1.5.
- Lot by the contract's expiry: **75 for expiries on or before 2025-12-30, 65 after** (NSE/FAOP/70616; the first 65 weekly is 2026-01-06).
- Weekly NIFTY expiry: Tuesday, or the session before it when that Tuesday is not a session.
- Gate: Phase 13 version 1, unchanged (`GATE` in `backtest/gate.ts`). Folds: `completeMonths` + `planFolds` (3 training, 1 test). Training choice: highest training expectancy among variants with ≥ `MIN_TRAINING_TRADES` (30); ties to the grid's first.
- Grid (approved first): `minTargetOdds` {0.30, 0.25, 0.35} × `maxStopAtr` {1.5, 1.25} — 6 variants; baseline = the first.

## Review Focus

1. A session with no earlier session in the cache (the first day) — skipped and named, not a crash (Task 3 test).
2. A fold where no variant reaches 30 training trades — no test trades from it, reported (Task 3 test).
3. An expiry Tuesday that is a holiday — the Monday is the expiry (Task 2 test).
4. A test month's trades must never inform the choice — a lookahead mutant fails a test (Task 3 test).
5. A put's bar: high from the index's low (Task 2 test).

---

### Task 1: The gate judged on out-of-sample metrics alone

**Files:** Modify `apps/api/src/backtest/gate.ts`; Test `apps/api/src/backtest/gate.test.ts`

**Interfaces:**
- Produces: `judgeOutOfSample(oos: { normal: BacktestMetrics; stressed: BacktestMetrics; baseline: BacktestMetrics }, fingerprint: string): ValidationVerdict`; `judge(wf)` becomes `judgeOutOfSample(wf.outOfSample, wf.fingerprint)`.

- [ ] Test: `judgeOutOfSample` on an existing fixture's `outOfSample` equals `judge` on the fixture (same verdict, criteria, failed).
- [ ] Run: `cd apps/api && npx vitest run src/backtest/gate.test.ts` — Expected: FAIL, not exported.
- [ ] Implement; `VALIDATION_GATE_VERSION` stays "1".
- [ ] Run again — Expected: PASS, every earlier gate test too.

### Task 2: Contracts and option bars for past days

**Files:** Create `apps/api/src/virtual-book/check-options.ts`; Test `check-options.test.ts` beside it.

**Interfaces:**
- Produces: `lotSizeFor(expiry: number): number`; `weeklyExpiry(at: number, sessions: ReadonlySet<string>, minDaysToExpiry: number): number` (15:30 IST of the first expiry with `expiry > at + minDaysToExpiry × 1 day`, as `nearestOption` skips); `syntheticContract(spot: number, side: Side, at: number, settings: Pick<BookSettings, "strikeOffset" | "minDaysToExpiry">, sessions: ReadonlySet<string>): OptionContract` (ATM = nearest 50; CE ATM + 50 × offset, PE ATM − 50 × offset; symbol `SYN:NIFTY:<expiry date>:<strike><CE|PE>`); `syntheticOptionBars(contract: OptionContract, index: readonly Candle[], iv: number): Candle[]` (open at the bar's start, high/low/close at its end, via `optionPrice` + `yearsToExpiry`; a put's high from the index low, low from the index high).

- [ ] Tests: `lotSizeFor` 75 on 2025-12-30's close, 65 on 2026-01-06's; `weeklyExpiry` Monday 2026-12-07 10:00 → Tuesday 2026-12-08 15:30, Tuesday 2026-12-08 10:00 → 2026-12-15, a Tuesday missing from `sessions` → the Monday; `syntheticContract(25_812, "PE", …)` strike 25,750, CE 25,850; `syntheticOptionBars` for a put: `high` equals the price at the index low, prices positive, a higher index gives a lower put close.
- [ ] Run `npx vitest run src/virtual-book/check-options.test.ts` — Expected: FAIL (module missing).
- [ ] Implement. — [ ] Run — Expected: PASS.

### Task 3: The fold loop and the verdict

**Files:** Create `apps/api/src/virtual-book/check.ts`; Test `check.test.ts`.

**Interfaces:**
- Consumes: Task 1's `judgeOutOfSample`; Task 2's functions; `runBookDay`, `BookTrade`, `DEFAULT_BOOK_SETTINGS`; `backtestMetrics`, `completeMonths`, `planFolds`, `MIN_TRAINING_TRADES`.
- Produces:
  - `CHECK_GRID: BookSettings[]` (6, approved first, both sides traded).
  - `toPhase13Trades(trades: readonly BookTrade[], costs: { slippagePoints: number; chargesFactor: number }): Trade[]` — money trades with an exit only; `grossPnl = (exit − entry) × qty`; `charges = charges × factor`; `slippage = 2 × slippagePoints × qty`; `netPnl = gross − charges − slippage`.
  - `walkForwardBook(input: { sessions: readonly string[]; tradesFor: (variant: number, date: string) => readonly BookTrade[]; capital: number; slippagePoints: number }): CheckResult` — `CheckResult { folds: { train, test, chosen: number | null, trainExpectancy: (number | null)[] }[]; outOfSample: { normal, stressed, baseline }; bySide: { CE, PE }; verdict: ValidationVerdict; fingerprint: string }`. Stressed = slippage × 2, charges × 1.5.
  - `CheckSession { date: string; walk: { rows: BlindWalkRow[] }; day: Candle[]; earlier: Candle[] }` and `bookTradesFor(sessions: readonly CheckSession[], settings: BookSettings, iv: number): Map<string, BookTrade[]>` — premium basis, `chooseContract` = `syntheticContract`, `optionBars` = `syntheticOptionBars` of the contract over the day's index bars, `onTime` always true, opening balance chained from the last closing; a session whose `runBookDay` refuses is skipped and listed.
- [ ] Tests: cost arithmetic of `toPhase13Trades` (normal and stressed); with a fake `tradesFor`: the training winner is chosen; a variant best only in its test month is **not** chosen (lookahead mutant); no variant with 30 training trades → `chosen: null`, no test trades from that fold; two runs give the same fingerprint; the baseline is variant 0 on the same test months.
- [ ] Run `npx vitest run src/virtual-book/check.test.ts` — Expected: FAIL. — [ ] Implement. — [ ] Run — Expected: PASS; then `npx vitest run src/virtual-book/ src/backtest/` PASS.

### Task 4: The command, the run, the board

**Files:** Modify `apps/api/scripts/virtual-book.mts`, `docs/PLAN.md`, the design's status.

- [ ] `check --from=2025-09-30 --to=2026-12-07 [--iv=0.13] [--slippage=0.5] [--walk-cache=<file>] [--json]`: loads the sessions; reads each session's walk from the cache file (JSON lines) or computes it with `blindWalk` and appends it; prints the folds, the six criteria with values, CE / PE / both, the month table, the longest losing run, the worst day, the limits (design §5), the verdict and the fingerprint; then the same at IV 0.10 and 0.16.
- [ ] Refusal test still passes (`src/research-cli-refusals.test.ts`); `pnpm build`.
- [ ] Run it twice with the cache: the fingerprints match.
- [ ] PLAN.md: 17.13 (evidence: the run), 14.48 BLOCKED until a PASS or the operator's decision, 17.12 rewritten to design §7; `pnpm check:plan` passes.
