# Order flow and liquidity recorded — audit and design (PLAN.md 17.18)

**Status:** APPROVED by the operator 2026-12-15, with the answers to §9: the
recorder on the operator's PC (D1), a first reading at 30 sessions and a verdict
at 120 (D5). Step 17.18.1, the probe, is written and not yet run on a market;
17.18.2, the recorder, waits on its answers.
**Date:** 2026-12-15, audited at `66eb552` (`feat/virtual-book-paper`)
**Requested:** operator 2026-12-15 — "Integrated Market Intelligence &
Prediction Engine", ten phases, the first being this audit: "do not start
implementation until the architecture audit and data availability report are
complete".

Every vendor fact below names its source: **docs** (FYERS's own pages, read
2026-12-15, stamped "Last updated on October 14, 2026"), **SDK** (the installed
`fyers-api-v3@2.1.0`, read or run), or **repo**. What none of them answers is
listed in §4 as a question for the probe, not assumed.

---

## 1. Findings

1. **Live 50-level depth is available on this account's plan, for one symbol.**
   That is enough for NIFTY's current-month future, and nothing else.
2. **FYERS documents no trade-by-trade feed.** The "tick-by-tick" socket carries
   the order book, not executions. Buy/sell delta can only be _estimated_; 17.18
   as written ("trades at the ask less trades at the bid") assumes more than the
   feed is known to give.
3. **No history of depth or trades exists.** Every session not recorded is lost.
   Recording is the only part of this work that the calendar limits.
4. **The SDK's depth client cannot be used as shipped** (§3): it writes partial
   updates to the wrong price level and does not resubscribe after a reconnect.
5. **Expired option history does exist**, through an endpoint the repo does not
   know about. 17.13's verdict rests on modelled premiums because the repo
   believed otherwise (§6).
6. **Most of the ten requested phases are already built** (§5). Three pieces are
   new: recording, the order-flow features, and calibrated probabilities.

## 2. What data exists

| Data                                  | Live                                                                                                       | Historical                                                                                           | Source            |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------- |
| OHLCV                                 | Yes — 1m and 5m built in process                                                                           | Standard: intraday, last 1 year. Seconds bars: Prime only, last 30 trading days                      | docs, repo        |
| Index volume                          | No. The near-month future's volume stands in                                                               | No                                                                                                   | repo `runtime.ts` |
| Depth, 5 levels (`DepthUpdate`)       | Yes — price, size, order count; 100 symbols on Standard                                                    | **None documented**                                                                                  | docs              |
| Depth, 50 levels (TBT socket)         | Yes — NFO and NSE equity. **Standard: 1 symbol, 1 connection.** Prime: 15 symbols, 3 connections           | **None documented**                                                                                  | docs              |
| Last trade (`SymbolUpdate`)           | Price, quantity, time, day volume, best bid/ask and sizes. Whether one update is one trade: not documented | **None documented**                                                                                  | docs, SDK         |
| Aggressor side                        | **Not supplied by any feed.** Estimated only (D3)                                                          | No                                                                                                   | docs, SDK         |
| Order ids (true iceberg tracking)     | **Not supplied.** Levels carry an order _count_                                                            | No                                                                                                   | docs, SDK         |
| Expired F&O: OHLCV, open interest, IV | —                                                                                                          | NSE from 2018-10-10. Standard: **10 intraday requests a day**; up to 100 days of one contract a call | docs              |
| Option chain, 21 strikes              | Every 5 minutes                                                                                            | Kept since 2026-11-30 (14.23)                                                                        | repo              |

The account is on the Standard plan (repo: HTTP 429 past 50 history requests a
minute, measured 2026-12-03). Past the per-minute limit more than three times in
a day, FYERS blocks the user for the rest of it.

**The trading process already receives part of this and drops it.** It subscribes
the NIFTY future for its volume (`runtime.ts`, `syncWorkingSet`), in the SDK's
default (full) mode.
`fyers-normalizer.ts` keeps price, volume change and best bid/ask; `bid_size`,
`ask_size`, `last_traded_qty`, `tot_buy_qty` and `tot_sell_qty` are discarded,
and no tick is stored.

## 3. Defects in the SDK's depth client

`tbtsocket/` in `fyers-api-v3@2.1.0`. The repo does not use it today.

