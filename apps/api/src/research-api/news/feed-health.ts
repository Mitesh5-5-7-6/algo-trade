import type { FailingFeed } from "@neelkanth/core";
import type { FeedResult } from "./collector.js";

/** A feed whose last attempt failed is not asked again for an hour. */
const BACKOFF_MS = 60 * 60_000;
/** A feed with no answer for longer than this is named on the page. */
const FAILING_AFTER_MS = 30 * 60_000;

interface State {
  lastSuccess: number | null;
  /** The first failure since the last success; null when the last attempt answered. */
  failingSince: number | null;
  lastFailure: number | null;
  error: string;
}

/**
 * What each feed's last attempts did, in memory (PLAN.md 20.12; design §5).
 * A Google News query answering 429 backs off to hourly without slowing any
 * other feed, and a feed silent for over 30 minutes is reported.
 */
export class FeedHealth {
  private readonly feeds = new Map<string, State>();

  record(result: FeedResult, now: number): void {
    const state = this.feeds.get(result.feed) ?? {
      lastSuccess: null,
      failingSince: null,
      lastFailure: null,
      error: "",
    };
    if (result.read === null) {
      state.failingSince ??= now;
      state.lastFailure = now;
      state.error = result.error ?? "no answer";
    } else {
      state.lastSuccess = now;
      state.failingSince = null;
      state.lastFailure = null;
      state.error = "";
    }
    this.feeds.set(result.feed, state);
  }

  /** False only while the feed's last attempt failed less than an hour ago. */
  due(feed: string, now: number): boolean {
    const failure = this.feeds.get(feed)?.lastFailure ?? null;
    return failure === null || now - failure >= BACKOFF_MS;
  }

  /** Feeds failing now with no answer for over 30 minutes. */
  failing(now: number): FailingFeed[] {
    const out: FailingFeed[] = [];
    for (const [feed, s] of this.feeds) {
      if (s.failingSince === null) continue;
      const since = s.lastSuccess ?? s.failingSince;
      if (now - since > FAILING_AFTER_MS)
        out.push({ feed, since, error: s.error });
    }
    return out;
  }
}
