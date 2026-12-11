# News page, wider feeds and event reminders (part 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A dashboard News tab with market-moving headlines from wider free feeds, upcoming scheduled events, a reminder banner and a ringing Telegram reminder 15 minutes before each timed event (PLAN.md 20.12).

**Architecture:** The research service collects more RSS feeds, categorizes headlines at read time, and serves `GET /events` and a market view of `GET /news`; the trading API relays both to the dashboard; the trading process runs an event-reminder desk off the order path that publishes `EVENT_REMINDER` to Telegram.

**Tech Stack:** TypeScript, Fastify, MongoDB, zod, vitest, Next.js + TanStack Query, pnpm + turbo.

**Spec:** `docs/design/NEWS_PAGE_AND_EVENT_REMINDERS.md`

## Global Constraints

- Display and reminders only: nothing new is read by the order path, risk, sizing or any strategy (Phase 20 D3).
- Titles and links only, never article text (D1).
- Stored `news_items.topics` / `symbols` and `topicsIn` / `symbolsIn` are not changed.
- The morning read selects from `GENERAL_FEEDS` + `HEAVYWEIGHT_FEEDS` items plus any item naming a heavyweight (spec §9).
- Every event `time` has `timeBasis`, `timeSource` and (in the JSON) `timeEvidence` quoted from the page; no time is ever filled from memory.
- Categories, exactly: `RBI/Fed`, `Global`, `India`, `Commodities`, `Sectors`, `Stocks`.
- Section feeds: 10-minute slots 07:00–16:00 weekdays, hourly otherwise, 2-minute slots from T−15 to T+30 of a timed event. Topic queries: 30-minute slots 07:00–16:00 weekdays, hourly otherwise; a failing one is retried no sooner than 60 minutes.
- Reminder: Telegram at T−15, once per event; banner from T−30 to T+30; page refresh 60 s; "new" = published in the last 15 minutes; "feed failing" = no answer for over 30 minutes.
- Built on branch `feat/news-page` in a worktree off `feat/learning-system` HEAD `9503753`; the uncommitted 14.43/14.44 files in `D:/new-demo` are never touched.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- The research service down or slow when the News tab or banner polls: the page shows the relay's 503 message, the banner shows nothing, nothing else on the page breaks. (Task 10)
- A restart of the trading process inside a reminder's window: at most one more Telegram message, never a stream; the notifier's `dedupeKey` holds it. (Task 8, Task 9)
- Google News answering 429/503 for some topic queries: those back off to hourly, other feeds keep their pace, the page names the failing feed. (Task 3, Task 4)
- The same story from four feeds: shown once with "+3 sources", not four rows. (Task 5)
- Weekend or holiday with no events and few headlines: Upcoming says "nothing scheduled in the next 30 days" only when that is true, headlines window starts at the previous weekday's 15:30. (Task 5, Task 10)

---

### Task 1: Event times on the calendar

**Files:**
- Modify: `packages/core/src/day-context.ts` (`MarketEventSchema`)
- Modify: `packages/db/src/market-events-repository.ts`
- Modify: `apps/api/src/research-api/news/market-events.ts`, `market-events.json`, `market-events.test.ts`
- Modify: `packages/db/src/news-repositories.integration.test.ts`
- Add: `docs/design/NEWS_PAGE_AND_EVENT_REMINDERS.md`, this plan; Modify: `docs/PLAN.md` (row 20.12)

**Interfaces:**
- Produces: `MarketEvent` gains `time?: string` (`/^\d{2}:\d{2}$/`), `timeBasis?: "USUAL" | "ANNOUNCED"`, `timeSource?: string`.
- Produces: `MarketEventsRepository.between(from: string, to: string): Promise<MarketEvent[]>` — dates inclusive, sorted by `date`, then `time` (untimed last), then `title`.
- Produces: `upsert` sets `time`, `timeBasis`, `timeSource` on an existing row (`$set`), the rest `$setOnInsert`; still returns true only when inserted.

