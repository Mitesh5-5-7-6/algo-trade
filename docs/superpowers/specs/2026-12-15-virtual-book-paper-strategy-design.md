# The virtual book as a paper strategy on Render — design (PLAN.md 14.48)

**Status:** APPROVED by the operator 2026-12-15, with the answers to §7:
D2 its own risk envelope; D4 the research service moved to an instance that
does not sleep (the operator's step) before the book goes on; D3 **the book's
own rule buys first**, the confluence decided and recorded beside it on every
candle, switched to only if 17.17's run on the stored year favours it
**Date:** 2026-12-15
**Requested:** operator 2026-12-14/15 — "deploy virtual book in live"; asked which
live, chose **a paper strategy on Render** and **the confluence decision (17.17)
deciding the buys**.
**Requirements carried from:** [2026-12-08-virtual-book-check-design.md §6](2026-12-08-virtual-book-check-design.md)

---

## 1. Intent

The virtual book today runs on the operator's PC (`virtual-book.mts live`): it
waits 65 s after each 5-minute close for FYERS's history, walks the day blind,
asks the Time Machine, decides, and keeps a ₹40,000 record in the research
database. It places no order and stops when the PC does.

This design moves the decision into the trading process on Render as the 17th
strategy: decided within seconds of the close from the live feed, ordered
**Signal → Risk Engine → paper broker**, filled at the real market, exited by the
Exit Engine, recorded as Trades — with no PC and no session needed.

**Paper only.** It failed its Phase 13 check (17.13: five of six criteria;
CE PF 0.65, PE PF 1.31). Papering a failed candidate is the operator's explicit
decision (14.48, 2026-12-08). Real money stays behind Phase 14's paper
acceptance, Phase 15's promotion and a separate explicit approval.

## 2. What exists, and the four gaps

| Piece | Exists | Gap |
| --- | --- | --- |
| Plans at each close (entry, swing/ATR stop, 2R target) | `plansAt` in `apps/api/src/odds/blind-walk.ts` — pure | lives in `apps/api`; a strategy cannot import it |
| The rule, the CPR/room filters, the confluence | `signal.ts`, `confluence.ts` in `apps/api/src/virtual-book/` — pure | the same |
| Odds | the research service's `POST /odds`; the trading process already asks it for trade cards (`researchOddsClient`) | the strategy runner has no way to ask before `analyze` |
| Contract, Greeks levels | `premium.ts` (book), `card-greeks.ts` (cards) | a verdict carries only a price or a % of premium |
| Its own money | the Risk Engine's per-strategy override | an override may only be **stricter** than the global limits, and the loss guards are account-wide (`resolve-limits.ts`) |
| Exits at T2, stop, 15:20 | Exit Engine: stop, target, `TIME_EXIT` via `exitRules` | none — **wrong, found when built; see D5, as built** |
| Kill switch, PAUSE | account-wide | none — they stop it too |

## 3. Decisions proposed

### D1. How it runs: a strategy that declares it needs odds (recommended)

`analyze()` is pure and synchronous by contract; the odds are a network call.
The runner already fetches what a strategy declares before `analyze` —
`requiresOptionChain` → `readOptionChain`. The same pattern:

- The contract gains `requiresSetupOdds?(params)` and a pure
  `oddsPlans?(context, state)` returning the candle's CE and PE plans.
- The runner, for such a strategy, asks the research service for both plans'
  odds (one bounded request each, the existing client), puts them in the
  context, then calls `analyze` — still pure.
- No answer within the bound (30 s) → **no entry on that candle**, recorded as a
  HOLD with the reason. Fail-closed; never a guessed number.

Rejected: a separate "book engine" emitting its own signals beside the runner —
a second strategy framework (PLAN.md §24).

The pure functions it needs — `plansAt`, `checkSignal`, `chartReading`,
`confluenceOf` — move from `apps/api` into `packages/strategies` (or core);
`apps/api` then imports them from there, so the PC run and the paper strategy
decide by **one** implementation. This is a move, not a rewrite: the existing
tests move with them and must pass unchanged.

### D2. Its own money: a second risk envelope — **conflicts with a standing rule**

The operator asked for its own ₹40,000, ₹1,000 risk a trade, one lot, one open
per side and its own 2-loss stop, **not** inside the 16's ₹20,000 (14.33) and
**not** under their 3-loss guard (14.42).

The Risk Engine's rule (plan/14 §4, `resolve-limits.ts`) is that a strategy's
override may only be **stricter** than the global limits, and the loss guards
are account-wide. A separate ₹40,000 is not stricter than ₹20,000 — it is a
second envelope. The two cannot both hold, so this design does not choose
silently:

- **Proposed:** a named risk *book* — `VIRTUAL_BOOK` — with its own capital,
  daily loss, loss streak and open-per-side limit, checked by the same Risk
  Engine with the same fail-closed checks. The global envelope then governs the
  16 only. The kill switch and PAUSE stay account-wide (one panic button).
- **Alternative:** keep one envelope and raise the global capital to ₹60,000
  — simpler, but the 16 and the book then share one loss limit and one guard,
  which is what the operator ruled out.

Needs the operator's decision. ARCHITECTURE_DECISION.md names "per-strategy
limits" among what the Risk Engine must see (line 114) but not separate
capital.

### D3. The decision: the book's rule buys; the confluence is recorded (operator 2026-12-15)

As approved: steps 1, 2 and 4 below with the book's two filters (CPR, room)
decide the buys, exactly as the PC run's money book; step 3, the confluence, is
computed and kept on every signal but does not gate the order until the
operator switches it on (a setting, `buyRule: "BOOK" | "CONFLUENCE"`). The
text below describes the confluence rule as first asked for.

At each 5-minute close, for CE and for PE:

1. The plan from the bars up to that close (D1), its odds from the research
   service.
2. The book's three conditions: before 14:30, stop ≤ 1.5 ATR, target-first
   odds ≥ 30 %.
3. The confluence (17.17): candle pattern, structure, chart-pattern break, CPR,
   room. **Only `BUY_CE` / `BUY_PE` is ordered.** A BUY implies the book's two
   filters (no layer against means not on the wrong side of the CPR and room
   ≥ 1R), so the confluence is stricter than the book's money rule, never
   looser.
4. The book's money rules: one open per side, done after 2 losing trades,
   ₹1,000 risk with charges, one lot.

Each side switchable off on its own (14.48). The rule that bought, and every
check's value, is on the signal.

**Untested.** The confluence has not been run on the stored year (17.17's
evidence). Every candle's book-rule decision is recorded beside it, so after
any number of sessions the two can be compared on the same candles.

### D4. Timing: the live bar, seconds after the close

The trading process already builds 5-minute NIFTY bars from the tick feed. The
decision runs on `CANDLE_CLOSED`, not 65 s later. Two odds requests a candle
(~7 s each on the research service, 17.8) bound the decision at about 15 s.

**Risk, operator's infrastructure:** from 2026-11-23 the research service
answered 429 during market hours (the client now retries). A sleeping or
refusing service means candles with no decision. A paid instance (no sleep)
is advised before this goes on.

### D5. The contract and its levels

One strike out of the money, the nearest expiry at least a day away
(`strikeOffset 1`, `minDaysToExpiry 1`), as the book. The stop, T1–T3 are the
index levels carried onto the premium by the option's delta at the fill
(`premium.ts`), computed where the runner resolves and prices the contract —
the strategy cannot know the premium. The Exit Engine exits at T2, the stop, or
the 15:15 candle's close.

**As built (14.48.5, 2026-12-15).** The levels are carried by
`carryOntoPremium` in `packages/core`, which the PC run's `premiumPlan` now
calls too, so the two carry a plan alike; a plan whose levels do not carry is
recorded as a HOLD and not ordered, as the PC run skips it (`NO_LEVELS`).

The exits as written above were not there. §2 said "none" for the gap; there
were three, and this design does not resolve them silently:

1. `exitRules` had no clock-time exit — `TIME_EXIT` is `maxHoldMinutes`, a
   time in the trade, not a time of day.
2. The account's square-off (`marketHours.squareOff`, 15:12) flattens every
   strategy's positions first, eight minutes before 15:20.
3. The Exit Engine's checkpoints (14.17, 14.19) judge every bought NIFTY
   option: they may sell at a third of the way to the target, exit at SL1 or
   SL2, move the stop to the entry, or make T1 the target. The PC run does
   none of this (virtual book design §6.1 step 9: T2 or the stop).

Built: two per-strategy exit rules, absent for every other strategy, which
then behave exactly as before — `squareOffAt` (the strategy's own square-off
minute; the book's is 15:20, the close of the 15:15 candle) and
`checkpoints: false`. Setting a later square-off or declining the checkpoints
takes step-up, as opting out of the square-off does. The 15:20 exit is the
square-off itself, retried on every session tick until it is done, so a
missed tick cannot leave a position overnight.

### D6. Replay and parity

The decisions replay from stored index bars with the odds recorded on each
signal (a replay never asks the service again). Fills cannot be replayed —
there is no expired option history (CURRENT_STATE §4.2) — so parity is on the
decisions. The PC run keeps recording beside it (14.48), and the two days are
compared candle by candle.

### D7. Where it shows

Its signals, trades and P&L on the existing pages, filtered by its strategy
id. Its own dashboard is 17.12, after this.

## 4. Not in this design

- Order flow and liquidity (17.18: no data).
- Real money.
- The daily learner (17.14).
- Changing anything the 16 strategies decide, size or are guarded by.

## 5. Build order (each its own task, one at a time)

| # | Task | Touches the trading path |
| --- | --- | --- |
| 14.48.1 | Move the pure functions into a package; both callers use them; tests unchanged | no |
| 14.48.2 | `requiresSetupOdds` / `oddsPlans` in the contract; the runner asks before `analyze`, fail-closed on no answer | yes |
| 14.48.3 | The `VIRTUAL_BOOK` strategy: plans, three conditions, confluence, per-side switch | no (pure) |
| 14.48.4 | Its risk envelope (D2, as decided) | **yes — the Risk Engine** |
| 14.48.5 | Greeks levels at contract resolution; exits T2 / stop / 15:20 | yes |
| 14.48.6 | Configuration: stored disabled; the research service's URL and secret on the API | deploy |
| 14.48.7 | Acceptance: one full paper session on Render, decisions parity-checked against the PC run of the same day | — |

## 6. Done when

On Render, with the PC off, a full session: every 5-minute candle decided
within 30 s of its close or recorded as undecided with the reason; every order
through the Risk Engine under the book's own envelope; every position exited
at T2, the stop or 15:20 and recorded as a Trade; the kill switch stops it;
the day's decisions equal the PC run's on the same bars and odds.

## 7. Questions for the operator

1. **D2:** a separate risk envelope for the book (proposed), or one envelope
   with the global capital raised?
2. **D4:** move the research service to an instance that does not sleep before
   this goes on?
3. **D3:** confirm the confluence, untested, decides the buys from day one —
   or start on the book's own rule (the one 17.13 checked, and which failed)
   and switch only if 17.17's run on the stored year favours the confluence?

## 8. Operating it (14.48.6, 14.48.7)

Paper only. Each step is the operator's; nothing here places a real order.

### Before the first session

1. **The research service on an instance that does not sleep** (D4). A
   sleeping or refusing service leaves candles undecided, each recorded with
   why.
2. **The API service on Render** runs this build, with `RESEARCH_API_URL` and
   `RESEARCH_API_TOKEN` set (the trade cards use the same two). Without them
   every candle is recorded `undecided: no odds source: the research service
   is not configured`. The book asks with a client of its own, 25 s a
   question inside the runner's 30 s bound.
3. **Store the two strategies, disabled.** From `apps/api`, with `MONGO_URI`
   naming the paper database:

   ```text
   node --env-file=../../.env.local scripts/virtual-book-configs.mts --dns=1.1.1.1           # shows what it would store
   node --env-file=../../.env.local scripts/virtual-book-configs.mts --dns=1.1.1.1 --apply   # stores it
   ```

   "Virtual book PE" and "Virtual book CE": type `VIRTUAL_BOOK`, every param
   written out (`buyRule: BOOK`), `NSE:NIFTY50-INDEX`, risk book
   `VIRTUAL_BOOK`, out at 15:20 with no checkpoint, `enabled: false`. A side
   already stored is left alone. The dashboard's form cannot set a risk book
   or these exit rules, hence the script.
4. **The previous session's bars.** Each candle's plan reads the previous
   session's 75 five-minute NIFTY bars from the paper database. If the
   process missed part of that session, every candle is held with "the
   previous session has N of 75 bars"; `POST /backfill` (step-up) fills them.

### The session

1. Enable "Virtual book PE" on the Strategies page before 09:15 — CE too if
   wanted (the PC money book trades PE only). It takes effect at once, in the
   book, without a restart; disabling stops it the same way.
2. Keep the PC run going the same day (`virtual-book.mts live`): it is what
   the session is compared with.
3. The first decision is the 09:15 candle's, at 09:20. Each candle is a
   signal on the existing pages, filtered by the strategy: a BUY of the put
   (or call) with its premium stop and T2, or a HOLD saying why — the rule's
   failed checks, "undecided: …", or the levels that did not carry.
4. The kill switch and PAUSE stop it with everything else.

### Acceptance (14.48.7)

After the close, from `apps/api` (reads only):

```text
pnpm --filter @neelkanth/api build
node --env-file=../../.env.local scripts/virtual-book-parity.mts --date=YYYY-MM-DD --dns=1.1.1.1
```

It compares every candle and side with the PC run's and names where they
part: `PLAN_DIFFERS` (the live bar and FYERS's history bar differed),
`ODDS_DIFFER`, `UNDECIDED`, or `DECISION_DIFFERS` — the same plan and odds
answered otherwise, a defect. It exits 1 on any `DECISION_DIFFERS`, or when
the paper strategy decided nothing. Run it within 30 days: HOLD signals
expire then (plan/07 §4).

Done when (§6): every candle decided within 30 s or recorded undecided with
the reason; every order through the Risk Engine under the book; every
position out at T2, the stop or 15:20 and recorded as a Trade; no
`DECISION_DIFFERS`.
