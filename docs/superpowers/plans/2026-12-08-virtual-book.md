# Virtual Book Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A ₹40,000 virtual book that, at every 5-minute close, takes the blind walk's
plans, keeps the ones the rule passes, buys them as options with Greeks levels, and
records every result — live, and over stored past days.

**Architecture:** Pure modules under `apps/api/src/virtual-book/` (settings, signal
check, grading, premium levels, money, the day engine, the report), a thin Mongo store,
and one CLI `apps/api/scripts/virtual-book.mts` with `day`, `live` and `report`. The
day engine takes a `BlindWalkResult` (17.10) as its plans and odds, so the blind part
is the walk's, already proven; live mode recomputes the whole day so far at each close
and replaces the day's records, so a restart loses nothing.

**Tech Stack:** TypeScript, vitest, MongoDB driver, `@neelkanth/core` (Greeks, chart
levels), `@neelkanth/broker` (`FyersHistoryProvider`, instrument master, `computeCharges`).

**Spec:** `docs/superpowers/specs/2026-12-08-virtual-book-design.md`

## Global Constraints

- Writes only `neelkanth_research` or a scratch `neelkanth_it_*`/`neelkanth_ci_*`; refuses any other name before connecting.
- Never calls an order API. Reads the FYERS token like `backfill-candles.mts` (`--token-db`, `--token-from-db`).
- Capital ₹40,000; risk ≤ ₹800 per trade including round-trip charges; one open money trade per side.
- Rule defaults: candle starts before 14:30; stop ≤ 1.5 ATR(14); Time Machine target-first ≥ 30% of replays; CPR filter on; room ≥ 1R on; trade side PE only; CE recorded.
- Strike one out of the money (`strikeOffset` 1), skipping expiries under 1 day away (`minDaysToExpiry` 1).
- Greeks levels: `P + Δ·d + ½Γ·d²`, d = index level − spot, rounded to the 0.05 tick; risk-free 6.5% (`RISK_FREE_RATE`).
- Exit: T2, the stop (stop first when one bar reaches both), else the close of the 15:15 candle. T1, T3 recorded; T3 watched after a T2 exit until the stop or 15:15.
- Charges: option rates — brokerage ₹20/order, STT 0.1% on sell, exchange 0.03503%, SEBI 0.0001%, GST 18%, stamp 0.003% on buy.
- Tests run with `pnpm --filter @neelkanth/api test -- <file>`; the CLI runs built code, `pnpm build` first.

## Review Focus

1. **A cycle that did not run on time** (machine asleep, fetch failed) must never become a money trade at a stale price → `onTime` gates money trades; test in Task 5.
2. **A plan reaching both stop and T2 in one bar** counts as the stop, and a bar opening past the stop fills at its open → Task 2 tests.
3. **The previous session missing from the research DB** (no backfill yet) must refuse the live run with the backfill command, not compute CPR from the wrong day → test of `priorSession` in Task 1, refusal in Task 7.
4. **An option with no readable IV or levels out of order** (deep OTM, stale premium) is recorded and skipped, never traded → Task 3 test.
5. **Restart mid-day** must not re-trade or double-count: the day's records are replaced from the recompute, and `firstStartedAt` is kept → Task 6 test of the replace keying.

---

### Task 1: Settings and the signal check

**Files:**
- Create: `apps/api/src/virtual-book/settings.ts`, `apps/api/src/virtual-book/signal.ts`
- Test: `apps/api/src/virtual-book/signal.test.ts`

