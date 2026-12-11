"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { qk } from "@/lib/query-keys";
import { bannerEvent, upcomingRange } from "@/lib/news";
import { useNow } from "@/components/level-bar";

/**
 * A timed event's reminder on every page (PLAN.md 20.12; design §2.3): from
 * 30 minutes before it to 30 minutes after, linking to the News tab. It
 * shares Upcoming's query, and shows nothing when that fails or holds none.
 */
export function EventBanner() {
  const now = useNow(30_000);
  const range = upcomingRange(now);
  const events = useQuery({
    queryKey: qk.events,
    queryFn: () => api.events(range.from, range.to),
    refetchInterval: 60_000,
  });
  if (events.data === undefined) return null;
  const shown = bannerEvent(events.data, now);
  if (shown === null) return null;
  const { event, minutes, after } = shown;
  const when =
    minutes === 0
      ? "now"
      : after
        ? `${String(minutes)} min ago`
        : `in ${String(minutes)} min`;
  return (
    <Link href="/news" className="event-banner">
      <strong>
        {event.title} at {event.time}
        {event.timeBasis === "USUAL" ? " (usually)" : ""}
      </strong>{" "}
      — {when}
    </Link>
  );
}
