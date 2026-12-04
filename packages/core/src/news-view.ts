/**
 * The News page's read model (PLAN.md 20.12; design
 * docs/design/NEWS_PAGE_AND_EVENT_REMINDERS.md). Display only: nothing here
 * is read by the order path, risk, sizing or any strategy (Phase 20 D3).
 */

/** What a market-moving headline is about; a headline may be several. */
export const NEWS_CATEGORIES = [
  "RBI/Fed",
  "Global",
  "India",
  "Commodities",
  "Sectors",
  "Stocks",
] as const;
export type NewsCategory = (typeof NEWS_CATEGORIES)[number];

/** One story kept for the page: its earliest sighting, the others counted. */
export interface MarketHeadline {
  newsId: string;
  /** Without the publisher suffix Google News appends. */
  title: string;
  url: string;
  source: string;
  feed: string;
  publishedAt: number;
  categories: NewsCategory[];
  /** How many other feeds or links carried the same story. */
  alsoIn: number;
}

/** The headlines of a window that move the market, newest first. */
export interface MarketNewsView {
  from: number;
  to: number;
  /** Every item collected in the window. */
  collected: number;
  /** Items no category rule kept (noise included). */
  leftOut: number;
  headlines: MarketHeadline[];
  failingFeeds: FailingFeed[];
}

/** A feed with no answer for over 30 minutes, named on the page. */
export interface FailingFeed {
  feed: string;
  /** Its last answer; its first failure when it never answered. */
  since: number;
  /** Why the last attempt failed. */
  error: string;
}
