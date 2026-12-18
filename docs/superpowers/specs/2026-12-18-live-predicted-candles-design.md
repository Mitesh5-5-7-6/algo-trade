# Live predicted candles — design (PLAN.md 17.22)

**Status:** APPROVED by the operator 2026-12-18 ("yes, add 17.22 and start live
predicted candles")
**From:** the operator, after 17.20 showed finished days only: "why not work in live
data i need this". This is step 3 of [the chart's design](2026-12-16-prediction-chart-design.md),
whose rules stand. The engine is 17.19's, unchanged.

---

## 1. Intent

On the Charts page, today's candles as they close, with the engine's prediction for
the next 1, 3 and 5 candles drawn at each, and the day's count of right and wrong so
far. Research only: nothing here is a signal, and nothing in the order path reads it.

## 2. Decisions

### D1. One prediction a candle, live or kept

A live prediction is the one `predict.mts record` keeps for the same candle once the
day is stored: the month's models trained on the whole months before it, the same
features, and proven or not as the months before said (17.20 D1, D2). A test holds it
on a whole simulated day. One exception: a session that ends frozen (17.10) has its
last candles graded live, and not graded in the record, which sees the whole day.

### D2. Where today's candles come from

The trading API reads today's stored 5-minute candles from its own database and sends
them with the request, through the existing relay: the direction ADR §10.3 decided,
trading to research. The research service never reads the trading database or FYERS.
Which candles have closed is the research side's rule (17.10's `closedBars`): a bar
stored while forming is left out.

### D3. Where the fitting runs

Once a day for each index, in a worker thread of the research service: on a year of
candles it takes about half a minute, and on the service's own thread it would stop
the odds and the health check answering (17.20 D7). Until it is ready, the page says
so. At each candle, the indicators are folded over every stored bar and the patterns
read for today's candles only, which gives the numbers the whole year's run gives in a
fraction of the time. A test holds that they are equal.

### D4. A missing day is refused, not guessed

If the stored sessions end before the trading day before today, nothing is predicted,
and the page names the missing day: features such as yesterday's range would be
wrong.

### D5. Waiting

A prediction about a candle that has not closed is drawn in the empty slot to the right
of the last one, marked waiting, and counted apart from right and wrong.

### D6. Nothing is kept live

The record stays `predict.mts record`, after the close, as 17.20 made it. The live view
writes nothing: it would only keep, every five minutes, what the record derives again
from the same candles.

### D7. Colours

Grey while the direction is unproven, as for kept days (17.20 D3).

## 3. Not in it

- A schedule that prepares the models before the open: the first request of the day
  starts it.
- Options, order flow and volume: the engine reads index candles alone.
- Any trade, alert or signal.

## 4. Done when

- Tests hold D1, D3's equality, D4 and D5.
- The built research service has prepared in its worker while answering its health
  check.
- The page has been seen drawing a running day, waiting boxes included.
- It has been seen on a real session, once both services are deployed with it: that
  waits on the operator's deploy, and on 17.19's run to know whether anything is
  proven.
