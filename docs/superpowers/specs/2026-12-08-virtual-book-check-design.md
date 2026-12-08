# The virtual book: the Phase 13 check, then paper, then its own dashboard

Status: **approved by the operator 2026-12-08** ("yes approved, go build the check"), with CE and PE both traded. **Run 2026-12-08: FAIL, five of six criteria** (PLAN.md 17.13).
Builds on: the virtual book (PLAN.md 17.11,
`docs/superpowers/specs/2026-12-08-virtual-book-design.md`).

## 1. Intent

The operator wants the virtual book to become the 17th strategy and to be
tested for real before production: paper orders against the real market,
decided within 30–60 seconds of a candle's close, running without the
operator's PC or a Claude session, and watched from a phone. In the
operator's words, it is **separate in everything**: "16 work separately and
this one works separately"; "its own signals like the current live work, its
own charts, and inside the charts its own symbols, lines, boxes … everything
shown".

The order, decided by the operator 2026-12-08: **check first, then paper.**
Only a candidate that passes the Phase 13 gate is eligible for paper
(Phase 13 D6, as with the golden cross, 14.47). Production (15.24) needs that
pass anyway.

So this is three pieces, in order. Only the first is designed here in full.

1. **The check** (this design): the book run over the stored months and
   judged by the Phase 13 gate.
2. **The paper strategy**: opens only on a PASS, or on the operator's explicit
   decision to paper a failed candidate. Requirements are kept in §6 so they
   are not lost; it gets its own design when it opens.
3. **Its dashboard**: likewise, §7.

## 2. Goals, non-goals, anti-goals

**Goals.** A PASS or FAIL on each of the gate's six criteria, with its value,
on months the rule's choices did not see; the book's own tested code doing the
trading (`runBookDay`, `premiumPlan`, `gradeLevels`, `lotsFor`, the charges),
not a re-implementation; deterministic, so a second run gives the same
fingerprint.

**Non-goals.** No change to the trading system, its strategies, its paper
capital or its risk limits. Nothing is enabled, placed or promoted. No new
gate: the Phase 13 gate, version 1, unchanged.

**Anti-goals.** A PASS the data cannot support: premiums made to look real, a
threshold moved after seeing the result, or a filter chosen on the test months
reported as unseen. Each limit in §5 is printed with the verdict, every time.

## 3. Approaches (the operator chose A, 2026-12-08)

- **A. A lab check (chosen).** The book's own code over the 14 stored months,
  walked forward month by month, the gate's six tests applied to the test
  months. About a day; the golden cross's precedent (14.45). Answers the
  question before anything is built for paper.
- **B. The official pipeline.** The book rebuilt first as a registered
  strategy, so `validation.mts` can declare, walk forward and judge it. Paper
  needs that strategy anyway, but it front-loads days of building before the
  answer is known. Not chosen.

## 4. The check, as decided

**Data.** NIFTY 5-minute bars in `neelkanth_research`, 2025-09-30 to
2026-12-07 (290 sessions; the two Diwali evening sessions are skipped, as the
book already does).

**The plans and odds.** The blind walk at every 5-minute close, exactly as the
book runs it (pool of 60 earlier sessions, 10,000 replays, seed 0, window ±1).
It is the slow part (about 20 s a session) and does not depend on the
settings being chosen, so it is **computed once per session and reused** by
every variant.

**The option and its price.** The book's own contract choice (one strike out
of the money; next week's expiry when today's is within a day). FYERS keeps no
history for expired options, so the premium is **priced by Black-Scholes from
the index at each bar** — the golden cross's method — at a fixed IV, giving the
option's 5-minute bars. Expiry is the Tuesday of the week (NSE's weekly NIFTY
expiry over the whole window), a holiday moving it to the day before. A bar's option high and low come from
the index's low and high for a put (high and low for a call), priced at that
bar's time to expiry with the repository's own Greeks code. Then
the book's own `premiumPlan` (Greeks levels), `gradeLevels` (stop first, gap
fills, out at 15:20) and `lotsFor` (₹1,000 at the stop, charges included).

**Money.** The book's own ₹40,000, ₹1,000 risk, one open per side, the 2-loss
daily stop, and **both sides traded — CE (bullish) and PE (bearish)**: the
operator's settings of 2026-12-08 ("not PE only, both CE and PE"). Every
result is shown for CE, PE and the two together. On the 290-day index run CE
with both filters averaged −0.01 R a trade (2,336 trades) and PE +0.25 R, so
CE is expected to pull the result down; the check measures it on premiums.
Costs: the book's option charges, and **0.5 point of slippage per fill**
(normal); stressed is the gate's own: slippage ×2 and charges ×1.5.

**Walk-forward.** Phase 13's own scheme: rolling folds of three complete
months' training and one month's test — training from Oct–Dec 2025, test months
January to November 2026 (11). In each fold a grid of 6 variants around the
approved rule is run on the training months, and the one with the highest
training expectancy among those with at least 30 trades is run on the test
month (ties: the approved one). The grid: the Time Machine's minimum
target-first share {25%, 30%, 35%} × the stop's maximum {1.25, 1.5} ATR.
Everything else stays as approved. **The baseline** is the approved settings
on the same test months.

