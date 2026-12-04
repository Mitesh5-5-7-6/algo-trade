import { istDayStart, parseHHMM, type MarketEvent } from "@neelkanth/core";

/** When the general and section feeds are read every 2 minutes (PLAN.md 20.12). */
export interface EventWindow {
  /** Epoch ms, included. */
  from: number;
  /** Epoch ms, excluded. */
  to: number;
}

const BEFORE_MS = 15 * 60_000;
const AFTER_MS = 30 * 60_000;

/**
 * The windows of one IST date's timed events: from 15 minutes before an
 * event to 30 minutes after it (design §2.5). An untimed event has none.
 */
export function eventWindows(
  events: readonly MarketEvent[],
  date: string,
): EventWindow[] {
  return events
    .filter((e) => e.date === date && e.time !== undefined)
    .map((e) => {
      const at = istDayStart(date) + parseHHMM(e.time ?? "") * 60_000;
      return { from: at - BEFORE_MS, to: at + AFTER_MS };
    });
}

export function inWindow(
  windows: readonly EventWindow[],
  now: number,
): boolean {
  return windows.some((w) => w.from <= now && now < w.to);
}
