import { describe, expect, it } from "vitest";
import { FeedHealth } from "./feed-health.js";

const MIN = 60_000;
const T = Date.parse("2026-12-04T10:00:00+05:30");
const ok = (feed: string) => ({ feed, read: 5, kept: 1 });
const failed = (feed: string, error = "GET news.google.com answered 429") => ({
  feed,
  read: null,
  kept: 0,
  error,
});

describe("FeedHealth (20.12)", () => {
  it("a failing feed waits an hour; a success clears it", () => {
    const health = new FeedHealth();
    expect(health.due("q", T)).toBe(true); // never tried
    health.record(failed("q"), T);
    expect(health.due("q", T + 30 * MIN)).toBe(false);
    expect(health.due("q", T + 59 * MIN)).toBe(false);
    expect(health.due("q", T + 60 * MIN)).toBe(true);
    expect(health.due("other", T + 1)).toBe(true); // others keep their pace
    health.record(ok("q"), T + 60 * MIN);
    expect(health.due("q", T + 61 * MIN)).toBe(true);
  });

  it("a feed is reported failing after 30 minutes without an answer", () => {
    const health = new FeedHealth();
    health.record(ok("a"), T);
    health.record(failed("a", "GET a answered 503"), T + 10 * MIN);
    expect(health.failing(T + 30 * MIN)).toEqual([]);
    health.record(failed("a", "GET a answered 503"), T + 20 * MIN);
    expect(health.failing(T + 31 * MIN)).toEqual([
      { feed: "a", since: T, error: "GET a answered 503" },
    ]);

    // Never answered: failing since its first failure.
    health.record(failed("b"), T + 5 * MIN);
    health.record(failed("b", "timeout"), T + 40 * MIN);
    expect(health.failing(T + 36 * MIN).map((f) => f.feed)).toEqual(["a", "b"]);
    expect(health.failing(T + 41 * MIN)[1]).toEqual({
      feed: "b",
      since: T + 5 * MIN,
      error: "timeout",
    });

    health.record(ok("a"), T + 50 * MIN);
    expect(health.failing(T + 51 * MIN).map((f) => f.feed)).toEqual(["b"]);
  });
});