- [ ] **Step 1:** Copy the spec and this plan into the worktree; add the PLAN.md §34 row `20.12 | News page, wider feeds and event reminders (part 1 of 3, operator 2026-12-04) | IN PROGRESS | — | Design docs/design/NEWS_PAGE_AND_EVENT_REMINDERS.md; started ahead of the main line and with new RSS sources by operator decision 2026-12-04 (design §9); 14.44 paused for it`, and append to 20.1's evidence: `Operator 2026-12-04: more free RSS sources added under 20.12 (design §5)`.
- [ ] **Step 2: Read the evidence.** Fetch the newsonair.gov.in page "RBI to announce monetary policy today; Governor Sanjay Malhotra to speak at 10 am" and quote the sentence giving 10 am; find a newsonair.gov.in or other government page giving the Union Budget speech time (11 am); for FOMC use the Fed calendar already cited, quoting its 2:00 p.m. statement time. A time with no page quote is not added.
- [ ] **Step 3: Write the failing tests** in `market-events.test.ts`:
  - `"every timed event names its basis, its source and the quote it rests on"` — for each event with `time`: `timeBasis` defined, `timeSource` matches `/^https:\/\//`, `timeEvidence.length > 0`.
  - `"RBI decisions are usually at 10:00 and a Fed decision is felt at the 09:15 open"` — every `RBI_POLICY` has `time "10:00"`, `timeBasis "USUAL"`; every `FOMC` has `"09:15"`, `"USUAL"`.
  - `"the date keeps its own source"` — RBI `source` still matches `^https://www.rbi.org.in/`.
  - In `news-repositories.integration.test.ts`: `"a reload adds the time to a row kept without one, and adds no row"`; `"between reads a date range in date and time order"`.
