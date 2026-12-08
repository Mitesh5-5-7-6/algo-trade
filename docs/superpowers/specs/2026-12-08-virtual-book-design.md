# The virtual book — Time Machine + Greeks, its own ₹40,000

Status: approved by the operator 2026-12-08 ("yes filters on, book first, approved go build").
PLAN.md task: 17.11 (proposed; a Phase 17 track task, see "Plan order" at the end).

## 1. What it is and why

The operator asked (2026-12-07/08) for one more strategy beside the sixteen paper
strategies: the blind walk's plan at every 5-minute close, bought as an option only
when the Time Machine favours it, with the stop and targets carried onto the premium
by the Greeks. It keeps its own ₹40,000, apart from the sixteen and never touching
them.

Why: the blind walk showed what one day did; the 249-session check showed the PE
side holds a small edge under three conditions and the CE side does not. A book that
runs forward, candle by candle, on prices nobody has seen yet, is the honest test of
that edge — and it is what the operator wants to watch.

## 2. Decided by the operator

- **Approach A**: a separate virtual book, not a seventeenth paper strategy.
- **Option 1**: the rule is a setting that can be changed. It starts on the **PE side**
  with the three conditions that held on 249 unseen sessions:
  1. the candle starts before 14:30,
  2. the stop is no more than 1.5 ATR(14) from the entry,
  3. the Time Machine gives the target first in at least 30% of its replays.
     The CE side is **recorded, not traded**, for comparison.
- **T2 is the final target.** T1 and T3 are recorded.
- **Sizing (c)**: the money book holds **one open trade per side at a time** and risks
  **at most ₹1,000 (2.5% of ₹40,000) per trade**, usually one lot (₹800 at first; the operator raised it 2026-12-08 after the first live cycles showed one lot of next week's contract risking ₹697–1,159 on PE). Beside it, a **shadow
  record** keeps every signal the rule passed — the "no limit, any number of trades"
  result — without moving the ₹40,000.
- A table of T1 / T2 / T3 hits for the CE and PE sides.

## 3. The chart filters — decided: on from day one

The operator decided 2026-12-08: **both filters are on in the money book from day one.**

The 2026-12-08 chart check found two filters that improve the PE rule on all three
periods of the 290 stored sessions, each scored apart:

- **CPR**: NIFTY is not above the day's CPR (the central pivot range from yesterday's
  high, low and close) when the PE plan is set.
- **Room to fall**: no level within 1R below the entry — yesterday's high, low and
  close, pivot, R1, S1, the CPR's edges, round 100s, the first hour's high and low,
  today's low.

One trade at a time, on index R, before charges (about 0.09R a trade):

| PE rule              | 2025-09-30 .. 2026-03-31 | 2026-04-01 .. 2026-10-06 | 2026-10-07 .. 2026-12-07 |
| -------------------- | ------------------------ | ------------------------ | ------------------------ |
| the three conditions | 682 trades, +0.06R       | 800 trades, +0.09R       | 304 trades, −0.04R       |
| + CPR + room to fall | 205 trades, +0.27R       | 293 trades, +0.19R       | 54 trades, +0.29R        |

The CE side with the same filters: +0.06R, −0.04R, +0.13R — no edge.

The caution: the two filters were chosen after looking at all 290 sessions, so no
stored session is unseen for this choice. Only the days ahead can test them.

**Why on:** without them the PE rule earns about what the charges take. Every signal of the three conditions alone is still kept
in the shadow record, tagged with both filters, so the report shows both books
forward and the setting can be switched off with nothing lost.

## 4. Goals, non-goals, anti-goals

Goals

- At every 5-minute close of the session, set the CE and PE plans from the bars so far
  only, ask the Time Machine, apply the rule, and record every result.
- Trade the passing PE signals in a ₹40,000 money book on real option premiums, with
  Greeks levels, charges included.
