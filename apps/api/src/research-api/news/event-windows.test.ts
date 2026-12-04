import { describe, expect, it } from "vitest";
import type { MarketEvent } from "@neelkanth/core";
import { eventWindows, inWindow } from "./event-windows.js";

const ist = (date: string, hhmm: string): number =>
  Date.parse(`${date}T${hhmm}:00+05:30`);
const DAY = "2026-12-04";

const event = (over: Partial<MarketEvent> = {}): MarketEvent => ({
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

describe("eventWindows and inWindow (20.12)", () => {
  it("a 10:00 event opens a window from 09:45 to 10:30 IST", () => {
    const windows = eventWindows([event()], DAY);
    expect(windows).toEqual([
      { from: ist(DAY, "09:45"), to: ist(DAY, "10:30") },
    ]);
    expect(inWindow(windows, ist(DAY, "09:44"))).toBe(false);
    expect(inWindow(windows, ist(DAY, "09:45"))).toBe(true);
    expect(inWindow(windows, ist(DAY, "10:29"))).toBe(true);
    expect(inWindow(windows, ist(DAY, "10:30"))).toBe(false);
  });

  it("an untimed event has no window, nor one of another date", () => {
    const untimed: MarketEvent = {
      date: DAY,
      kind: "UNION_BUDGET",
      title: "Union Budget",
      symbols: [],
      source: "https://www.indiabudget.gov.in/",
    };
    expect(eventWindows([untimed], DAY)).toEqual([]);
    expect(eventWindows([event({ date: "2026-12-05" })], DAY)).toEqual([]);
    expect(inWindow([], ist(DAY, "10:00"))).toBe(false);
  });
});