- [ ] **Step 4:** Run `pnpm --filter @neelkanth/api test -- market-events` — Expected: FAIL.
- [ ] **Step 5:** Implement the schema fields, the loader mapping (`timeEvidence` stays in the file), the upsert and `between`; add times to every `RBI_POLICY`, `UNION_BUDGET` (if Step 2 found a page) and `FOMC` entry; add the 2027 dates of RBI (from the 2026-27 MPC schedule page already cited, prid=62422) and FOMC (the Fed's 2027 calendar), each with its quote, and the 2027 Budget only if an official page gives its date; update `about`, `verifiedOn` and the range and counts `market-events.test.ts` pins.
- [ ] **Step 6:** Run `pnpm build && pnpm --filter @neelkanth/api test -- market-events && pnpm --filter @neelkanth/core test` — Expected: PASS. The integration cases need MongoDB (Task 12).
- [ ] **Step 7:** Commit `feat(news): event times on the calendar (20.12)`.

### Task 2: The wider feeds

**Files:**
- Modify: `apps/api/src/research-api/news/feeds.ts`, `feeds.test.ts`
- Create: `apps/api/src/research-api/news/fixtures/<feed-id>.xml` for the 8 section feeds, `gnews-topic.xml`

**Interfaces:**
- Produces: `Feed.kind: "general" | "heavyweight" | "section" | "topic"`.
- Produces: `SECTION_FEEDS: readonly Feed[]` — the 8 ids and URLs of spec §5, `kind: "section"`.
- Produces: `TOPIC_QUERIES: readonly { slug: string; query: string }[]` and `TOPIC_FEEDS: readonly Feed[]` — id `google-news:topic:<slug>`, url `googleNewsUrl(\`${query} when:1d\`)`, `kind: "topic"`, `source: "google-news"`.
- Produces: `MORNING_READ_FEEDS: ReadonlySet<string>` — ids of `GENERAL_FEEDS` and `HEAVYWEIGHT_FEEDS` only.

- [ ] **Step 1:** For each spec §5 query, fetch its URL once; drop any that does not answer 200 with items. Save each section feed's response verbatim as a fixture, and one topic response as `gnews-topic.xml`.
- [ ] **Step 2: Failing tests** in `feeds.test.ts`: `"the section feeds are the eight of the design"` (ids exact); `"each section fixture parses to dated, titled items"` (`parseRss(xml).length > 0`, every `title` non-empty, every `publishedAt` a number); `"topic feeds are Google News searches over the last day"` (every url contains `news.google.com/rss/search` and `when%3A1d`, ids unique); `"the morning read's feeds are the ones it read before"` (`MORNING_READ_FEEDS` has no `section` or `topic` id and every general and heavyweight id).
- [ ] **Step 3:** Run `pnpm --filter @neelkanth/api test -- feeds` — FAIL. **Step 4:** Implement. **Step 5:** Run again — PASS.
- [ ] **Step 6:** Commit `feat(news): economy, commodity, industry, forex and world feeds; topic searches (20.12)`.

### Task 3: Event windows, slots and feed health (pure)

**Files:**
- Create: `apps/api/src/research-api/news/event-windows.ts` + `.test.ts`
- Create: `apps/api/src/research-api/news/feed-health.ts` + `.test.ts`
- Modify: `scheduler.ts`, `scheduler.test.ts`, `collector.ts` (+ its test)

**Interfaces:**
- Produces: `interface EventWindow { from: number; to: number }`; `eventWindows(events: readonly MarketEvent[], date: string): EventWindow[]` (T−15 min to T+30 min, IST; untimed skipped); `inWindow(windows: readonly EventWindow[], now: number): boolean` (`from <= now < to`).
- Produces: `JOBS` gains `"topics"`; `slotFor(job: JobName, now: number, inEventWindow = false): string | null` — `general` in a window: `general:<date>:e<minute rounded down to 2>`; `topics`: like `general`'s hours but 30-minute (`m`) / hourly (`h`) slots; `SchedulerDeps.inEventWindow?: (now: number) => boolean`.
- Produces: `FeedResult.error?: string` (set when `read === null`).
- Produces: `interface FailingFeed { feed: string; since: number; error: string }` (exported from `@neelkanth/core`, Task 5's file); `class FeedHealth { record(result: FeedResult, now: number): void; due(feed: string, now: number): boolean; failing(now: number): FailingFeed[] }` — `due` false only when the feed's last attempt failed less than 60 min ago; `failing` lists feeds failing with no success for over 30 min (`since` = last success, or first failure when none).

- [ ] **Step 1: Failing tests:** `"a 10:00 event opens a window from 09:45 to 10:30 IST"`; `"an untimed event has no window"`; `"general feeds read every 2 minutes inside an event window"` (`slotFor("general", 09:46, true)` and `09:47` same slot, `09:48` new); `"topic queries every 30 minutes in market hours, hourly otherwise"`; `"a failing feed waits an hour; a success clears it"`; `"a feed is reported failing after 30 minutes without an answer"`; `"collectFeed says why a feed could not be read"`.
- [ ] **Step 2:** Run `pnpm --filter @neelkanth/api test -- event-windows feed-health scheduler collector` — FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(news): event windows, topic slots and feed health (20.12)`.

### Task 4: The service runs them; the morning read stays on its feeds

**Files:**
- Modify: `apps/api/src/research-api/news/service.ts` (+ a unit test with injected fetch and an in-memory DB stub or the integration suite), `apps/api/src/research-api/main.ts`
- Modify: `packages/db/src/news-items-repository.ts` (`NewsQuery.feedsOrSymbols`, see Step 1), `news-repositories.integration.test.ts`

**Interfaces:**
- Consumes: Task 2 lists, Task 3 functions.
- Produces: `NewsServiceDeps.feedHealth?: FeedHealth`; `NewsService.collectGeneral()` reads `GENERAL_FEEDS` + `SECTION_FEEDS` and, when the IST date changed, first reloads the day's windows via `MarketEventsRepository.onDate`; `NewsService.collectTopics(): Promise<FeedResult[]>` reads `TOPIC_FEEDS` whose `feedHealth.due` is true, `GOOGLE_SPACING_MS` apart; every collect records each result in `feedHealth`; the scheduler gets `topics` and `inEventWindow`.
- Produces: in `main.ts` one `FeedHealth` created before `registerResearchRoutes` and passed to both.

- [ ] **Step 1: Failing tests:** `"the general job reads the section feeds too"`; `"a topic query that failed is skipped until an hour has passed"`; `"the morning read reads its own feeds and any heavyweight headline"` (`NewsQuery.feedsOrSymbols?: readonly string[]` → `$or: [{ feed: { $in } }, { "symbols.0": { $exists: true } }]`; a topic-feed item naming HDFC Bank is read, a topic-feed item about crude is not); integration `"find filters by feed"`.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** Run `pnpm --filter @neelkanth/api test -- news` — PASS.
- [ ] **Step 5:** Commit `feat(news): collect the wider feeds, faster around events (20.12)`.

### Task 5: Categories and the market view

**Files:**
- Create: `packages/core/src/news-view.ts` (export from `index.ts`)
- Create: `apps/api/src/research-api/news/categories.ts` + `.test.ts`, `market-view.ts` + `.test.ts`
- Create: `apps/api/src/research-api/news/fixtures/news-2026-12-04.json`

**Interfaces:**
- Produces (core): `NEWS_CATEGORIES = ["RBI/Fed","Global","India","Commodities","Sectors","Stocks"] as const`; `type NewsCategory`; `interface MarketHeadline { newsId: string; title: string; url: string; source: string; feed: string; publishedAt: number; categories: NewsCategory[]; alsoIn: number }`; `interface MarketNewsView { from: number; to: number; collected: number; leftOut: number; headlines: MarketHeadline[]; failingFeeds: FailingFeed[] }`; `FailingFeed`.
- Produces: `stripPublisher(title: string, feed: string): string`; `isNoise(title: string): boolean`; `categorize(item: Pick<NewsItem, "title" | "feed">): NewsCategory[]` (empty = left out; noise always empty; `rbi-press` only `RBI/Fed`).
- Produces: `marketView(items: readonly NewsItem[], window: { from: number; to: number }, failingFeeds: readonly FailingFeed[]): MarketNewsView` — duplicates grouped by the normalized stripped title (lower-case, non-alphanumerics to spaces), the earliest published kept, `alsoIn` = the others; newest first.

- [ ] **Step 1: The fixture.** A read-only export (`--dns=1.1.1.1`, `neelkanth_research`, `find` only) of `news_items` with `publishedAt` from 2026-12-03 15:30 to 2026-12-04 10:30 IST, fields `feed, source, title, publishedAt`, sorted by `publishedAt`. The export script stays outside the repo.
- [ ] **Step 2: Failing tests** in `categories.test.ts`: one `it` per kept title of spec §6 asserting its exact categories (e.g. `categorize("Reliance Industries Faces Three Target Price Cuts")` → `["Stocks"]`), one per left-out title asserting `[]`; `"the publisher suffix is removed only from Google News items"`; `"an RBI release gets in only by the RBI rule"`. In `market-view.test.ts`: `"the same story from three feeds is one headline with alsoIn 2"`; `"left out counts every collected item not shown"` (`collected === headlines.length + alsoIn sum + leftOut`); `"newest first"`; on the fixture, pin `collected`, kept and left-out counts after reviewing the kept list by eye once.
- [ ] **Step 3:** Run `pnpm --filter @neelkanth/api test -- categories market-view` — FAIL. **Step 4:** Implement with the rules of spec §6. **Step 5:** PASS.
- [ ] **Step 6:** Commit `feat(news): market-moving categories and the market view (20.12)`.

### Task 6: Research routes

**Files:**
- Modify: `apps/api/src/research-api/routes.ts`, `routes.integration.test.ts`

**Interfaces:**
- Consumes: `between` (Task 1), `marketView` (Task 5), `readWindowStart` (`morning-read.ts`).
- Produces: `ResearchRoutesDeps.failingFeeds?: (now: number) => FailingFeed[]`.
- Produces: `GET /events?from=YYYY-MM-DD&to=YYYY-MM-DD` → `MarketEvent[]` (defaults: today to today + 30; span over 92 days → 400).
- Produces: `GET /news?view=market[&from&to]` → `MarketNewsView` (default `from` = `readWindowStart(today)`, `to` = now; loads up to 5,000); without `view` the route is unchanged.

- [ ] **Step 1: Failing tests:** `"events in a range, timed ones with their time"`; `"a range over 92 days is refused"`; `"the market view keeps market news and says how much it left out"`; `"the plain news list is unchanged"`.
- [ ] **Step 2–4:** FAIL → implement → `pnpm test:integration` PASS where MongoDB is reachable (Task 12).
- [ ] **Step 5:** Commit `feat(news): GET /events and the market view of /news (20.12)`.

### Task 7: The relay

**Files:** Modify `apps/api/src/control-plane/research-relay.ts`, `research-relay.test.ts`

**Interfaces:** Produces `GET /research/events` → research `GET /events`, `GET /research/news` → research `GET /news`, each forwarding the request's query string unchanged.

- [ ] **Step 1: Failing tests:** `"relays the events and the market news with their query"` (the fake fetch receives `/events?from=…&to=…` and `/news?view=market`, bearer set, body passed back); the "not configured" and "down" cases extended to both routes.
- [ ] **Step 2–4:** FAIL → implement → `pnpm --filter @neelkanth/api test -- research-relay` PASS.
- [ ] **Step 5:** Commit `feat(news): relay events and news to the dashboard (20.12)`.

### Task 8: A reminder that rings

**Files:**
- Modify: `apps/api/src/notifications/notifier.ts`, `telegram.ts`, `catalogue.ts` and their tests
- Modify: `packages/contracts/src/events.ts`

**Interfaces:**
- Produces: `Notification.ring?: boolean`; Telegram `disable_notification: severity === "INFO" && ring !== true`; when the queue is full a ringing INFO is ranked as WARNING.
- Produces: event `EVENT_REMINDER`, payload `{ date: string; time: string; kind: MarketEventKind; title: string; timeBasis: "USUAL" | "ANNOUNCED"; minutesTo: number; source: string; mode: TradeMode }`.
- Produces: catalogue sends it to operations as INFO with `ring: true`, `dedupeKey: reminder:<date>:<kind>:<time>`, not gated by `includeInfo`; title `"<title> at <time>[ (usually)] — in <minutesTo> min"`.

- [ ] **Step 1: Failing tests:** `"a ringing INFO is sent with sound"`; `"a full queue drops a plain INFO before a ringing one"`; `"an event reminder rings, goes once, and says when"`.
- [ ] **Step 2–4:** FAIL → implement → `pnpm --filter @neelkanth/api test -- notifications && pnpm --filter @neelkanth/contracts test` PASS.
- [ ] **Step 5:** Commit `feat(notifications): event reminders that ring (20.12)`.

### Task 9: The event-reminder desk

**Files:**
- Create: `apps/api/src/pre-market/event-reminder-desk.ts` + `.test.ts`
- Modify: `apps/api/src/signals/research-odds-client.ts` (+ test), `apps/api/src/engines/runtime.ts`, `apps/api/src/composition-root.ts`

**Interfaces:**
- Produces: `researchEventsClient(options: { url: string; token: string; timeoutMs?: number; fetch?: typeof fetch }): (date: string) => Promise<MarketEvent[]>` (calls `/events?from=<date>&to=<date>`, parses with `MarketEventSchema`).
- Produces: `class EventReminderDesk { constructor(deps: { readEvents(date: string): Promise<MarketEvent[]>; publish(r: EventReminderPayload): Promise<void>; onError(e: unknown, c: Record<string, unknown>): void; leadMinutes?: number }); tick(now: number): Promise<void> }` — loads a date's events once (after a failure, again no sooner than 5 min); publishes each timed event once when `t − 15 min <= now < t`.
- Produces: `startEngineRuntime` deps `fetchEvents?: (date: string) => Promise<MarketEvent[]>`; `void eventReminderDesk?.tick(now)` beside `preMarketDesk?.tick`.

- [ ] **Step 1: Failing tests:** `"reminds once, 15 minutes before"` (ticks at 09:44, 09:45, 09:50 → one publish, `minutesTo 15`); `"never for an untimed event"`; `"nothing when the research service fails, and asks again later"`; `"a new day loads its own events"`; client `"asks for one date and parses the events"`.
- [ ] **Step 2–4:** FAIL → implement → `pnpm --filter @neelkanth/api test -- event-reminder research-odds-client` PASS.
- [ ] **Step 5:** Commit `feat(news): reminders 15 minutes before each timed event (20.12)`.

### Task 10: Dashboard data and helpers

**Files:**
- Create: `apps/dashboard/src/lib/news.ts` + `news.test.ts`
- Modify: `apps/dashboard/src/lib/api-client.ts`, `query-keys.ts`

**Interfaces:**
- Produces: `api.events(from: string, to: string): Promise<MarketEvent[]>`, `api.marketNews(): Promise<MarketNewsView>`; `qk.events: ["research","events"]`, `qk.marketNews: ["research","news"]`.
- Produces: `eventInstant(e: MarketEvent): number | null`; `countdown(ts: number, now: number): string` ("in 15 min", "in 2 h 5 min", "in 6 days", "24 min ago"); `bannerEvent(events: readonly MarketEvent[], now: number): { event: MarketEvent; minutes: number; after: boolean } | null` (T−30..T+30, the nearest); `isNew(publishedAt: number, now: number): boolean` (< 15 min); `upcomingRange(now: number): { from: string; to: string }` (IST today to +30 days).

- [ ] **Step 1: Failing tests** for each helper at the boundaries (T−31 no banner, T−30 banner, T+30 banner, T+31 none; untimed never; two events → the nearer).
- [ ] **Step 2–4:** FAIL → implement → `pnpm --filter @neelkanth/dashboard test -- news` PASS.
- [ ] **Step 5:** Commit `feat(dashboard): news data and helpers (20.12)`.

### Task 11: The News tab and the banner

**Files:**
- Create: `apps/dashboard/src/app/news/page.tsx`, `apps/dashboard/src/components/event-banner.tsx`
- Modify: `apps/dashboard/src/components/nav-tabs.tsx` (News after Signals), `app-shell.tsx` (banner above `{children}`), `globals.css` if needed

**Interfaces:** Consumes Task 10.

- [ ] **Step 1:** Page: Upcoming panel (each event: date, "usually 10:00"/"10:00"/no time, countdown or "happened N min ago", link to `source`); Headlines panel with the six category chips (all on by default), each row: IST time, source, category tags, "+N sources", new mark, title linking to `url`; a line "N collected, M left out"; failing feeds named; `refetchInterval: 60_000`; errors shown as the Signals page shows them.
- [ ] **Step 2:** Banner: `useQuery` on today's events (60 s); renders `bannerEvent` as "RBI policy decision at 10:00 — in 15 min" linking to `/news`; nothing on error or when none.
- [ ] **Step 3:** Run `pnpm --filter @neelkanth/dashboard typecheck && pnpm --filter @neelkanth/dashboard build` — PASS.
- [ ] **Step 4:** Run the dashboard against the API and look at the News tab and the banner (use the `run` skill); fix what looks wrong.
- [ ] **Step 5:** Commit `feat(dashboard): the News tab and the event banner (20.12)`.

### Task 12: Acceptance and the board

- [ ] **Step 1:** Run `pnpm typecheck`, `pnpm test`, `pnpm check:plan`. Expected: all pass; note skipped integration suites.
- [ ] **Step 2:** Run `pnpm test:integration` where MongoDB and Redis are reachable (`docker compose -f docker-compose.test.yml up -d`). This machine has no Docker: if it cannot run here, say so and leave 20.12 IN PROGRESS with "strict integration not yet run".
- [ ] **Step 3:** Update the 20.12 row's evidence (files, test counts, what was not run) and status; commit `docs(plan): 20.12 evidence`.