**The verdict.** The test months pooled, turned into Phase 13 metrics
(`backtestMetrics`, capital ₹40,000) and judged by Phase 13's own `judge`
(gate version 1):

| Criterion           | To pass                                              |
| ------------------- | ---------------------------------------------------- |
| trades              | ≥ 30                                                 |
| expectancy          | > 0, one-sided p < 0.05                              |
| profit factor       | > 1.1                                                |
| maximum drawdown    | ≤ 10% of capital (₹4,000 on ₹40,000)                 |
| stressed expectancy | > 0 with slippage ×2 and charges ×1.5                |
| against baseline    | expectancy ≥ the approved settings', same test months |

Printed beside it, not part of the verdict: each fold's choice, the month by
month table, the longest losing run, the worst day, and the result at IV
10% and 16% beside 13%.

**Where it lives.** `apps/api/src/virtual-book/check.ts` (the folds, the
synthetic option bars, the conversion to Phase 13 Trades) with its tests, and
a `check` command on `scripts/virtual-book.mts`. It reads only, refuses any
database but research or scratch (the existing guard), and prints a
fingerprint; run twice, the fingerprints match.

**What happens next.** PASS: the paper strategy (§6) opens. FAIL: the book
stays where it is (the PC run, recorded only), and paper opens only if the
operator explicitly decides to paper a failed candidate, as Phase 13 D6 and
14.47 say.

## 5. The limits, printed with every verdict

1. **Premiums are modelled, not real.** No expired option history exists;
   a fixed IV ignores IV moves and the bid/ask spread. The paper run is where
   real premiums are met.
2. **The months are not fully unseen.** The two chart filters and the 2-loss
   stop were chosen after looking at these same months (the 249-session test,
   the 290-day run). The walk-forward only re-chooses the two thresholds in
   the grid. The true unseen test is paper.
3. **Lot size.** NSE changed NIFTY's lot from 75 to 65 at the turn of 2026;
   the check uses each date's lot, to be confirmed against NSE's circular
   before the run.
4. **Expected weak point: drawdown.** The 290-day run on the index dipped 9 R
   even with the 2-loss stop; at ₹1,000 a trade that is about ₹9,000 against
   the ₹4,000 the gate allows. The check measures it on premiums; a FAIL on
   drawdown alone is likely and will be shown as such.

## 6. Kept for piece 2: the paper strategy (opens on PASS)

The operator's requirements, recorded now; their design comes when this opens.

- The 17th strategy, **separate from the other 16 in everything**, trading
  CE and PE: its own ₹40,000, ₹1,000 risk, one lot, one open per side, its own 2-loss stop; not
  in the 16's shared ₹20,000 (14.33) and not under their 3-loss guard (14.42).
  Its own P&L.
- Runs in the trading process on Render, so it needs neither the operator's
  PC nor a session. Its orders go Signal → Risk Engine (with the book's own
  limits; rule 2) → the paper broker, filled at the real market. The kill
  switch and PAUSE stop it too (one panic button) — Claude's proposal,
  the operator to confirm.
- Decides within 30–60 s of a close, target a few seconds: the candle is known
  from the live feed the moment it closes (today's PC run waits 65 s for
  FYERS's history). The odds come from the research service (D16: never
  computed in the trading process), which must first be deployed (17.9).
- Replayable, so each paper session can be parity-checked (14.5, 14.7).

## 7. Kept for piece 3: its own dashboard

- Its own pages, like the 16's but apart from them: **its signals** (every
  candle's CE and PE plan, the three conditions and two filters passed or not,
  bought or why not, including "day stopped"), **its trades and positions**,
  its balance and P&L, the T1 / T2 / T3 table for CE and PE, money and shadow.
- **Its own charts**: NIFTY 5-minute and the option bought, with everything
  the book uses drawn on them — entry, stop, T1, T2, T3 lines; the CPR band;
  previous day's high, low and close; pivot, R1, S1; the round hundreds; the
  initial balance box; the day's extreme; each signal marked on its candle
  with its outcome; the room to the target.
- Reachable from the phone through the deployed dashboard.

## 8. Board

To add to PLAN.md on approval:

- **17.13** The virtual book's Phase 13 check (this design, §4), READY.
- **14.48** The virtual book as a separate paper strategy (§6), BLOCKED until
  17.13 passes or the operator decides to paper a failed candidate.
- **17.12** rewritten to §7, depending on 14.48.

**One task at a time.** 17.11 is IN PROGRESS, waiting only on calendar time
(tomorrow's live session); 17.13 runs meanwhile, as the track rule allows
while a task waits on calendar time. The main line's open tasks (14.22, and
14.7's five live sessions) are untouched; the operator has put this ahead of
them.
