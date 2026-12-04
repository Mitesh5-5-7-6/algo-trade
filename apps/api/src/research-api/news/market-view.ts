import {
  NEWS_CATEGORIES,
  type FailingFeed,
  type MarketHeadline,
  type MarketNewsView,
  type NewsCategory,
  type NewsItem,
} from "@neelkanth/core";
import { categorize, stripPublisher } from "./categories.js";

/** One story however it is punctuated or cased. */
const storyKey = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * The News page's headlines (PLAN.md 20.12; design §2.2, §6): the items of
 * the window that a category rule keeps, one row per story — its earliest
 * sighting, the other feeds and links that carried it counted in `alsoIn` —
 * newest first. Everything else is counted in `leftOut`, so
 * `collected = headlines + Σ alsoIn + leftOut`.
 */
export function marketView(
  items: readonly NewsItem[],
  window: { from: number; to: number },
  failingFeeds: readonly FailingFeed[],
): MarketNewsView {
  const inWindow = items.filter(
    (i) => i.publishedAt >= window.from && i.publishedAt < window.to,
  );
  const stories = new Map<
    string,
    {
      first: NewsItem;
      title: string;
      categories: Set<NewsCategory>;
      count: number;
    }
  >();
  let leftOut = 0;
  for (const item of inWindow) {
    const categories = categorize(item);
    if (categories.length === 0) {
      leftOut += 1;
      continue;
    }
    const title = stripPublisher(item.title, item.feed);
    const key = storyKey(title);
    const story = stories.get(key);
    if (story === undefined) {
      stories.set(key, {
        first: item,
        title,
        categories: new Set(categories),
        count: 1,
      });
      continue;
    }
    story.count += 1;
    for (const c of categories) story.categories.add(c);
    if (
      item.publishedAt < story.first.publishedAt ||
      (item.publishedAt === story.first.publishedAt &&
        item.newsId < story.first.newsId)
    ) {
      story.first = item;
      story.title = title;
    }
  }
  const headlines: MarketHeadline[] = [...stories.values()]
    .map((s) => ({
      newsId: s.first.newsId,
      title: s.title,
      url: s.first.url,
      source: s.first.source,
      feed: s.first.feed,
      publishedAt: s.first.publishedAt,
      categories: NEWS_CATEGORIES.filter((c) => s.categories.has(c)),
      alsoIn: s.count - 1,
    }))
    .sort(
      (a, b) =>
        b.publishedAt - a.publishedAt || a.newsId.localeCompare(b.newsId),
    );
  return {
    from: window.from,
    to: window.to,
    collected: inWindow.length,
    leftOut,
    headlines,
    failingFeeds: [...failingFeeds],
  };
}
