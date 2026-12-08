import {
  istDateKey,
  istDayStart,
  parseHHMM,
  type MarketEvent,
} from "@neelkanth/core";

/**
 * The News page's pure helpers (PLAN.md 20.12; design
 * NEWS_PAGE_AND_EVENT_REMINDERS §2): when an event happens, how far off it
 * is, whether the banner shows it, which headlines are new. All in IST,
 * whatever the browser's zone.
 */

const MIN = 60_000;
const DAY_MS = 86_400_000;
/** The banner shows an event from this long before it to this long after. */
const BANNER_MINUTES = 30;
/** A headline is marked new for this long after it is published. */
const NEW_MS = 15 * MIN;
/** How far ahead Upcoming looks. */
const UPCOMING_DAYS = 30;

/** Epoch ms of a timed event; null when it has no time. */
export function eventInstant(event: MarketEvent): number | null {
  if (event.time === undefined) return null;
  return istDayStart(event.date) + parseHHMM(event.time) * MIN;
}

const span = (ms: number): string => {
  const minutes = Math.round(ms / MIN);
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0
    ? `${String(hours)} h`
    : `${String(hours)} h ${String(rest)} min`;
};

const days = (n: number): string => `${String(n)} day${n === 1 ? "" : "s"}`;

/** "in 15 min", "in 2 h 5 min", "in 6 days", "24 min ago", "now". */
export function countdown(ts: number, now: number): string {
  const diff = ts - now;
  if (diff === 0) return "now";
  if (diff > 0) {
    if (diff >= DAY_MS) return `in ${days(Math.floor(diff / DAY_MS))}`;
    // A part-minute counts as a whole one still to wait.
    return `in ${span(Math.ceil(diff / MIN) * MIN)}`;
  }
  const ago = -diff;
  if (ago < MIN) return "just now";
  if (ago >= DAY_MS) return `${days(Math.floor(ago / DAY_MS))} ago`;
  return `${span(Math.floor(ago / MIN) * MIN)} ago`;
}

/** "today", "tomorrow", "in 6 days", "1 day ago": a date against IST today. */
export function dayLabel(date: string, now: number): string {
  const n = Math.round(
    (istDayStart(date) - istDayStart(istDateKey(now))) / DAY_MS,
  );
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  return n > 0 ? `in ${days(n)}` : `${days(-n)} ago`;
}

export interface BannerEvent {
  event: MarketEvent;
  /** Whole minutes to the event, or since it. */
  minutes: number;
  /** Whether it has happened. */
  after: boolean;
}

/**
 * The event the banner shows: a timed one from 30 minutes before it to 30
 * after, the nearest when two are close; null when none.
 */
export function bannerEvent(
  events: readonly MarketEvent[],
  now: number,
): BannerEvent | null {
  let best: { event: MarketEvent; at: number } | null = null;
  for (const event of events) {
    const at = eventInstant(event);
    if (at === null || Math.abs(at - now) > BANNER_MINUTES * MIN) continue;
    if (best === null || Math.abs(at - now) < Math.abs(best.at - now))
      best = { event, at };
  }
  if (best === null) return null;
  return {
    event: best.event,
    minutes: Math.round(Math.abs(best.at - now) / MIN),
    after: now > best.at,
  };
}

/** Published in the last 15 minutes. */
export function isNew(publishedAt: number, now: number): boolean {
  return now - publishedAt < NEW_MS;
}

/** IST today to 30 days on: the range Upcoming asks for. */
export function upcomingRange(now: number): { from: string; to: string } {
  const from = istDateKey(now);
  return { from, to: istDateKey(istDayStart(from) + UPCOMING_DAYS * DAY_MS) };
}