- Report the T1 / T2 / T3 table, the money book's balance, and the shadow record —
  with and without each filter, CE beside PE.
- Run the same engine over a past day from stored bars, so the book can be checked
  before it runs forward.

Non-goals

- No order is ever sent, to any broker, paper or live. No broker order API is called.
- Not one of the sixteen paper strategies; not run by the paper engine; not in the
  paper database; not through the Risk Engine (it places no orders).
- No dashboard page in this task (proposed as 17.12, below).
- No daily loss stop, no trailing stop, no partial exits.

Anti-goals — it fails, even if it runs, if:

- a plan, a filter or an odds number used anything after its candle's close;
- it writes anywhere but `neelkanth_research` (or a scratch `neelkanth_it_*`/`neelkanth_ci_*`);
- the money book's figures and the shadow record's can be confused for each other;
- a missed candle (a failed fetch) silently turns into a trade or a gap no one sees.

## 5. Approaches considered

| Approach                                | What it is                                                  | Why not / why                                                                                                                  |
| --------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **A. A separate virtual book (chosen)** | A research CLI with its own ledger in the research database | Keeps the sixteen untouched; the research database is where Time Machine work already lives; no order path                     |
| B. A seventeenth paper strategy         | A strategy in the paper engine                              | A strategy's `analyze()` must be pure and synchronous (no Time Machine call), and only a Phase 13 PASS may paper-trade (14.47) |
| C. Only a one-off study                 | Re-run the scripts by hand each day                         | Nothing forward, nothing kept; the operator asked for a book                                                                   |

## 6. How it works

### 6.1 Each 5-minute close (live)

1. Ten seconds after the close, fetch today's NIFTY 5-minute bars from FYERS
   (`FyersHistoryProvider`); `closedBars` drops a bar still forming.
2. `plansAt(earlier, today, DEFAULT_BLIND_WALK_RULE)` sets the CE and PE plans:
   entry at the close, stop beyond the swing of the day's last 3 candles and never
   nearer than 1 ATR(14), T2 at 2R. T1 = 1R, T3 = 3R from the same entry and stop.
3. `runSetupOdds` asks the Time Machine of each plan, the blind walk's settings
   (10,000 replays, seed 0, window ±1), the pool being full sessions before today
   from `neelkanth_research`, loaded once at start.
4. The rule's conditions and both chart filters are worked out for each plan and kept
   on the record, passed or not.
5. For a passing plan, the contract is `nearestOption("NIFTY", close, side, now, 1, 1)`:
   one strike out of the money (CE ATM+50, PE ATM−50), skipping an expiry under a day
   away — so on an expiry Tuesday, next week's.
6. The entry premium is the option's close on the same candle. Greeks
   (`impliedVolatility`, `optionGreeks`, risk-free 6.5%) carry the index's stop,
   T1, T2 and T3 onto the premium: P + Δ·d + ½Γ·d², to the 0.05 tick. A plan whose
   premium levels are not tradeable (a level at or under 0.05, or not in order) is
   recorded and skipped.
7. **Shadow record**: every passing plan is a one-lot shadow trade.
8. **Money book**: taken only if that side has no open trade, the side is set to
   trade (PE at the start), the risk fits and the cash covers it:
   lots = floor(₹1,000 ÷ (premium risk per lot + round-trip charges)); zero lots is
   "skipped: risk over ₹1,000"; premium × 65 × lots must fit the free balance.
   **Daily stop (operator 2026-12-08, from 2026-12-10):** once two money trades
   have closed at a loss that day (rupees after charges; R on the index basis),
   the book buys nothing more that day: "skipped: day stopped". A loss counts
   from the candle its trade exits in, never before. The shadow is unaffected.
   On 290 stored sessions (index R) it kept the total (+143.6 R against
   +135.8 R) and cut the worst dip from 15.7 R to 9 R; better in every period.
   Setting `maxLossesPerDay` (0: none); 9 Dec 2026 ran without it, as approved.
