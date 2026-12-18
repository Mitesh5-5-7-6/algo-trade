# Support and resistance as zones: the test — design (PLAN.md 17.21)

**Status:** every number here was fixed before a stored candle was read
**From:** the operator, 2026-12-16 and 17: "add the zone test", then "back test this",
from a video that draws support and resistance with a Savitzky-Golay filter and shows
a 70.58% return and an 87% win rate on Bitcoin, with no rules, costs or dates.

---

## 1. The question

Does a zone that price has tested three times or more, and been thrown back from hard,

1. turn price more often than a made-up zone (**holds**)?
2. turn it more often than a single swing (**adds**)?
3. make money for an option buyer after costs (**pays**)?

14.35 tested the last swing high and low, one at a time. It counted no tests, measured
no rejection, and no rule on them paid. 14.41 tested the failed break of a chart
pattern, which did not pay either.

## 2. The rules

| What            | Rule                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------- |
| Candles         | NIFTY and BANK NIFTY, 5 minutes, every stored full session before today                                             |
| Turn            | A high or low beyond the 6 candles on each side                                                                     |
| Known           | 6 candles after it, when its rejection is measured                                                                  |
| Zone            | Turns of today and the 5 sessions before whose prices span no more than 0.10%                                       |
| Test            | A turn in the zone, at least 6 candles after the one before it                                                      |
| Rejection       | How far price left the turn in those 6 candles, in average candle ranges                                            |
| Strong          | 3 tests or more, and an average rejection of 3.1 or more                                                            |
| Came to it      | A candle reaches within 0.03% of the near edge, from a close beyond that                                            |
| Bounced / broke | 0.15% back, or 0.15% through, whichever comes first within an hour                                                  |
| Made-up zones   | The same zones moved 0.25% to 1.0% up or down, 200 times                                                            |
| Trades          | Bounce: closes back on its side. Break: closes out of the far side. Failed break: closes back within 6 candles      |
| Entry and exit  | The next open; stop 0.15% beyond the edge (a failed break: beyond its extreme); target twice the risk; out at 15:05 |
| Limits          | The day's first signal for each rule and direction; none after 14:30; stop first when one candle touches both       |
| Costs           | Every lab's: 0.02% a round trip and 0.005% an hour, in index terms                                                  |
| Learn and test  | The first 60% of sessions and the last 40%, after 15 to warm up                                                     |

Three of these were set on simulated prices, never on stored ones. 3.1 is the middle
rejection of a tested zone on random prices. 5 sessions leaves enough single swings to
compare with. And turns were first 14.35's, beyond 2 candles on each side: zones tested
three times then covered 63% of a week's range, so they marked nothing. With 6 they
cover 32%.

## 3. The verdict

- **Holds:** above made-up zones in both periods on both indices, and beyond luck in the
  test months (Holm over the two indices, p < 0.05).
- **Adds:** the same, against single swings (sessions resampled 2,000 times). Reported,
  and not needed to pass: in a simulated market with real walls a single swing bounces
  as well, because it forms at a wall.
- **Pays:** one rule with a positive average after costs in both periods on both indices,
  at least 30 trades in each, and beyond luck in the test months (Holm over the six).
- **Pass = holds and pays.** A pass earns a forward test on new days and nothing more:
  these months have been studied many times.

Also reported: how often the target came before the stop, the deepest fall, how many
breaks failed, and bounces by how the day ended, which is known only at its close.

### How far to trust it

Measured on simulated prices with these rules, before any stored candle was read:

- **False alarms:** of 60 pairs of indices wandering at random, none held, added or paid.
  Their strong zones still bounced 55% to 60% of the time, and the middle profit factor
  of each rule was 0.81 to 0.84: what costs alone do to a coin flip.
- **What it can miss:** zones that bounce about 15 points more often than made-up ones
  were found every time, about 10 points usually, and about 5 points mostly not. A FAIL
  means no large effect, not no effect.

## 4. The video's filter

The filter is centred: the value at 10:00 uses candles after 10:00. It is run twice, on a
window of 11 since the video does not show its own:

- **SAVGOL:** each turn used only once the candles it needs have closed.
- **SAVGOL_PEEK:** each turn used on the candle it happened, as a finished chart shows
  it. No one can trade this. It measures how much looking ahead fakes. On one pair of
  random indices it lifted a single turn's bounces from 56-58% to 63-65%.

Neither decides the verdict.

## 5. Not in it

- **Order flow:** none is recorded yet (17.18). It is missing, not guessed.
- **Bitcoin:** it would say nothing about NIFTY options.
- **An engine:** it is a research command, `apps/api/scripts/zone-lab.mts`, over
  `apps/api/src/learning/zone-lab.ts`. It stands beside `chart-lab.mts` rather than in
  it, so 14.35's own correction for many tests stays as it was. It reads only the
  research database or a scratch one, writes nothing, and nothing that trades reads it.
