import { describe, expect, it } from "vitest";
import type { PredictedCandle, PredictionReport } from "@neelkanth/core";
import {
  candleWords,
  coinWords,
  dayToShow,
  guessWords,
  horizonLabel,
  predictionColor,
  rightWords,
  tallyWords,
} from "./predictions";

const OPEN = Date.UTC(2026, 11, 15, 3, 45); // 09:15 IST

const candle = (over: Partial<PredictedCandle> = {}): PredictedCandle => ({
  madeTs: OPEN,
  ts: OPEN + 300_000,
  side: "UP",
  from: 25_010.5,
  to: 25_022,
  chance: null,
  result: "RIGHT",
  points: 12.34,
  ...over,
});

describe("predicted candles on the Charts page (PLAN.md 17.20)", () => {
  it("is grey whatever the side until the direction is proven", () => {
    expect(predictionColor(false, "UP")).toBe(predictionColor(false, "DOWN"));
    expect(predictionColor(true, "UP")).not.toBe(predictionColor(false, "UP"));
    expect(predictionColor(true, "UP")).not.toBe(predictionColor(true, "DOWN"));
  });

  it("says what was predicted, when, and what happened", () => {
    // Made when the 09:15 candle closed, not when it opened.
    expect(candleWords(candle())).toBe(
      "09:20 candle. Predicted UP at 09:20, from 25010.50 (unproven). The index went +12.3: right.",
    );
    expect(
      candleWords(
        candle({ side: "DOWN", chance: 0.584, result: "WRONG", points: 8 }),
      ),
    ).toBe(
      "09:20 candle. Predicted DOWN at 09:20, from 25010.50 (proven: 58% chance, the rest being the other side or barely moving). The index went +8.0: wrong.",
    );
    expect(
      candleWords(candle({ result: "NOT_GRADED", points: null })),
    ).toContain("not graded");
    expect(candleWords(candle({ result: "FLAT", points: -0.2 }))).toContain(
      "went −0.2: barely moved, so neither right nor wrong",
    );
  });

  it("counts every prediction once and leaves the rest out of the share", () => {
    const tally = {
      predicted: 74,
      right: 35,
      wrong: 24,
      flat: 14,
      notGraded: 1,
    };
    expect(tallyWords(tally)).toBe(
      "74 candles predicted: 35 right, 24 wrong, 14 barely moved, 1 not graded",
    );
    expect(rightWords(tally)).toBe("59%");
    expect(rightWords({ ...tally, right: 0, wrong: 0 })).toBe("—");
  });

  it("says how little one day shows", () => {
    const tally = {
      predicted: 74,
      right: 35,
      wrong: 24,
      flat: 15,
      notGraded: 0,
    };
    // 59 tries: half, give or take 1.96 x 0.5 / sqrt(59).
    expect(guessWords(1, tally)).toBe(
      "on one day guessing lands anywhere from 37% to 63%",
    );
    expect(guessWords(1, { ...tally, right: 1, wrong: 0 })).toContain(
      "from 0% to 100%",
    );
    for (const words of [
      guessWords(3, tally),
      guessWords(1, { ...tally, right: 0, wrong: 0 }),
    ])
      expect(words).toContain("about 50%");
  });

  it("says how often a coin would do as well", () => {
    expect(coinWords(0.0963)).toBe("1 time in 10");
    expect(coinWords(0.62)).toBe("more often than not");
    expect(coinWords(0.00001)).toBe("less than 1 time in 1,000");
    expect(coinWords(null)).toBe("—");
  });

  it("shows the day asked for, and the newest when it is not kept", () => {
    const report: PredictionReport = {
      symbol: "X",
      days: [
        { date: "2026-12-15", horizons: [] },
        { date: "2026-12-14", horizons: [] },
      ],
      totals: [],
    };
    expect(dayToShow(report, "2026-12-14")).toBe("2026-12-14");
    expect(dayToShow(report, "2026-01-01")).toBe("2026-12-15");
    expect(dayToShow(report, null)).toBe("2026-12-15");
    expect(dayToShow({ ...report, days: [] }, "2026-12-14")).toBeNull();
    expect(dayToShow(undefined, null)).toBeNull();
  });

  it("names how far ahead in candles and minutes", () => {
    expect([1, 3, 5].map((h) => horizonLabel(h as 1 | 3 | 5))).toEqual([
      "Next candle",
      "3 candles ahead (15 min)",
      "5 candles ahead (25 min)",
    ]);
  });
});
