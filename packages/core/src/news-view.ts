/**
 * The News page's read model (PLAN.md 20.12; design
 * docs/design/NEWS_PAGE_AND_EVENT_REMINDERS.md). Display only: nothing here
 * is read by the order path, risk, sizing or any strategy (Phase 20 D3).
 */

/** A feed with no answer for over 30 minutes, named on the page. */
export interface FailingFeed {
  feed: string;
  /** Its last answer; its first failure when it never answered. */
  since: number;
  /** Why the last attempt failed. */
  error: string;
}