| Defect                                                                                                                                                                                 | Evidence                                                                                                                                                     | Consequence                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| A partial update is written by its position in the message, not by its `num` field. The docs say `num` is the level ("between 0 and 49") and later packets "hold only the differences" | Run locally: a snapshot, then an update to level 7 only. The SDK put it in level 0 — best bid 26000 × 100 became 25999.3 × 9999 — and left level 7 as it was | A plausible, wrong book, with no error. Every imbalance wrong |
| After a reconnect it resubscribes with `for…in` over a `Set`, which visits nothing                                                                                                     | Run locally: 0 iterations over a one-channel `Set`                                                                                                           | Connected, healthy, and silent                                |
| Every callback receives the same mutable object                                                                                                                                        | Run locally: the two callbacks' arguments are identical                                                                                                      | Anything kept without copying is rewritten later              |

The first matters only if live updates really are partial. The docs say so; the
probe confirms it (§4, Q2).

## 4. The probe — one real session, before anything is built

As 1.8 did for history: a read-only, throwaway script that places no order and
writes one local file. It needs a valid FYERS token and an open market.

| #   | Question                                                                                                                          | Decides                              |
| --- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Q1  | Does the TBT socket accept the NIFTY future on this account, and how many messages and bytes a minute?                            | Storage (D2)                         |
| Q2  | Are later packets partial, and is `num` always present?                                                                           | The decoder                          |
| Q3  | Units of feed and send time; does the sequence number rise by one?                                                                | Gap detection                        |
| Q4  | Do TBT packets carry the `quote` field the protocol defines (last quantity, volume change)?                                       | Whether delta can come from one feed |
| Q5  | In `SymbolUpdate`, for what share of volume does one update equal one trade (`last_traded_qty` = the rise in `vol_traded_today`)? | How far delta can be trusted (D3)    |
| Q6  | Does a second data-socket connection on the same token disturb the trading process's feed?                                        | Where the recorder runs (D1)         |