**Interfaces:**
- Produces:
  - `type Side = "CE" | "PE"`
  - `interface BookSettings { tradeSides: readonly Side[]; lastCandle: string; maxStopAtr: number; minTargetOdds: number; cprFilter: boolean; roomFilter: boolean; minRoomR: number; capital: number; riskPerTrade: number; strikeOffset: number; minDaysToExpiry: number; exitCandle: string }`
  - `DEFAULT_BOOK_SETTINGS` = `{ tradeSides: ["PE"], lastCandle: "14:30", maxStopAtr: 1.5, minTargetOdds: 0.3, cprFilter: true, roomFilter: true, minRoomR: 1, capital: 40_000, riskPerTrade: 800, strikeOffset: 1, minDaysToExpiry: 1, exitCandle: "15:15" }`
  - `settingsFingerprint(s: BookSettings): string` — sha256 of `canonicalJson(s)`.
  - `priorSession(earlier: readonly Candle[], date: string): PriorSession | null` — high, low, close of the last IST date key before `date`; null if none.
  - `interface ChartReading { cpr: "BEYOND" | "INSIDE" | "WRONG_SIDE"; roomR: number; roomRWithoutDayExtreme: number }`
  - `chartReading(prev: PriorSession, today: readonly Candle[], side: Side, plan: PlanLevels): ChartReading`
  - `interface SignalCheck { early: boolean; tightStop: boolean; oddsOk: boolean; cprOk: boolean; roomOk: boolean; three: boolean; all: boolean }`
  - `checkSignal(input: { candle: string; atr: number; plan: PlanLevels; odds: { targetFirst: number; replays: number }; reading: ChartReading }, s: BookSettings): SignalCheck`

Levels for room (as `chart-check.mjs`): `pdh, pdl, pdc, pivot, r1, s1, bc, tc` from `dailyLevels(prev)`, `roundLevelsNear(entry, roundStepFor(entry), 3)`, the first hour's high and low once 12 bars are in (`sessionLevels`), and today's extreme toward the trade (CE the day's high, PE the day's low). `roomR` = the nearest such level strictly beyond the entry toward the target, in R (`Infinity` if none); `roomRWithoutDayExtreme` the same without today's extreme. CPR: CE entry > tc BEYOND, PE entry < bc BEYOND, between bc and tc INSIDE, else WRONG_SIDE.

- [ ] **Step 1: Write the failing tests** — prev `{ high: 26000, low: 25800, close: 25950 }` (pivot 25916.67, bc 25900, tc 25933.33, s1 25833.33); today three bars, lows ≥ 25845, last close 25850.
  - `"PE below the CPR reads BEYOND; above it WRONG_SIDE"`: plan `{entry: 25850, stop: 25870, target: 25810}` → `cpr === "BEYOND"`; entry 25950 → `"WRONG_SIDE"`.
  - `"room counts today's low, and is kept without it"`: day low 25845 → `roomR` ≈ 0.25 (5/20), `roomRWithoutDayExtreme` ≈ 0.8333 (s1 16.67/20), `toBeCloseTo(…, 4)`.
  - `"the three conditions and the filters"`: candle "14:25" early, "14:30" not; stop 30 with ATR 20 → tightStop true at 1.5, false at 31; odds 3000/10000 true, 2999 false; `three` needs all three; `all` also needs cprOk and roomOk; with `cprFilter: false` a WRONG_SIDE reading is ok.
  - `"priorSession takes the last date before, never the day"`: bars of 2026-12-04 and 2026-12-07 with date 2026-12-07 → the 12-04 high/low/close; no earlier date → null.