9. Open trades (both records) are checked on the option's own 5-minute bars:
   stop first if a bar reaches both, then T2 → exit. T1 is noted on the way. After a
   T2 exit the trade is still watched for T3, until its stop or 15:20, without
   moving money. Anything open at 15:20 exits at the option's price then: the close
   of the 15:15 candle.
10. Charges are `OPTION_CHARGES` (the option rates, not the equity defaults).

### 6.2 A past day

The same engine over stored bars, plan by plan exactly as live. Premiums need the
option's stored 5-minute bars; FYERS serves an option only while it is listed, so for
most past days only the index side can run. The past-day check is therefore on index
R, with premiums wherever stored option bars exist (2026-12-07 has them).

### 6.3 Records (in `neelkanth_research`)

- `virtual_book_signals` — every plan of every candle: side, candle, levels, odds,
  each condition and filter, passed or not, the nearest level below (PE) or above (CE)
  both with and without the day's own low (high) — on a falling day the day's low sits
  under the entry and the room-to-fall filter skips the trade (2026-11-23: the three
  conditions alone had 27 targets and 12 stops, the filters kept 2) — and the shadow outcome (T1/T2/T3, stop,
  neither; premium and index).
- `virtual_book_trades` — the money book's trades: contract, lots, entry and exit
  premiums and times, charges, P&L, balance after.
- `virtual_book_days` — one per session: the settings that ran (with a fingerprint),
  the opening and closing balance, missed candles.

The balance carries from day to day, starting at ₹40,000.

### 6.4 The CLI

`apps/api/scripts/virtual-book.mts`:

- `live` — runs from start until 15:30, then stops. Candles that closed before it
  started are recorded as `late` in the shadow record and never traded.
- `day --date=YYYY-MM-DD` — a past day from stored bars.
- `report [--from --to]` — the money book (balance, trades, win rate, P&L after
  charges) and the T1 / T2 / T3 table: CE and PE, shadow and money book, with and
  without each filter.

It refuses any database but research or scratch before connecting (like the blind
walk). The FYERS token is read where the dashboard stores it, like the backfill
(`--token-db`), with its own rate limiter. `--dns=1.1.1.1` as the other research CLIs.

Settings are flags with the defaults above: sides to trade, the last candle time,
the ATR limit, the odds floor, each filter on or off, capital, risk per trade.

## 7. Calls made here (the operator can overrule any)

- Exits trigger on the **option's own premium levels**, as a stop order on the
  option would; the index outcome is recorded beside it.
- No slippage is modelled; charges are.
- A failed fetch marks that candle `missed` in the day record; open trades are
  judged on the next fetch's bars, which cover the gap.
- The dashboard page is a separate task (17.12); the report prints in the terminal,
  and a page can be published from its numbers.

## 8. Left to the builder

- How the engine is split into pure, tested steps (one candle in, actions out).
- The record shapes beyond the fields named above, and their indexes.
- Pool loading and caching for a whole session.

## 9. Acceptance

1. Tests first: plan, conditions, filters, Greeks levels, sizing, one-per-side,
   stop-first, the T3 watch, the 15:20 exit, `late` and `missed` candles —
   each with a mutant killed.
2. `day` on 2026-12-07 reproduces the blind walk's 74 candles and 148 plans, and its
   premiums match the 2026-12-07 Greeks check.
3. `day` over the 290 stored sessions, on index R, reproduces the one-trade-at-a-time
   figures in §3 from the engine itself.
4. One live session run end to end, its report read with the operator.
5. The refusal test for the new CLI added to `research-cli-refusals.test.ts`.

## 10. Plan order

PLAN.md's main line has 14.22 READY ("signal review"), and §4 gives the main line
priority. 14.7 waits on live sessions and 14.47 is blocked. The operator asked for
this book directly, as for 17.10. The operator decided 2026-12-08: the book goes first.
