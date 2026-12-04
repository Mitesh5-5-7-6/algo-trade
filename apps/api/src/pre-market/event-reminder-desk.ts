import type { EventPayload } from "@neelkanth/contracts";
import {
  istDateKey,
  istDayStart,
  parseHHMM,
  type MarketEvent,
} from "@neelkanth/core";
import { reminderKey } from "../notifications/catalogue.js";

/** A reminder as the desk makes it; the runtime adds the trading mode. */
export type EventReminder = Omit<EventPayload<"EVENT_REMINDER">, "mode">;

export interface EventReminderDeskDeps {
  /** One IST date's scheduled events, from the research service. */
  readEvents: (date: string) => Promise<MarketEvent[]>;
  publish: (reminder: EventReminder) => Promise<void>;
  onError: (error: unknown, context: Record<string, unknown>) => void;
  /**
   * Whether this reminder was already delivered — the notification record,
   * so a restart inside the window does not send it again. Absent, the desk
   * remembers only in memory.
   */
  alreadySent?: (dedupeKey: string) => Promise<boolean>;
  /** How long before the event. Default 15 minutes. */
  leadMinutes?: number;
  /** After a failed read, how long before asking again. Default 5 minutes. */
  retryMs?: number;
}

/**
 * A reminder 15 minutes before each timed scheduled event (PLAN.md 20.12;
 * design NEWS_PAGE_AND_EVENT_REMINDERS §2.4) — an RBI decision at its usual
 * 10:00 — published once per event per day for the operations chat.
 *
 * On the session tick, off the order path, as the pre-market desk is:
 * nothing here is read by an order, risk or a strategy (Phase 20 D3). The
 * day's events are read once from the research service; a failed read is
 * reported and asked again no sooner than five minutes later.
 */
export class EventReminderDesk {
  private day = "";
  private events: MarketEvent[] | null = null;
  private lastAttempt = Number.NEGATIVE_INFINITY;
  private inFlight = false;
  private readonly reminded = new Set<string>();
  private readonly leadMs: number;
  private readonly retryMs: number;

  constructor(private readonly deps: EventReminderDeskDeps) {
    this.leadMs = (deps.leadMinutes ?? 15) * 60_000;
    this.retryMs = deps.retryMs ?? 5 * 60_000;
  }

  /** Called on the session tick; cheap when there is nothing to do. */
  async tick(now: number): Promise<void> {
    if (this.inFlight) return;
    const date = istDateKey(now);
    if (date !== this.day) {
      this.day = date;
      this.events = null;
      this.lastAttempt = Number.NEGATIVE_INFINITY;
      this.reminded.clear();
    }
    this.inFlight = true;
    try {
      const events = await this.load(date, now);
      if (events === null) return;
      for (const event of events) await this.remind(event, date, now);
    } finally {
      this.inFlight = false;
    }
  }

  private async load(date: string, now: number): Promise<MarketEvent[] | null> {
    if (this.events !== null) return this.events;
    if (now - this.lastAttempt < this.retryMs) return null;
    this.lastAttempt = now;
    try {
      this.events = await this.deps.readEvents(date);
      return this.events;
    } catch (error) {
      this.deps.onError(error, { where: "EventReminderDesk", date });
      return null;
    }
  }

  private async remind(
    event: MarketEvent,
    date: string,
    now: number,
  ): Promise<void> {
    if (event.date !== date || event.time === undefined) return;
    const at = istDayStart(date) + parseHHMM(event.time) * 60_000;
    if (now < at - this.leadMs || now >= at) return;
    const key = reminderKey(date, event.kind, event.time);
    if (this.reminded.has(key)) return;
    this.reminded.add(key);
    if (await this.sentBefore(key)) return;
    await this.deps.publish({
      date,
      time: event.time,
      kind: event.kind,
      title: event.title,
      timeBasis: event.timeBasis ?? "USUAL",
      minutesTo: Math.ceil((at - now) / 60_000),
      source: event.source,
    });
  }

  /** A record that cannot be read counts as not sent: twice beats never. */
  private async sentBefore(key: string): Promise<boolean> {
    if (this.deps.alreadySent === undefined) return false;
    try {
      return await this.deps.alreadySent(key);
    } catch (error) {
      this.deps.onError(error, { where: "EventReminderDesk.alreadySent", key });
      return false;
    }
  }
}
