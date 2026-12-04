import { describe, expect, it } from "vitest";
import type { MarketEvent } from "@neelkanth/core";
import {
  EventReminderDesk,
  type EventReminder,
  type EventReminderDeskDeps,
} from "./event-reminder-desk.js";

const ist = (date: string, hhmm: string, ss = "00"): number =>
  Date.parse(`${date}T${hhmm}:${ss}+05:30`);
const DAY = "2026-12-04";
const NEXT = "2026-12-07";

const rbi = (date = DAY, over: Partial<MarketEvent> = {}): MarketEvent => ({
  date,
  kind: "RBI_POLICY",
  title: "RBI MPC policy decision",
  symbols: [],
  source: "https://www.rbi.org.in/x",
  time: "10:00",
  timeBasis: "USUAL",
  timeSource: "https://www.newsonair.gov.in/x",
  ...over,
});

function harness(
  events: (date: string) => Promise<MarketEvent[]>,
  over: Partial<EventReminderDeskDeps> = {},
) {
  const published: EventReminder[] = [];
  const asked: string[] = [];
  const errors: Record<string, unknown>[] = [];
  const desk = new EventReminderDesk({
    readEvents: (date) => {
      asked.push(date);
      return events(date);
    },
    publish: (r) => {
      published.push(r);
      return Promise.resolve();
    },
    onError: (_e, context) => errors.push(context),
    ...over,
  });
  return { desk, published, asked, errors };
}

describe("EventReminderDesk (20.12)", () => {
  it("reminds once, 15 minutes before", async () => {
    const h = harness(() => Promise.resolve([rbi()]));
    await h.desk.tick(ist(DAY, "09:44"));
    expect(h.published).toEqual([]);
    await h.desk.tick(ist(DAY, "09:45"));
    await h.desk.tick(ist(DAY, "09:50"));
    await h.desk.tick(ist(DAY, "10:01"));
    expect(h.published).toEqual([
      {
        date: DAY,
        time: "10:00",
        kind: "RBI_POLICY",
        title: "RBI MPC policy decision",
        timeBasis: "USUAL",
        minutesTo: 15,
        source: "https://www.rbi.org.in/x",
      },
    ]);
    expect(h.asked).toEqual([DAY]); // the day's events read once
  });

  it("a desk started inside the window still reminds, with the minutes left", async () => {
    const h = harness(() => Promise.resolve([rbi()]));
    await h.desk.tick(ist(DAY, "09:52", "30"));
    expect(h.published.map((r) => r.minutesTo)).toEqual([8]);
    // Too late: at the event or after it, no reminder.
    const late = harness(() => Promise.resolve([rbi()]));
    await late.desk.tick(ist(DAY, "10:00"));
    expect(late.published).toEqual([]);
  });

  it("never for an untimed event", async () => {
    const budget: MarketEvent = {
      date: DAY,
      kind: "UNION_BUDGET",
      title: "Union Budget",
      symbols: [],
      source: "https://www.indiabudget.gov.in/",
    };
    const h = harness(() => Promise.resolve([budget]));
    for (const t of ["00:00", "09:45", "10:00", "11:00"])
      await h.desk.tick(ist(DAY, t));
    expect(h.published).toEqual([]);
  });

  it("nothing when the research service fails, and asks again later", async () => {
    let fail = true;
    const h = harness(() =>
      fail
        ? Promise.reject(new Error("research service down"))
        : Promise.resolve([rbi()]),
    );
    await h.desk.tick(ist(DAY, "09:40"));
    await h.desk.tick(ist(DAY, "09:43")); // under 5 minutes: not asked again
    expect(h.asked).toEqual([DAY]);
    expect(h.errors).toEqual([{ where: "EventReminderDesk", date: DAY }]);
    fail = false;
    await h.desk.tick(ist(DAY, "09:45"));
    expect(h.asked).toEqual([DAY, DAY]);
    expect(h.published.map((r) => r.minutesTo)).toEqual([15]);
  });

  it("a new day loads its own events", async () => {
    const h = harness((date) => Promise.resolve([rbi(date)]));
    await h.desk.tick(ist(DAY, "09:45"));
    await h.desk.tick(ist(NEXT, "09:45"));
    expect(h.asked).toEqual([DAY, NEXT]);
    expect(h.published.map((r) => r.date)).toEqual([DAY, NEXT]);
  });

  it("a reminder already sent before a restart is not sent again", async () => {
    const checked: string[] = [];
    const h = harness(() => Promise.resolve([rbi()]), {
      alreadySent: (key) => {
        checked.push(key);
        return Promise.resolve(true);
      },
    });
    await h.desk.tick(ist(DAY, "09:50"));
    expect(checked).toEqual(["reminder:2026-12-04:RBI_POLICY:10:00"]);
    expect(h.published).toEqual([]);
    // When the record cannot be read, better twice than never.
    const g = harness(() => Promise.resolve([rbi()]), {
      alreadySent: () => Promise.reject(new Error("mongo down")),
    });
    await g.desk.tick(ist(DAY, "09:50"));
    expect(g.published).toHaveLength(1);
  });

  it("one slow read is never started twice", async () => {
    let release: (events: MarketEvent[]) => void = () => undefined;
    const h = harness(
      () =>
        new Promise<MarketEvent[]>((resolve) => {
          release = resolve;
        }),
    );
    const first = h.desk.tick(ist(DAY, "09:45"));
    await h.desk.tick(ist(DAY, "09:46"));
    expect(h.asked).toEqual([DAY]);
    release([rbi()]);
    await first;
    expect(h.published).toHaveLength(1);
  });
});