- [ ] **Step 2:** Run `pnpm --filter @neelkanth/api test -- src/virtual-book/signal.test.ts` — FAIL, module not found.
- [ ] **Step 3:** Implement `settings.ts` and `signal.ts` to the interfaces above.
- [ ] **Step 4:** Run the same command — PASS.
- [ ] **Step 5:** Kill two mutants by hand (swap `<` for `<=` in `early`; drop today's extreme from `roomR`) — each must fail a test; restore.

### Task 2: Grading on levels

**Files:**
- Create: `apps/api/src/virtual-book/grade.ts`
- Test: `apps/api/src/virtual-book/grade.test.ts`

**Interfaces:**
- Produces:
  - `interface Levels { dir: 1 | -1; entry: number; stop: number; t1: number; t2: number; t3: number }`
  - `interface Graded { kind: "T2" | "STOP" | "CLOSE" | "OPEN"; exitTs: number | null; exitPrice: number | null; gap: boolean; both: boolean; t1: boolean; t3: boolean }`
  - `gradeLevels(levels: Levels, after: readonly LevelBar[], lastTs: number): Graded` — `after` is the bars after the entry candle, ascending; bars past `lastTs` are ignored.

Rules: each bar, the stop first (dir 1 `low ≤ stop`, −1 `high ≥ stop`): STOP, filled at the open if it opened past the stop (`gap`), else at the stop; `both` when the same bar reached T2; T1 on that bar is not counted. Then T2 reached: kind T2, filled at the open if it opened past T2, else at T2; T1 true. Else T1 reached: t1 true. After a T2 exit keep scanning to `lastTs` for T3, stopping at the first bar that reaches the stop (stop first). No exit by `lastTs`: CLOSE at that bar's close when a bar at `lastTs` is present, else OPEN.

- [ ] **Step 1: Failing tests** (dir 1, entry 100, stop 90, t1 110, t2 120, t3 130):
  - `"target: T2 fills at the level, T1 on the way, T3 watched after"`: bars highs 111, 121, 131 → `{kind: "T2", exitPrice: 120, t1: true, t3: true}`.
  - `"one bar reaching both is the stop"`: bar low 89 high 121 → `{kind: "STOP", both: true, exitPrice: 90, t1: false}`.
  - `"a gap past the stop fills at the open"`: bar open 85 → `exitPrice: 85, gap: true`.
  - `"T3 watch ends at the stop"`: highs 121 then low 89 then high 131 → `t3: false`.
  - `"nothing by the 15:15 bar closes there; short of it stays open"`: → `CLOSE` at that bar's close; bars ending before `lastTs` → `OPEN`, `exitPrice: null`.
  - `"short levels mirror"`: dir −1, entry 100, stop 110, t2 80 → low 79 gives T2 at 80.
- [ ] **Step 2:** Run `…test -- src/virtual-book/grade.test.ts` — FAIL.
- [ ] **Step 3:** Implement `gradeLevels`.
- [ ] **Step 4:** Run — PASS. Mutant: check T2 before the stop — "one bar reaching both" must fail.

### Task 3: Premium levels and the option's terms

**Files:**
- Create: `apps/api/src/virtual-book/premium.ts`
- Test: `apps/api/src/virtual-book/premium.test.ts`

**Interfaces:**
- Produces:
  - `interface OptionContract { symbol: string; strike: number; expiry: number; optionType: Side; lotSize: number }`
  - `interface PremiumPlan { iv: number; delta: number; gamma: number; entry: number; stop: number; t1: number; t2: number; t3: number }`
  - `premiumPlan(contract: OptionContract, market: { spot: number; premium: number; at: number }, index: { stop: number; t1: number; t2: number; t3: number }): PremiumPlan | null` — via `greeksSnapshot`; null when no IV, a level under 0.05, or not `stop < entry < t1 < t2 < t3`.
  - `parseWeeklyOption(symbol: string, lotSize: number): OptionContract | null` — `NSE:NIFTY{YY}{M}{DD}{strike}{CE|PE}`, M in `1-9,O,N,D`, expiry 15:30 IST that day; anything else null.

- [ ] **Step 1: Failing tests:**
  - `"the 2026-12-07 12:55 PE: Greeks levels as the premium check found them"`: contract `parseWeeklyOption("NSE:NIFTY26D0825700PE", 65)` → `{strike: 25700, expiry: 1796724000000, optionType: "PE"}`; `premiumPlan` with spot 25763.8, premium 61.5, at = 2026-12-07 13:00 IST, index stop 25786.69, t2 25718.02 → `stop 53.2`, `t2 80.65`, `iv` ≈ 16.27 (`toBeCloseTo(…, 1)`).
  - `"a premium with no IV is refused"`: premium below intrinsic → null.
  - `"monthly and malformed symbols are not read"`: `NSE:NIFTY26DEC25700CE` → null.
- [ ] **Step 2–4:** Run (FAIL), implement, run (PASS).

### Task 4: Money — sizing and charges

**Files:**
- Create: `apps/api/src/virtual-book/money.ts`
- Test: `apps/api/src/virtual-book/money.test.ts`

**Interfaces:**
- Produces:
  - `BOOK_OPTION_CHARGES: ChargeConfig` — the Global Constraints rates (`brokeragePerOrder 20, brokeragePct 1, sttPct 0.001, exchangeTxnPct 0.0003503, sebiPct 0.000001, gstPct 0.18, stampPct 0.00003`). Its own copy: `OPTION_CHARGES` lives in uncommitted lab code.
  - `roundTripCharges(entry: number, exit: number, qty: number): number` — `computeCharges` BUY at entry plus SELL at exit.
  - `lotsFor(i: { entry: number; stop: number; lotSize: number; riskBudget: number; cash: number }): { lots: number; reason: null | "RISK_OVER_BUDGET" | "NO_CASH" }` — the most lots n ≥ 1 with `n·lot·(entry−stop) + roundTripCharges(entry, stop, n·lot) ≤ riskBudget` and `n·lot·entry + buy charges ≤ cash`; 0 lots with the reason the first lot fails.
  - `netPnl(entry: number, exit: number, qty: number): number` — `(exit − entry)·qty − roundTripCharges`.

- [ ] **Step 1: Failing tests:** entry 100, stop 90, lot 65, budget 800 → 1 lot; entry 100, stop 88 → `RISK_OVER_BUDGET` (780 + charges > 800); entry 20, stop 17 → 3 lots; cash 5000 with entry 100 → `NO_CASH`; `roundTripCharges(100, 120, 65)` ≈ 58–60 (`toBeGreaterThan(55)` and `toBeLessThan(62)`).
- [ ] **Step 2–4:** Run (FAIL), implement, run (PASS).

### Task 5: The day engine

**Files:**
- Create: `apps/api/src/virtual-book/day.ts`
- Test: `apps/api/src/virtual-book/day.test.ts`

**Interfaces:**
- Consumes: Tasks 1–4; `BlindWalkResult`, `BlindWalkRow`, `PlanLevels` from `../odds/blind-walk.js`.
- Produces:
  - `interface BookSignal { date: string; candle: string; time: string; side: Side; entry: number; stop: number; t1: number; t2: number; t3: number; atr: number; odds: { targetFirst: number; replays: number; verdict: string }; reading: ChartReading; check: SignalCheck; onTime: boolean; contract: string | null; premium: PremiumPlan | null; skip: null | "NO_CONTRACT" | "NO_PREMIUM_BAR" | "NO_LEVELS"; indexGrade: Graded }`
  - `interface BookTrade { book: "MONEY" | "SHADOW"; basis: "PREMIUM" | "INDEX"; date: string; candle: string; side: Side; filtersPass: boolean; contract: string | null; lots: number; qty: number; entry: number; stop: number; t1: number; t2: number; t3: number; grade: Graded; grossR: number | null; charges: number | null; pnl: number | null; balanceAfter: number | null; sizing: null | "RISK_OVER_BUDGET" | "NO_CASH" }`
  - `interface BookDayInput { date: string; walk: BlindWalkResult; day: readonly Candle[]; earlier: readonly Candle[]; basis: "PREMIUM" | "INDEX"; chooseContract: (spot: number, side: Side, at: number) => OptionContract | null; optionBars: (symbol: string) => readonly Candle[]; onTime: (candle: string) => boolean; settings: BookSettings; openingBalance: number }`
  - `interface BookDayResult { signals: BookSignal[]; trades: BookTrade[]; closingBalance: number }`
  - `runBookDay(input: BookDayInput): BookDayResult`

Per walk row and side: T1 = entry ± R, T3 = entry ± 3R (R = |entry − stop|, to the paisa), T2 the walk's target. `priorSession` null → throw `OddsRefusal("no session before … in the research data: backfill it first")`. Index grade always (`gradeLevels` on the day's bars after the row, `lastTs` the 15:15 bar). For `check.three` in PREMIUM: contract from `chooseContract(row.close, side, candleCloseTs)`, entry premium the contract's bar at the candle's ts, levels from `premiumPlan`; graded on the contract's bars after it. A SHADOW trade (1 lot) for every `check.three` signal with levels. A MONEY trade when `check.all`, the side is in `tradeSides`, `onTime(candle)`, and the side's last money trade exited at a bar no later than this candle (its `exitTs ≤` this candle's ts; an OPEN one keeps the side busy). Cash = balance realised by trades exited by this candle, less the other side's open entry cost. INDEX basis: money trades in R only (`lots 1`, `pnl null`). `grossR` = (exit − entry)/(entry − stop) on the trade's basis, signed for a short index trade.

- [ ] **Step 1: Failing tests** — a 75-bar synthetic falling day built in the test (helpers like `odds/test-support.ts`), a hand-made `BlindWalkResult` with three PE rows passing all checks at bars 5, 6 and 20, a stub `chooseContract` and option bars that mirror the index:
  - `"one money trade per side: the second signal while the first is open is shadow only"`.
  - `"a side frees at the candle its trade exits in"`: first trade stopped at bar 18 → the bar-20 signal is a money trade.
  - `"a candle not decided on time is never a money trade, but is shadowed"`: `onTime` false for bar 5 → no money trade at 05, shadow present.
  - `"the balance moves by net P&L, charges included"`: closingBalance = 40000 + Σ netPnl of money trades.
  - `"CE is recorded, not traded, by default"`: a passing CE row → SHADOW only.
  - `"no prior session refuses"`.
  - `"INDEX basis grades on the index and keeps no rupees"`.
- [ ] **Step 2–4:** Run (FAIL), implement, run (PASS). Mutant: let a money trade open while the side is busy → the first test must fail.

### Task 6: The report and the store

**Files:**
- Create: `apps/api/src/virtual-book/report.ts`, `apps/api/src/virtual-book/store.ts`
- Test: `apps/api/src/virtual-book/report.test.ts`

**Interfaces:**
- Produces:
  - `interface BookTableRow { book: "MONEY" | "SHADOW"; side: Side; filters: "ALL" | "PASS" | "FAIL"; trades: number; t1: number; t2: number; t3: number; stop: number; close: number; open: number; avgR: number | null; pnl: number | null }` — counts, the caller prints shares.
  - `bookTable(trades: readonly BookTrade[]): BookTableRow[]` — MONEY by side; SHADOW by side × ALL/PASS/FAIL.
  - `BOOK_COLLECTIONS = { signals: "virtual_book_signals", trades: "virtual_book_trades", days: "virtual_book_days" }`
  - `openingBalance(db: Db, date: string, capital: number): Promise<number>` — the latest day before `date`'s `closingBalance`, else `capital`.
  - `markOnTime(db: Db, date: string, candle: string, now: number): Promise<{ firstStartedAt: number; onTime: string[] }>` — `$setOnInsert` `firstStartedAt`, `$addToSet` the candle.
  - `saveDay(db: Db, date: string, result: BookDayResult, settings: BookSettings): Promise<void>` — deletes then inserts the date's signals and trades (keyed by `date`), upserts the day doc `{date, settings, fingerprint, closingBalance, trades, savedAt}`; never touches another date.
  - `loadBook(db: Db, from?: string, to?: string): Promise<{ trades: BookTrade[]; days: Document[] }>`

- [ ] **Step 1: Failing test** `report.test.ts`: four trades (two shadow PE one passing filters, one money PE T2, one shadow CE STOP) → MONEY PE `{trades: 1, t2: 1}`, SHADOW PE ALL 2 / PASS 1 / FAIL 1, SHADOW CE `{stop: 1}`; avgR the mean of `grossR`.
- [ ] **Step 2–4:** Run (FAIL), implement `report.ts`, run (PASS). `store.ts` is thin driver calls, exercised by Task 8's live run.

### Task 7: The CLI

**Files:**
- Create: `apps/api/scripts/virtual-book.mts`
- Modify: `apps/api/src/research-cli-refusals.test.ts` (a `virtual-book.mts` block like the blind walk's, three tests)

`virtual-book.mts <day|live|report>`, flags as `blind-walk.mts` plus `--from --to --basis=index|premium --json --token-db --token-from-db --dns` and one flag per `BookSettings` field. Guard: the same `RESEARCH` regex, message ``refusing "<db>": the virtual book reads and writes only neelkanth_research or a scratch neelkanth_it_*/neelkanth_ci_* database``.
- `day`: per date, `loadCandlesBefore` + the day's research bars → `blindWalk` → `runBookDay` (`onTime` always true); PREMIUM picks the contract from the day's stored `NSE:NIFTY…CE/PE` symbols via `parseWeeklyOption`, the strike `strikeOffset` × 50 out of the money of the ATM (nearest 50), the nearest expiry at least `minDaysToExpiry` away. Prints per-day money trades and the `bookTable`; keeps nothing.
- `live`: refuses unless today is a trading day and `priorSession` finds the previous trading day in the research data (else prints the backfill command). Loads the instrument master once; `chooseContract` = `master.nearestOption("NIFTY", spot, side, at, strikeOffset, minDaysToExpiry)`. Each cycle at a 5-minute close + 65 s: fetch today's index 5m bars and every contract touched so far (`FyersHistoryProvider`, own `RateLimiter`), `closedBars(…, now)`, `markOnTime` for the candle just closed, `blindWalk` over the closed bars, `runBookDay` with `onTime` from the day doc and `openingBalance`, `saveDay`, print the new signals and money trades. A failed fetch prints and skips the cycle (that candle is not on time). Stops after the 15:25 bar's cycle.
- `report`: `loadBook` → the balance by day and the `bookTable` with shares.

- [ ] **Step 1:** Add the three refusal tests; run `…test -- src/research-cli-refusals.test.ts` — the new ones FAIL (script missing).
- [ ] **Step 2:** Write the script; `pnpm build`; run the refusal tests — PASS.
- [ ] **Step 3:** Run `pnpm --filter @neelkanth/api typecheck` and `pnpm --filter @neelkanth/api lint` — clean.

### Task 8: Acceptance and the board

**Files:**
- Modify: `docs/PLAN.md` (Phase 17 table: row 17.11 IN PROGRESS → COMPLETE with evidence once item 4 is done; row 17.12 READY, the book's dashboard page)

- [ ] **Step 1:** `virtual-book.mts day --date=2026-12-07 --basis=premium` — 74 candles; the shadow trades' entries and Greeks stops/targets equal the 2026-12-07 premium check's for the same candles and strikes.
- [ ] **Step 2:** `day --date=2026-11-23 --basis=premium` (if the stored options allow; else index) and `--basis=index` over 2025-09-30..2026-12-07 in the background; compare the money PE trades per period with a scratch one-at-a-time count using the same exit rule.
- [ ] **Step 3:** The whole API suite: `pnpm --filter @neelkanth/api test` — note any skipped integration suites by name.
- [ ] **Step 4:** One live session, `live` from before 09:15 to 15:30; `report` read with the operator. Then 17.11 COMPLETE with evidence, `pnpm check:plan`.
