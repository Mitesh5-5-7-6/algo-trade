# Predicted candles on the chart, and their record — design (PLAN.md 17.20)

**Status:** APPROVED by the operator 2026-12-16 ("yes, start steps 1 and 2, show
unproven in grey")
**From:** the operator's request: "show a predict candle in chart and also track a
report like total 59 candle and 35 candle predict right and 24 predict wrong".
Built on [2026-12-15-candle-prediction-design.md](2026-12-15-candle-prediction-design.md)
(17.19), whose rules are unchanged except D8, below.

---

## 1. Intent

On the Charts page, a finished day's candles with the candle the engine predicted
drawn at each one, and a count of how many predictions were right and wrong, per day
and in total. Research only: nothing here is a signal, and nothing in the order path
reads it.

**Steps.** 1: each finished day's predictions and count, kept. 2: shown. 3, later and
not part of this task: a prediction at every live 5-minute close.

## 2. Decisions

### D1. One prediction a candle

A day is predicted by its month's models, trained on the whole months before it, as the
walk-forward predicts it. So the day view, the record and the walk that proves or fails
the engine all hold the same prediction for the same candle, whenever each was made.
(17.19's day view trained to the day before; no result had been read when this changed.)

### D2. Proven as it was known then

A month's predictions are PROVEN where the 17.19 rule passed on the months before it,
and UNPROVEN otherwise. A later pass does not turn earlier days green.

### D3. Unproven is shown, in grey

17.19 D8 withheld an unproven direction altogether. The operator decided to see it:

| Direction | Predicted candle  | Percentage | Count   |
| --------- | ----------------- | ---------- | ------- |
| PROVEN    | Green or red      | Shown      | Counted |
| UNPROVEN  | Grey, so labelled | Never      | Counted |

The raw percentages are kept with the record and never leave the research service for
an unproven prediction.

### D4. What a predicted candle is

The engine predicts a side, not an open, high, low and close. The candle drawn runs
from the close it was made at to where the index usually goes **when it goes that
way** (the average such move in training, scaled to the day's ATR). It has no wicks,
and stands at the candle it is about, under what really happened.

### D5. Right, wrong, and barely moved

The side is the likelier of UP and DOWN.

- **Right / wrong:** the index left 17.19's SIDEWAYS band on that side, or the other.
- **Barely moved:** it stayed inside. Neither right nor wrong, counted apart.
- **Not graded:** the outcome rests on the frozen bars a session ended in.

Right % is right ÷ (right + wrong). Beside it, for one candle ahead, how often a coin
would do as well (exact binomial). Not for 3 and 5 candles: those predictions overlap,
so they are not separate tries. For a single day the page also gives the range guessing
lands in (19 days in 20), since one day right 60% of the time is ordinary luck. This
count is a description. Only 17.19's rule proves anything: it compares with the
training averages, a session at a time.

### D6. Where it is kept

`strategy_experiments`, `kind: "CANDLE_PREDICTIONS"`, one a day, symbol and version:
the collection ADR §10.1 names for this, as the odds and the scans use it, rather than
a new one. It never overwrites, so a prediction once kept stays as it was made. If the
candles have changed since, the new run says so and the kept day stands.

### D7. How it reaches the page

The research service serves `GET /predictions` (the days and totals) and
`GET /predictions/day` (one day's candles and predictions), through the existing relay.
They read what was kept: no model is fitted in a request. `predict.mts record` does the
fitting, run by the operator after the day's candles are stored. No schedule is added:
fitting takes half a minute of one processor, and in the research service that would
hold up the odds the trading process asks it for.

## 3. Done when

- One candle has one prediction, whichever way it is reached; a kept day is never
  changed; an unproven percentage never leaves the service. Tests hold each.
- The page has been seen drawing a stored day.
- The stored NIFTY year has been recorded (waits on the same database as 17.19).
