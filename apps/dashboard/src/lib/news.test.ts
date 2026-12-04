import { describe, expect, it } from "vitest";
import type { MarketEvent } from "@neelkanth/core";
import {
  bannerEvent,
  countdown,
  dayLabel,
  eventInstant,
  isNew,
  upcomingRange,
} from "./news";

const ist = (date: string, hhmm: string): number =>
  Date.parse(`${date}T${hhmm}:00+05:30`);
const MIN = 60_000;
const DAY = "2026-12-04";

const rbi = (over: Partial<MarketEvent> = {}): MarketEvent => ({
  date: DAY,
  kind: "RBI_POLICY",
  title: "RBI MPC policy decision",
  symbols: [],
  source: "https://www.rbi.org.in/x",
  time: "10:00",
  timeBasis: "USUAL",
  timeSource: "https://www.newsonair.gov.in/x",
  ...over,
});
const budget: MarketEvent = {
  date: DAY,
  kind: "UNION_BUDGET",
  title: "Union Budget",
  symbols: [],
  source: "https://www.indiabudget.gov.in/",
};

describe("eventInstant (20.12)", () => {
  it("is the IST time of a timed event, null for an untimed one", () => {
    expect(eventInstant(rbi())).toBe(ist(DAY, "10:00"));
    expect(eventInstant(budget)).toBeNull();
  });
});

describe("countdown (20.12)", () => {
  const at = ist(DAY, "10:00");
  it("says how long until, in minutes, hours or days", () => {
    expect(countdown(at, at - 15 * MIN)).toBe("in 15 min");
    expect(countdown(at, at - 14 * MIN - 30_000)).toBe("in 15 min");
    expect(countdown(at, at - 60 * MIN)).toBe("in 1 h");
    expect(countdown(at, at - 125 * MIN)).toBe("in 2 h 5 min");
    expect(countdown(at, at - 6 * 1_440 * MIN)).toBe("in 6 days");
    expect(countdown(at, at - 1_440 * MIN)).toBe("in 1 day");
    expect(countdown(at, at)).toBe("now");
  });
  it("and how long ago", () => {
    expect(countdown(at, at + 24 * MIN)).toBe("24 min ago");
    expect(countdown(at, at + 30_000)).toBe("just now");
    expect(countdown(at, at + 90 * MIN)).toBe("1 h 30 min ago");
  });
});

describe("dayLabel (20.12)", () => {
  it("names a date by its distance from today, in IST", () => {
    const now = ist(DAY, "23:00");
    expect(dayLabel(DAY, now)).toBe("today");
    expect(dayLabel("2026-12-05", now)).toBe("tomorrow");
    expect(dayLabel("2026-12-10", now)).toBe("in 6 days");
    expect(dayLabel("2026-12-03", now)).toBe("1 day ago");
  });
});

describe("bannerEvent (20.12)", () => {
  const at = ist(DAY, "10:00");
  it("shows from 30 minutes before to 30 minutes after", () => {
    expect(bannerEvent([rbi()], at - 31 * MIN)).toBeNull();
    expect(bannerEvent([rbi()], at - 30 * MIN)).toEqual({
      event: rbi(),
      minutes: 30,
      after: false,
    });
    expect(bannerEvent([rbi()], at + 30 * MIN)).toEqual({
      event: rbi(),
      minutes: 30,
      after: true,
    });
    expect(bannerEvent([rbi()], at + 31 * MIN)).toBeNull();
  });
  it("never for an untimed event, and the nearer of two", () => {
    expect(bannerEvent([budget], at)).toBeNull();
    const fomc = rbi({ kind: "FOMC", title: "FOMC", time: "10:20" });
    expect(bannerEvent([fomc, rbi()], at + 5 * MIN)?.event.title).toBe(
      "RBI MPC policy decision",
    );
    expect(bannerEvent([fomc, rbi()], at + 15 * MIN)?.event.title).toBe("FOMC");
    expect(bannerEvent([], at)).toBeNull();
  });
});

describe("isNew and upcomingRange (20.12)", () => {
  it("is new for 15 minutes after it is published", () => {
    const t = ist(DAY, "09:00");
    expect(isNew(t, t + 14 * MIN)).toBe(true);
    expect(isNew(t, t + 15 * MIN)).toBe(false);
  });
  it("is IST today to 30 days on", () => {
    expect(upcomingRange(ist(DAY, "23:59"))).toEqual({
      from: DAY,
      to: "2027-01-03",
    });
    // 00:10 IST on the 5th is still the 4th in UTC; the range is IST's.
    expect(upcomingRange(ist("2026-12-05", "00:10")).from).toBe("2026-12-05");
  });
});
