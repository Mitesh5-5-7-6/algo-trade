# Calibrated predictions from candles — design (PLAN.md 17.19)

**Status:** APPROVED by the operator 2026-12-15 ("yes, build the candle-only
prediction engine now"), ahead of 17.18's probe, which waits on a market
**Date:** 2026-12-15
**From:** the operator's ten-phase request, Phase 6 (predictions), Phase 8 ("if
historical depth is unavailable, run a separate candle-only experiment and label
it accurately") and Phase 9 (components compared);
[2026-12-15-order-flow-recording-design.md](2026-12-15-order-flow-recording-design.md) D6

---

## 1. Intent

At every 5-minute close of NIFTY, the probability that the index is UP, DOWN or
SIDEWAYS 1, 3 and 5 candles later, from candles alone. Each prediction is sealed
before its outcome is read. A percentage is shown only where percentages have
been shown to be true: otherwise the engine says it does not know.

**Everything in §2 and §3 was fixed on 2026-12-15, before any result on the
stored year was read.** A change after that is a new version and a new test.

**Expectation, stated first.** 14.22, 14.35, 14.41 and 17.13 found no edge in
candles. The likely answer is "no direction". That answer is useful: it is the
baseline order flow (17.18) must beat, measured the same way.

**Research only.** It writes to no database, sends no signal and reaches no
Risk Engine.

## 2. Decisions: the prediction

### D1. The outcome

The move from the candle's close to the close `h` candles later, `h` = 1, 3, 5:

- `SIDEWAYS` when it is within 0.25 × ATR(14) × √h; `UP` or `DOWN` beyond.
- Why 0.25: for a random walk, a candle's close-to-close deviation is about 0.6 of
  its ATR, so 0.25 puts about a third of outcomes in each class. √h keeps that so
  at every horizon.
- Within one session only. No prediction crosses the night.
- Only full regular sessions (the Time Machine's `buildPool`). A session ending
  frozen (17.10: flat bars, then a one-print jump) ends, for outcomes, at its last
  bar that traded.

### D2. What it reads

Features are those the repo already computes, from bars up to the candle:

| Group      | Features                                                                                                                                                         |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CONTEXT    | Minute of the day (and squared), ATR against its last 75 bars, the candle's range in ATR. None has a direction                                                   |
| CANDLE     | `candlePatternAt`'s direction, the body in ATR, where the close sits in the range, an inside bar                                                                 |
| CHART      | `structureOf`'s trend, a chart pattern broken in the last 3 candles, place in the day's range, distance from the previous close, beyond the previous day's range |
| INDICATORS | RSI(14), EMA 9 − 21, MACD histogram, Bollinger position, Supertrend, the last 3 and 6 candles' move                                                              |

VWAP and volume are left out: a stored index bar has no volume. Existing
strategies' signals are left out of version 1: most are built from these same
indicators, and would count them twice.

### D3. The model

Multinomial logistic regression, one per horizon. It is the simplest model whose
output is a probability, and each prediction can be taken apart into what each
feature added.

- Features standardised on the training sessions, clipped at ±4.
- Each coefficient has a prior of mean 0 and deviation 0.05, intercepts free. Any
  real effect here is small; a larger allowance would fit noise.
- Outcomes `h` candles apart overlap, so each counts as 1/h of an observation.
- Nothing is searched or chosen: one setting, no grid.

### D4. Walk-forward

Phase 13's folds: at least three whole months of training, then the next month
predicted, then a step of a month. Training always starts at the first month, since
nothing is selected and more sessions only steady the estimate. No outcome crosses
a session, so none crosses the boundary between training and test.

A day asked for by itself uses its month's models too
([17.20 D1](2026-12-16-prediction-chart-design.md)), so a candle has one prediction.

### D5. Blind

1. `predictWalk` returns every prediction, with a fingerprint, and no outcome.
2. The CLI writes them to a file named by its fingerprint, so a prediction once kept
   is never overwritten, and reads them back.
3. Only then does `gradeWalk` read what happened, refusing predictions whose
   fingerprint does not match.

Changing any bar after a candle must leave that candle's prediction identical.
A test holds this.

## 3. Decisions: the judgement

### D6. Two questions, kept apart

| Score         | Question                                         | Compared with                                       |
| ------------- | ------------------------------------------------ | --------------------------------------------------- |
| PROBABILITIES | Are the three percentages better than averages?  | The training sessions' shares of UP, DOWN, SIDEWAYS |
| DIRECTION     | When it did move, was the side leaned to better? | The training sessions' share of UP among the moves  |

They are separate because the first can be passed without knowing any direction: the
market moves more at the open, so a clock alone predicts SIDEWAYS better than an
average does. Both are Brier scores, which only honest probabilities minimise.

### D7. The pass rule

All four, for each horizon and score:

1. At least 60 graded sessions.
2. Better than the averages, one-sided p < 0.05 after Holm over the 6 tests
   (3 horizons × 2 scores). The unit is the **session**, not the candle:
   candles of one day are not independent.
3. Better in both the earlier and the later half of the sessions.
4. Calibrated: no 10-point band holding 100 or more predictions is off by more than
   5 points and by more than 1.96 of its session-clustered errors.

### D8. What is shown

| PROBABILITIES | DIRECTION | Shown                                         |
| ------------- | --------- | --------------------------------------------- |
| pass          | pass      | UP, DOWN, SIDEWAYS                            |
| pass          | fail      | MOVES and SIDEWAYS only: "no direction known" |
| fail          | either    | Nothing: "no better than averages"            |

Every prediction also carries its evidence (what leans it up, what leans it down,
and by how much), what is missing (`orderFlow: "NO_DATA"`), and its versions. The
expected move, and evidence on the screen, appear only with a direction. The model's
own numbers are kept in the file even when withheld, so they can still be graded.

### D9. The components

The same walk with CONTEXT alone, and CONTEXT with each other group alone. These are
12 combinations and 24 tests, corrected as a family of their own. They describe where
any skill comes from and can not make a percentage appear.

### D10. A direction is not a trade

Where a lean is stronger than 55/45, the report gives how often it was right and the
average move in its favour, in points, to set against the cost of a round trip.
Passing §3 makes nothing tradable: Phase 13's gate does that. Earlier tasks have
studied this same year, so a pass earns a forward test, not trust.

### D11. What a year can and cannot show

Measured on simulated years of 238 sessions, before any stored candle was read (the
shares right are from the first two years of each kind):

| Simulated market                              | Years | Result                                                             |
| --------------------------------------------- | ----- | ------------------------------------------------------------------ |
| A random walk                                 | 60    | Nothing passed, in any                                             |
| A random walk, livelier at the open and close | 20    | DIRECTION passed in none; PROBABILITIES in 19, which is true of it |
| A weak drift: leans right about 53%           | 16    | DIRECTION found in 1                                               |
| A drift: leans right about 56%                | 8     | DIRECTION found in 6 (1 candle), 8 (3 candles), 4 (5 candles)      |
| A stronger drift: leans right about 59%       | 8     | DIRECTION found in all 8, at every horizon                         |

So a pass is unlikely to be luck, and a fail does not prove there is nothing: an edge
right about 53% of the time is usually missed in one year.

## 4. Where

`apps/api/src/prediction/`: `features.ts`, `outcome.ts`, `model.ts`, `score.ts`,
`walk.ts`, `day.ts`. Operator CLI `apps/api/scripts/predict.mts`:

```text
predict.mts walk-forward   the stored year, judged
predict.mts day --date=…   one day's candles, with what §3 allows on the sessions before it
```

Reads `candles` from the research or a scratch database and refuses any other by
name before it connects.

## 5. Done when

- The tests hold: no lookahead; noise earns no percentage; a planted effect is found
  and its percentages are true.
- `walk-forward` has been run on the stored year and its answer, whichever it is,
  recorded in PLAN.md.
