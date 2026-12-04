"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type {
  MarketEvent,
  MarketHeadline,
  MarketNewsView,
  NewsCategory,
} from "@neelkanth/core";
import { api, ApiError } from "@/lib/api-client";
import { qk } from "@/lib/query-keys";
import { useNow } from "@/components/level-bar";
import { cardTime } from "@/lib/trade-card";
import {
  countdown,
  dayLabel,
  eventInstant,
  isNew,
  upcomingRange,
} from "@/lib/news";

const message = (error: unknown): string =>
  error instanceof ApiError || error instanceof Error
    ? error.message
    : "The request failed.";

/** The chips, in the design's order (§2). */
const CHIPS: readonly NewsCategory[] = [
  "Global",
  "India",
  "Commodities",
  "Sectors",
  "Stocks",
  "RBI/Fed",
];

const KIND_LABEL: Record<MarketEvent["kind"], string> = {
  RBI_POLICY: "RBI",
  UNION_BUDGET: "Budget",
  FOMC: "US Fed",
  RESULTS: "Results",
  OTHER: "Event",
};

/** "Thu 4 Dec" for an IST date key. */
const shortDate = (date: string): string =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

/** Where a headline came from: its feed's site, or Google News. */
const sourceLabel = (h: MarketHeadline): string =>
  h.source === "google-news"
    ? "Google News"
    : h.source === "economictimes"
      ? "ET"
      : h.source === "livemint"
        ? "Mint"
        : h.source === "rbi"
          ? "RBI"
          : h.source;

/**
 * News (PLAN.md 20.12; design NEWS_PAGE_AND_EVENT_REMINDERS §2): the next
 * 30 days' scheduled events and the market-moving headlines since the
 * previous session's close. Display only — nothing here reaches a trade.
 */
export default function NewsPage() {
  const now = useNow(30_000);
  return (
    <>
      <div className="panel-heading">
        <div>
          <p className="panel-title">News</p>
          <p className="panel-subtitle">
            Scheduled events and market-moving headlines, refreshed each minute.
            Information, not advice: nothing here opens, blocks or sizes a
            trade.
          </p>
        </div>
      </div>
      <Upcoming now={now} />
      <Headlines now={now} />
    </>
  );
}

function Upcoming({ now }: { now: number }) {
  const range = upcomingRange(now);
  const events = useQuery({
    queryKey: qk.events,
    queryFn: () => api.events(range.from, range.to),
    refetchInterval: 60_000,
  });
  return (
    <section className="panel news-upcoming">
      <p className="panel-title">Upcoming · next 30 days</p>
      {events.isError && (
        <p className="hint">Events: {message(events.error)}</p>
      )}
      {events.data !== undefined && events.data.length === 0 && (
        <p className="hint">Nothing scheduled in the next 30 days.</p>
      )}
      {events.data !== undefined && events.data.length > 0 && (
        <table className="data">
          <tbody>
            {events.data.map((e) => (
              <EventRow
                key={`${e.date}|${e.kind}|${e.title}`}
                event={e}
                now={now}
              />
            ))}
          </tbody>
        </table>
      )}
      <p className="hint">
        The calendar holds RBI policy decisions, the Union Budget and US Fed
        decisions. A time marked "usually" is the usual time, not one announced
        for this meeting.
      </p>
    </section>
  );
}

function EventRow({ event, now }: { event: MarketEvent; now: number }) {
  const at = eventInstant(event);
  const when =
    event.time === undefined
      ? "time not known"
      : event.timeBasis === "USUAL"
        ? `usually ${event.time}`
        : event.time;
  const happened = at !== null && at <= now;
  return (
    <tr className={happened ? "news-past" : undefined}>
      <td className="mono">{shortDate(event.date)}</td>
      <td className="mono">{when}</td>
      <td>
        <span className="chip chip-muted">{KIND_LABEL[event.kind]}</span>{" "}
        {event.title}
      </td>
      <td className="mono">
        {at === null
          ? dayLabel(event.date, now)
          : happened
            ? `happened ${countdown(at, now)}`
            : countdown(at, now)}
      </td>
      <td>
        <a href={event.source} target="_blank" rel="noreferrer">
          source
        </a>
      </td>
    </tr>
  );
}

function Headlines({ now }: { now: number }) {
  const news = useQuery({
    queryKey: qk.marketNews,
    queryFn: api.marketNews,
    refetchInterval: 60_000,
  });
  const [off, setOff] = useState<ReadonlySet<NewsCategory>>(new Set());
  const toggle = (c: NewsCategory) => {
    setOff((prev) => {
      const next = new Set(prev);
      if (next.has(c)) next.delete(c);
      else next.add(c);
      return next;
    });
  };
  return (
    <section className="panel news-headlines">
      <p className="panel-title">Headlines · since the last close</p>
      <div className="news-chips">
        {CHIPS.map((c) => (
          <button
            key={c}
            type="button"
            className={`chip ${off.has(c) ? "chip-muted" : "chip-live"}`}
            aria-pressed={!off.has(c)}
            onClick={() => {
              toggle(c);
            }}
          >
            {c}
          </button>
        ))}
      </div>
      {news.isError && <p className="hint">Headlines: {message(news.error)}</p>}
      {news.data !== undefined && (
        <HeadlineList view={news.data} off={off} now={now} />
      )}
    </section>
  );
}

function HeadlineList({
  view,
  off,
  now,
}: {
  view: MarketNewsView;
  off: ReadonlySet<NewsCategory>;
  now: number;
}) {
  const shown = view.headlines.filter((h) =>
    h.categories.some((c) => !off.has(c)),
  );
  return (
    <>
      {view.failingFeeds.length > 0 && (
        <p className="neg">
          Not answering for over 30 minutes:{" "}
          {view.failingFeeds
            .map(
              (f) => `${f.feed} (since ${cardTime(f.since)} IST: ${f.error})`,
            )
            .join("; ")}
          .
        </p>
      )}
      {shown.length === 0 ? (
        <p className="hint">
          {view.headlines.length === 0
            ? "No market-moving headline since the last close."
            : "No headline in the categories chosen."}
        </p>
      ) : (
        <table className="data news-table">
          <tbody>
            {shown.map((h) => (
              <tr key={h.newsId}>
                <td className="mono">{cardTime(h.publishedAt)}</td>
                <td>
                  {isNew(h.publishedAt, now) && (
                    <span className="chip chip-pos">new</span>
                  )}{" "}
                  <a href={h.url} target="_blank" rel="noreferrer">
                    {h.title}
                  </a>
                  <div className="hint">
                    {sourceLabel(h)}
                    {h.alsoIn > 0 &&
                      ` · +${String(h.alsoIn)} source${h.alsoIn === 1 ? "" : "s"}`}
                    {" · "}
                    {h.categories.join(", ")}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="hint">
        {String(view.collected)} headlines collected since {cardTime(view.from)}{" "}
        IST; {String(view.leftOut)} left out as not market-moving (screeners,
        tip lists, press releases and other news). Titles and links only, from
        public RSS feeds.
      </p>
    </>
  );
}
