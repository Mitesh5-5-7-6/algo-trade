import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { NewsItem } from "@neelkanth/core";
import { marketView } from "./market-view.js";

const T = Date.parse("2026-12-04T09:00:00+05:30");
const MIN = 60_000;
const WINDOW = { from: T - 60 * MIN, to: T + 60 * MIN };

const item = (
  newsId: string,
  title: string,
  publishedAt: number,
  feed = "et-markets",
): NewsItem => ({
  newsId,
  source: feed.startsWith("google-news") ? "google-news" : "economictimes",
  feed,
  url: `https://example.org/${newsId}`,
  title,
  publishedAt,
  ingestedAt: publishedAt,
  symbols: [],
  topics: [],
});

describe("marketView (20.12)", () => {
  it("the same story from three feeds is one headline with alsoIn 2", () => {
    const view = marketView(
      [
        item(
          "b",
          "Nifty IT index jumps over 2%; IT stocks rally - Livemint",
          T,
          "google-news:NSE:TCS-EQ",
        ),
        item(
          "a",
          "Nifty IT index jumps over 2%; IT stocks rally",
          T - 5 * MIN,
          "livemint-markets",
        ),
        item(
          "c",
          "Nifty IT index jumps over 2%; IT stocks rally - Livemint",
          T + MIN,
          "google-news:NSE:INFY-EQ",
        ),
      ],
      WINDOW,
      [],
    );
    expect(view.headlines).toEqual([
      {
        newsId: "a",
        title: "Nifty IT index jumps over 2%; IT stocks rally",
        url: "https://example.org/a",
        source: "economictimes",
        feed: "livemint-markets",
        publishedAt: T - 5 * MIN,
        categories: ["Sectors"],
        alsoIn: 2,
      },
    ]);
  });

  it("left out counts every collected item not shown; newest first", () => {
    const failing = [
      { feed: "et-world", since: T - 40 * MIN, error: "GET x answered 503" },
    ];
    const view = marketView(
      [
        item("1", "Sensex slips 200 points", T - 30 * MIN),
        item("2", "Rupee ends flat ahead of RBI policy", T),
        item("3", "Company X opens a new office", T - 10 * MIN),
        item("4", "HDFC Life among 4 stocks closing below 200-DMA", T),
        item(
          "5",
          "Sensex slips 200 points",
          T - 20 * MIN,
          "google-news:topic:sensex-nifty",
        ),
        item("6", "Too old: Sensex record", WINDOW.from - 1),
      ],
      WINDOW,
      failing,
    );
    expect(view.headlines.map((h) => h.newsId)).toEqual(["2", "1"]);
    expect(view.collected).toBe(5);
    expect(view.leftOut).toBe(2);
    expect(
      view.headlines.length +
        view.headlines.reduce((s, h) => s + h.alsoIn, 0) +
        view.leftOut,
    ).toBe(view.collected);
    expect(view.failingFeeds).toEqual(failing);
    expect(view).toMatchObject({ from: WINDOW.from, to: WINDOW.to });
  });

  it("on the 2026-12-03 15:30 to 2026-12-04 10:30 export: 363 collected, 126 kept as 113 stories", () => {
    const rows = (
      JSON.parse(
        readFileSync(
          new URL("./fixtures/news-2026-12-04.json", import.meta.url),
          "utf8",
        ),
      ) as {
        items: Omit<
          NewsItem,
          "newsId" | "url" | "ingestedAt" | "symbols" | "topics"
        >[];
      }
    ).items;
    const items = rows.map((r, i) =>
      item(String(i).padStart(4, "0"), r.title, r.publishedAt, r.feed),
    );
    const view = marketView(
      items,
      {
        from: Date.parse("2026-12-03T15:30:00+05:30"),
        to: Date.parse("2026-12-04T10:30:00+05:30"),
      },
      [],
    );
    expect(view.collected).toBe(363);
    expect(view.collected - view.leftOut).toBe(126);
    expect(view.leftOut).toBe(237);
    expect(view.headlines).toHaveLength(113);
    const rbi = view.headlines.find((h) =>
      h.title.startsWith("Monetary Policy Statement, 2026-27"),
    );
    expect(rbi?.categories).toEqual(["RBI/Fed"]);
  });
});
