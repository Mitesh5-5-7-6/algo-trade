import { describe, expect, it } from "vitest";
import { DEFAULT_BOOK_SETTINGS, settingsFingerprint } from "./settings.js";

describe("settingsFingerprint", () => {
  it("changes with any setting", () => {
    expect(settingsFingerprint(DEFAULT_BOOK_SETTINGS)).toMatch(/^[0-9a-f]{64}$/);
    expect(
      settingsFingerprint({ ...DEFAULT_BOOK_SETTINGS, roomFilter: false }),
    ).not.toBe(settingsFingerprint(DEFAULT_BOOK_SETTINGS));
  });

  it("is the fingerprint the kept books were recorded under", () => {
    // The rule's defaults moved to @neelkanth/strategies (14.48.1): the same
    // values must give the same fingerprint, or every kept day reads as
    // recorded under another rule.
    expect(settingsFingerprint(DEFAULT_BOOK_SETTINGS)).toBe(
      settingsFingerprint({
        tradeSides: ["PE"],
        lastCandle: "14:30",
        maxStopAtr: 1.5,
        minTargetOdds: 0.3,
        cprFilter: true,
        roomFilter: true,
        minRoomR: 1,
        capital: 40_000,
        riskPerTrade: 1_000,
        maxLossesPerDay: 2,
        strikeOffset: 1,
        minDaysToExpiry: 1,
        exitCandle: "15:15",
      }),
    );
  });
});