Q5 and Q6 share a second data connection, the one thing here that can do harm. So
they run last, after 15:20, when the last paper position (the virtual book's) is
out, and stop at the first disconnect.

The probe is `apps/api/scripts/probe-fyers-depth.mts`. From `apps/api`, after
`pnpm build`, on a trading day with the day's FYERS login done:

```text
# Any time before: the contract, the token's expiry; connects to nothing
node --env-file=../../.env.local scripts/probe-fyers-depth.mts --token-from-db --dns=1.1.1.1 --check

# Q1–Q4: from 09:15, while trading runs as usual. 15 minutes
node --env-file=../../.env.local scripts/probe-fyers-depth.mts --token-from-db --dns=1.1.1.1

# Q5, Q6: from 15:20. 8 minutes
node --env-file=../../.env.local scripts/probe-fyers-depth.mts --token-from-db --dns=1.1.1.1 --part=trades
```

`--token-db=NAME` names the database holding the token when `MONGO_URI` names
another. Each run keeps what it received, raw, in `logs/order-flow-probe/`, with
a report beside it; `--analyse=FILE` computes the report again without a market.
It exits 0 when it answered, 2 when nothing arrived, 1 when it refused to run.
The open is busier than midday: one run at 09:15 and one near noon bound Q1.

**Answers:** none yet.

## 5. The ten requested phases against what exists

| Requested                           | Already in the repo                                                                     | Gap                                                             |
| ----------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 1 Audit                             | —                                                                                       | This document; §4 completes it                                  |
| 2 Order flow                        | 17.18, started; `orderFlow: "NO_DATA"` in the confluence                                | **New**                                                         |
| 3 Chart patterns, structure         | `candlePatternAt`, `detectChartPatterns`, `zigzagPivots`, `structureOf`                 | None                                                            |
| 4 Indicators, strategies            | `packages/indicators`, the strategy library, versioned; counterfactual matrix (Phase 6) | None                                                            |
| 5 Market context                    | Market bias engine, counterfactual regimes, straddle regime (14.43)                     | One shared vocabulary, if wanted                                |
| 6 Probabilities for 1, 3, 5 candles | Time Machine odds: target before stop for a given plan                                  | **New.** No probability in the repo is checked for calibration  |
| 7 Decision                          | `confluenceOf`: BUY_CE / BUY_PE / WAIT / CONFLICT / NO_TRADE (17.17)                    | `INSUFFICIENT_DATA`, once a layer can be missing for one candle |
| 8 Blind Time Machine                | Blind walk (17.10), deterministic replay (Phase 4)                                      | Replaying recorded depth                                        |
| 9 Comparison, walk-forward          | Phase 13 gate, walk-forward, Holm correction (Phase 7)                                  | The order-flow arms                                             |
| 10 Dashboard                        | Time Machine page; 17.12 planned                                                        | After a layer has shown it helps                                |

**Conflict reported, not resolved silently.** The request is written as a new
ten-phase engine. PLAN.md is the single execution plan, forbids duplicate
architecture and a second strategy framework (§24), and has one active task at a
time. This design therefore fits the new pieces into 17.17 and 17.18 rather than
opening a parallel engine.

**What the baseline is.** The layers order flow would join have no edge of their
own so far: every chart level and pattern is `tradable: false`
(`chart-verdicts.ts`, `chart-pattern-verdicts.ts`); no strategy family was
profitable out of sample (14.22); the virtual book failed its gate, PF 1.00
(17.13). 14.22 concluded that price-derived conditions do not separate winners
from losers, and that what is left is information the store does not hold. Order
flow is such information, which is the case for recording it. It is not evidence
that it will work.

## 6. Found on the way: expired option history

CURRENT_STATE §4.2, the 17.13 design and `check-options.ts` state that no history
exists for expired options. FYERS documents one: OHLCV, open interest and implied
volatility for expired NSE contracts from 2018-10-10.

17.13 judged the virtual book on Black-Scholes premiums at a fixed 13% IV. Its
383 trades name at most 383 contracts, so at 10 requests a day real premiums for
all of them take at most 39 days on Standard; the 228 PE trades, at most 23. That covers
the trades that were judged; choosing the settings again on real premiums would
need the training months' contracts too. This
needs no new recording and bears directly on a strategy now going to paper.
Proposed as its own task (§8), not part of 17.18.

## 7. Decisions proposed

### D1. A separate recorder process, read-only

Its own process holding a market-data token and writing only research data, so a
fault in it cannot touch the trading process. It starts on the operator's PC,
beside the virtual book's runner, because raw files need a disk that survives a
restart.

**Decided by the operator 2026-12-15** ("run the recorder on my PC"). It conflicted
with two `DECIDED` rules, both amended the same day to allow this one process:

- ADR §13.1: "R&D remains fully walled off from FYERS in both directions". The
  purpose of that boundary is order placement, and the recorder has no order
  path. `virtual-book.mts live` already reads FYERS history from the PC.
- ADR §10.3: "Do not fan every live tick into R&D … added only on proven need".

A third rule is **not** relaxed: R&D holds no Live broker credential (ADR §23
rule 7, PLAN.md rule 6). The token is the paper deployment's today. Before a Live
deployment exists the recorder needs a FYERS app of its own that cannot place
orders; whether FYERS issues one with the Market Data permission alone is not
verified yet.

What running on the PC costs: a session with the PC off, asleep or offline is lost
and cannot be fetched later, so 17.18.2 reports each day's completeness; and the
raw files are the only copy, so it must also say where a second one is kept.

Rejected: recording inside the trading deployment, which already receives the
future's quotes. It puts new load in the process that manages positions.

### D2. Keep the bytes, then derive

- **Raw:** every message as received, with the local receive time, in one
  compressed append-only file a session. A decoding mistake is then repairable;
  with decoded values alone it is permanent. §3 is why.
- **Derived:** one document per 5-minute candle in `neelkanth_research`, rebuilt
  from raw by a versioned function.

17.18 says every update is kept "in the research database". Uncompressed, if
every packet were a full book, 50 levels are about 36 MB a session at one message
a second and 720 MB at twenty. The rate is unknown until Q1, hence files.

The client is a small one of our own on `ws`, already a dependency of
`packages/broker`: the endpoint, subscribe message and protobuf schema are
published, unlike the data socket's.

### D3. Features, version 1

All on the NIFTY current-month future, all from messages **received** by the
candle's close — not merely stamped before it, or the replay would know things
the live run did not.

| Feature              | Definition                                                                                                                                                                                                                        |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Imbalance            | (bid − ask) / (bid + ask) quantity over the best 1, 5, 20 and 50 levels; time-weighted over the candle, and at its close                                                                                                          |
| Estimated delta      | Each rise in day volume signed by the quote standing **before** it: at or above the ask, buy; at or below the bid, sell; between, unclassified. Always stored with the share of volume classified and the single-trade share (Q5) |
| Absorption           | Estimated delta extreme for its time of day, with price moving less than a fixed fraction of ATR. Both thresholds fixed before any outcome is read                                                                                |
| Liquidity withdrawal | Quantity leaving the best 5 levels beyond what traded there                                                                                                                                                                       |
| Quality              | `OK`, `GAPPY`, `STALE` or `MISSING`, from sequence gaps, silence and reconnects. Anything but `OK` gives `INSUFFICIENT_DATA`, never a value                                                                                       |

Displayed quantity and executed volume are never added together. Icebergs are
left out of version 1: without order ids they are inference on top of inference.

### D4. It is recorded beside decisions, and decides nothing

`confluenceOf` gains the two layers as readings. The vote, the order path and the
paper strategy are unchanged until D5's verdict and the operator's approval.

### D5. How it is judged, fixed now

- The claim is registered before it is tested (Phase 7), and tested on sessions
  after registration.
- Arms: the confluence alone; order flow alone; both. Order flow earns its place
  only if _both_ beats _the confluence alone_ after costs.
- 17.18 sets 30 sessions. The 95% margin on a hit rate near 50%:

| Sessions | Next candle (75 a day) | Next 5 candles, not overlapping (15 a day) | Trades (2.4 a day, 17.16's rate) |
| -------- | ---------------------- | ------------------------------------------ | -------------------------------- |
| 30       | ± 2.1 points           | ± 4.6                                      | 72 trades, ± 11.5                |
| 60       | ± 1.5                  | ± 3.3                                      | 144, ± 8.2                       |
| 120      | ± 1.0                  | ± 2.3                                      | 288, ± 5.8                       |

Candles are not independent, so the true margins are wider. **Thirty sessions can
answer whether order flow predicts the next candle, not whether it makes trades
profitable.** **Decided by the operator 2026-12-15:** a first reading at 30
sessions, on the next candle only and changing nothing; the verdict on trades at 120. Only sessions whose quality is `OK` count toward either.

### D6. Probabilities come after, as their own task

UP / DOWN / SIDEWAYS over 1, 3 and 5 candles, the sideways band a fixed fraction
of ATR. A regularised logistic model before anything larger; walk-forward with a
gap as long as the horizon; scored by Brier score and a reliability table against
the plain base rates. If it does not beat the base rates, it reports that and
shows no percentage.

## 8. Build order

| Step    | Task                                                                                                | Touches trading |
| ------- | --------------------------------------------------------------------------------------------------- | --------------- |
| 17.18.1 | The probe (§4); its answers recorded here                                                           | no              |
| 17.18.2 | The client and recorder: raw files, reconnect, a daily completeness report                          | no              |
| 17.18.3 | The decoder and features, tested against §3's cases, duplicates, reordering, stale and missing data | no              |
| 17.18.4 | The layers recorded beside 17.17's decision                                                         | no              |
| 17.18.5 | The first reading at 30 sessions; the verdict at 120                                                | no              |
| new     | Calibrated probabilities (D6)                                                                       | no              |
| new     | 17.13 re-run on real expired-option premiums (§6)                                                   | no              |

17.18.2 is what the calendar waits on: recording from 2026-12-17 reaches 30
sessions about 2027-01-29 and 120 about 2027-06-04, allowing only for Christmas
and Republic Day among the holidays. 17.18.3 onwards can follow while it records.

## 9. Questions for the operator

1. ~~Start 17.18 now?~~ **Answered 2026-12-15: yes**, while 17.15 waits on its
   live evidence and 14.48 on the deployment steps.
2. ~~D1: where does the recorder run?~~ **Answered 2026-12-15: on the operator's
   PC**, a process of its own. ADR §13.1 and §10.3 amended.
3. ~~D5: how many sessions?~~ **Answered 2026-12-15: 30 for a first reading, 120
   for the verdict on trades**, in place of 17.18's single bar of 30.
