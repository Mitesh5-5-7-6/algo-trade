# News page, wider feeds and event reminders (PLAN.md 20.12)

Operator decisions 2026-12-04: approach A; then "every thing affect in
market" — global, national, sector, commodities — from free sources; then
the build order (1) news page, wider feeds, reminders; (2) AI brief and
event timers; (3) the wider calendar. **This document is part 1.** Parts 2
and 3 get their own designs.

Display and reminders only: nothing here can open, block, size or delay a
trade (Phase 20 D3, "never a trigger").

## 1. Why

On 2026-12-04 the RBI announced its policy decision at 10:00 IST (Livemint's
industry feed: "RBI delivers outsized 50 bps repo rate hike as inflation
risks grow"). At 10:00 a BANK NIFTY put was bought into it; the market
turned at 10:05 and the stop was hit at 10:08 for −₹6,164, which hit the
daily loss limit and blocked every entry after it. The system had the event
in its calendar and 26 RBI headlines in its store, and showed the operator
none of it. In the operator's words, news "is one major impact in trade",
and not only RBI: "every sector … global, national, industry, crude oil".

The operator wants to **see market-moving news and events in one place, be
reminded before scheduled events, and see the headlines as they arrive**.

## 2. Goals (part 1)

1. **Wider free feeds** (§5): more RSS section feeds and Google News topic
   searches, so global, India, commodity, sector and heavyweight news is
   collected, not only markets pages and the 11 heavyweights.
2. **A News tab** on the dashboard:
   - **Upcoming** — scheduled events (RBI policy, Union Budget, US Fed
     decision, as the calendar holds them today) from today through the
     next 30 days, each with its date, its time when known ("usually 10:00"
     or "10:00"), a countdown, and the page its date was read on. Today's
     past events stay listed, marked "happened N min ago".
   - **Headlines** — only market-moving headlines (§6), newest first, since
     the previous trading session's 15:30 close. Each shows its IST time,
     source, its categories, and links to the article on its source site.
     The same story from several feeds is shown once, "+2 sources". Category
     chips: **Global · India · Commodities · Sectors · Stocks · RBI/Fed**. A
     line says how many collected headlines were left out.
   - Refreshes itself every 60 seconds; headlines from the last 15 minutes
     are marked new. If a feed has not answered for over 30 minutes, the
     page says which.
3. **A reminder banner on every dashboard page** from 30 minutes before a
   timed event until 30 minutes after: "RBI policy decision at 10:00 — in
   15 min", then "— 10 min ago". It links to the News tab.
4. **A Telegram reminder** 15 minutes before each timed event, to the
   operations chat, once per event. **It rings and is not the first dropped
   when the queue is full**, without being sent as a WARNING (which in the
   catalogue means something is wrong).
5. **Faster collection around events**: the RSS section feeds are read every
   2 minutes from 15 minutes before a timed event until 30 minutes after it.
6. **Times on the calendar's events** (§7).

## 3. Non-goals (part 1)

- Any effect on trading. Pausing entries around events is a later, separate
  decision (a `SKIP_EVENT_DAY` lesson exists, 14.27; 20.5 is READY).
- AI of any kind: the brief, scenarios and post-event analysis are part 2;
  the category rules here are code. The morning read's AI (Gemini) failing
  with a 403 since 2026-12-04 is fixed by the operator's key in part 2.
- New kinds of scheduled event (India CPI and GDP, US CPI and jobs, F&O
  expiry, results dates): part 3.
- A paid news API. FYERS's API v3 has no news (its reference, updated
  2026-10-14, lists none; news is in its app and web only); the free APIs
  are delayed (NewsData.io: 12 hours) or tiny (Marketaux: 100 calls a day,
  3 articles each). RSS answers within minutes and is free.
- Article text. Titles and links only (D1).
- Changing the stored `topics` / `symbols` tags, which the learning system
  reads (§9).

## 4. Anti-goals — failure even if it works

- The RBI decision buried under noise (screeners, tip lists, US company
  press releases, lifestyle stories).
- A reminder at a time no page supports (§7).
- The learning system's inputs changed as a side effect (§9).
- Anything on the order path. The reminder runs in the trading process as
  the pre-market check does (`apps/api/src/pre-market/pre-market-desk.ts`):
  on the session tick, never awaited by a decision, a failure costing the
  reminder and nothing else.

## 5. The feeds

Each was checked to answer on 2026-12-04 (HTTP 200, items dated that day):

| Feed id               | URL                                                                                  | Kind    |
| --------------------- | ------------------------------------------------------------------------------------ | ------- |
| `et-economy`          | `https://economictimes.indiatimes.com/news/economy/rssfeeds/1373380680.cms`          | section |
| `et-commodities`      | `https://economictimes.indiatimes.com/markets/commodities/rssfeeds/1808152121.cms`   | section |
| `et-industry`         | `https://economictimes.indiatimes.com/industry/rssfeeds/13352306.cms`                | section |
| `et-forex`            | `https://economictimes.indiatimes.com/markets/forex/rssfeeds/1150221130.cms`         | section |
| `et-world`            | `https://economictimes.indiatimes.com/news/international/world-news/rssfeeds/858478126.cms` | section |
| `livemint-economy`    | `https://www.livemint.com/rss/economy`                                               | section |
| `livemint-companies`  | `https://www.livemint.com/rss/companies`                                             | section |
| `livemint-industry`   | `https://www.livemint.com/rss/industry`                                              | section |

They join the existing general feeds (`et-markets`, `et-stocks`,
`livemint-markets`, `rbi-press`): every 10 minutes 07:00–16:00 on weekdays,
hourly otherwise, and every 2 minutes in an event window (§2.5).

**Google News topic searches** (`googleNewsUrl`, India edition, `when:1d`),
a new feed kind `topic`, each id `google-news:topic:<slug>`, every 30
minutes 07:00–16:00 on weekdays, hourly otherwise — the heavyweight
queries' pace, not faster, because ~30 more queries at 10-minute pace would
be about 1,600 Google requests a day and invite throttling. The starting
list, by the category it feeds:

- Global: Wall Street stocks; US Federal Reserve; US inflation; US jobs
  report; Treasury yields; dollar index; China economy; tariffs trade war;
  geopolitical tensions markets
- India: Sensex Nifty; rupee dollar; FII DII; India inflation; India GDP;
  SEBI
- Commodities: crude oil price; gold price; OPEC
- Sectors: bank stocks India; IT stocks India; pharma stocks India; auto
  stocks India; metal stocks India; FMCG stocks India; realty stocks India;
  oil and gas stocks India; PSU stocks India; power stocks India

The builder checks each query answers before adding it, as was done for the
existing feeds, and drops one that does not. A query that starts failing
(e.g. HTTP 429 or 503) backs off to hourly and is reported on the page; it
never stops the other feeds.

## 6. "Market-moving" — categories

Decided by code, on the title alone, at read time (so the rules can change
without rewriting stored items). First remove the publisher suffix Google
News appends (`" - CNBC TV18"`, `" - Nasdaq"`): the text after the last
`" - "` on a `google-news:` item. Then a headline gets every category whose
rule matches; a headline with none is left out.

| Category      | Rule (keyword lists held by fixtures, extended by the builder)                                                                                                                                                                                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RBI/Fed`     | The RBI or FED topic patterns (`symbols.ts`), plus other major central banks: ECB, Bank of Japan, Bank of England, PBoC. For the `rbi-press` feed this is the **only** way in, so routine releases ("Money Market Operations as on …") are left out                                                                   |
| `Global`      | World markets: Wall Street, S&P 500, Dow Jones, Nasdaq (with a market-move word: rise, fall, gain, drop, slump, rally, record, close, futures, sell-off), FTSE, DAX, Nikkei, Hang Seng, Kospi, Shanghai; US economy: US inflation / CPI, jobs / payrolls, Treasury yields, dollar index; trade and conflict: tariff, trade war, sanctions, war, ceasefire, geopolitical |
| `India`       | The market as a whole: Nifty, Sensex, Bank Nifty, GIFT Nifty, India VIX, Dalal Street, "Indian market(s)/stocks/equities/shares", "stock market today/outlook"; the economy: inflation, CPI, WPI, GDP, IIP, PMI, fiscal deficit, Union Budget, GST collection, trade deficit, bond yields, rupee; flows: FII, FPI, DII; regulators: SEBI, government policy on markets |
| `Commodities` | Crude, Brent, WTI, OPEC, oil prices, gold, silver, copper, natural gas, metal prices; every item of `et-commodities`                                                                                                                                                                                              |
| `Sectors`     | A sector named as a group: bank / banking / PSU bank, IT, pharma, auto, metal, FMCG, realty, energy, oil & gas, telecom, infra, power, cement, defence — followed by stocks, shares, sector or index; or a Nifty sectoral index (Nifty IT, Nifty Bank, Nifty Pharma …)                                                    |
| `Stocks`      | The title itself names one of the 11 heavyweights by the existing whole-word rules **and** a price-moving word: results / earnings / profit / Q1–Q4, target price, upside, upgrade / downgrade, rating, buy / sell call, shares jump / surge / rally / rise / fall / slump / crash / plunge, block deal, stake, acquisition / merger, order win, penalty / probe / SEBI, dividend / buyback / bonus / split |

Always left out, whatever matches: stock screeners and technical lists
("among N stocks showing …", "stocks closing below …"), tip lists ("stocks
to buy today", "stocks to watch"), and press releases whose publisher
suffix is Nasdaq, GlobeNewswire, Business Wire or PR Newswire.

Only the 11 heavyweights count under `Stocks`: they move NIFTY and BANK
NIFTY; a small company's 11 % jump does not (builder's call, recorded).

**The fixtures** (builder's call, recorded): (a) a read-only export from the
research database's `news_items` of every item published from 2026-12-03
15:30 to 2026-12-04 10:30 IST — `feed`, `source`, `title` (in full),
`publishedAt`; (b) one verbatim copy of each new feed in §5, taken when it
is added. Saved under `apps/api/src/research-api/news/fixtures/`, as the
existing feed fixtures were. Nothing is retyped. The tests assert the
counts of the frozen files and these titles by name (shortened here with
"…", in full in the fixtures):

- **Kept:** "Monetary Policy Statement, 2026-27 Resolution of the Monetary
  Policy Committee…" (`RBI/Fed`); "RBI MPC meeting rate hike decision
  today… 50 bps announced…" (`RBI/Fed`); "NIFTY50, SENSEX decline after
  opening higher on Dec 4 ahead of RBI policy outcome…" (`India`,
  `RBI/Fed`); "Nifty IT index jumps over 2%; IT stocks HCL Tech, Tech
  Mahindra, TCS among top gainers…" (`Sectors`, `Stocks`); "Dollar heads for
  sixth weekly gain as bets on Fed tightening grow" (`Global`, `RBI/Fed`);
  "Rupee inches higher, forward premiums dip amid competing bets on RBI rate
  verdict" (`India`, `RBI/Fed`); "Reliance Industries Faces Three Target
  Price Cuts" (`Stocks`); "Stock market outlook today, 4 Dec:Sensex, Nifty
  prediction-DJIA, S&P, NASDAQ, GIFT Nifty…" (`India`, `Global`).
- **Left out:** "The Walt Disney Company Appoints … to Board of Directors -
  Nasdaq"; "Galaxy Payroll Group Limited Received Nasdaq Notification…";
  "Veeva Systems Inc. Announces Fiscal 2027 Third Quarter Results - Nasdaq";
  "ITC Hotels Ltd marks its 50-year milestone…"; "Retail favourites!
  Reliance Industries, HDFC Bank among top 10 stocks with highest retail
  holdings…"; "Max Healthcare among 6 stocks showing White Marubozu
  Pattern"; "Money Market Operations as on December 03, 2026"; "Top stocks
  to buy today: Stock market recommendations for December 4, 2026…".

The rules are a filter, not a judgement of importance. Their misses are
expected, and are fixed by adding a fixture and a rule, never by guessing.
Part 2's AI may later do better; this stays as the floor.

## 7. Event times

- `MarketEventSchema` (`packages/core/src/day-context.ts`) gains optional
  `time` (IST `HH:MM`), `timeBasis` (`USUAL` or `ANNOUNCED`) and `timeSource`
  (the page the time rests on); `market-events.json` also keeps
  `timeEvidence` (the quote). The date keeps its own `source`
  (`market-events.test.ts` requires RBI dates from rbi.org.in).
- **Usual times** (proposed to the operator 2026-12-04, not objected to;
  confirmed with this document's approval). RBI's website does not
  publish the Governor's statement time in advance; the government
  broadcaster (All India Radio, newsonair.gov.in) and the financial press
  report "10 am" on decision days. So every RBI decision gets `10:00`
  `USUAL`, resting on a past decision day's newsonair.gov.in page, and the
  page says "usually 10:00". The Union Budget gets its usual speech time
  the same way, from an official or government-broadcaster page. A US Fed
  decision is already stored on the next Indian session: `09:15`
  `USUAL` — the open — with the calendar's own note as its basis. An
  `ANNOUNCED` time read for a specific meeting replaces the usual one.
- **2027 dates for the existing kinds are added in part 1** (builder's
  call): the calendar ends on 2026-12-31, so without them Upcoming empties
  after the 10 December Fed decision. RBI's from its 2026-27 MPC schedule
  page, FOMC's from the Fed's 2027 calendar, the 2027 Budget only once an
  official page gives its date; `market-events.test.ts`'s range and counts
  are updated with them.
- A kind with no page supporting a usual time gets no time: listed under
  Upcoming by date, no banner, no Telegram.
- `MarketEventsRepository.upsert` uses `$setOnInsert`, so rows already
  stored would never receive a time; it must update an existing row's
  `time`, `timeBasis` and `timeSource` (matching on date, kind and title as
  now). A new read by date range serves Upcoming.

## 8. Where each part runs

- **Research service** (`apps/api/src/research-api/`): the new feeds and the
  `topic` kind (`news/feeds.ts`), their cadence and the event window
  (`news/scheduler.ts`, which reads the day's timed events); the categories
  (`news/`, a pure function with tests); `GET /events?from&to`; `GET /news`
  gains a market-moving view — kept items with their categories, grouped
  duplicates, the left-out count and any failing feed.
- **API relay** (`apps/api/src/control-plane/research-relay.ts`):
  `GET /research/events` and `GET /research/news`, the same relay and guard
  as `/research/odds`, tested in `research-relay.test.ts` as it is (the
  relay is not on the serverless surface and stays off it).
- **Trading process**: an event-reminder desk on the session tick, modelled
  on `PreMarketDesk`, reading today's timed events from the research
  service's `GET /events` (builder's call: the stored day context was built
  before events had times), publishing `EVENT_REMINDER`, which
  `notifications/catalogue.ts` sends to the operations chat (§2.4). Once per
  event per day.
- **Dashboard** (`apps/dashboard/`): `app/news/page.tsx`, "News" in
  `nav-tabs.tsx` after Signals; the banner in the shared layout; both on
  react-query polling every 60 s like the Signals page; pure helpers
  (countdown, banner window, grouping) in `src/lib/` with tests.

## 9. Found while designing

- **The learning system reads the morning read**: a signal's `newsWith`
  comes from its AI `stockTone`, over up to 120 headlines chosen tagged
  first, newest first (`morning-read.ts` `selectHeadlines`). The new feeds
  would crowd that pool and change what it reads. Builder's call: in part 1
  the morning read reads the items of the feeds it reads today (the
  existing general and heavyweight feeds) **plus any item whose title names
  a heavyweight, whatever feed stored it first** — a headline is stored once,
  under the first feed that saw it, and overnight a topic query may see a
  heavyweight story before the 07:00 heavyweight query does. The one
  accepted change: a heavyweight headline only a new feed carried now
  reaches the read too. Part 2 redesigns the AI reading.
- **Tagging fault:** `topicsIn` matches `\bNasdaq\b` on Google News's
  publisher suffix " - Nasdaq", so US company press releases are tagged
  `US_MARKETS` (12 on 2026-12-04, most of them this). Not fixed here (§3);
  §6 strips the suffix itself. Reported for a separate task.
- **Plan order:** 14.44 is IN PROGRESS with uncommitted work (with 14.43's,
  whose row says COMPLETE but is not committed) in the working tree. Builder's
  call: 20.12 is built on its own branch, `feat/news-page`, in a separate
  worktree off `feat/learning-system`'s HEAD, so those files stay untouched
  and nothing is mixed. There PLAN.md gets a 20.12 row, IN PROGRESS; 14.44 is
  paused (not actively implemented) until 20.12 is done, and since PLAN.md
  has no "paused" status the pause is recorded in 20.12's row. Files both
  touch (`runtime.ts`, `packages/core/src/index.ts`, `api-client.ts`,
  `query-keys.ts`, PLAN.md) are settled when the branches meet.
- **Conflict with PLAN.md, reported, decided by the operator:** §4 lets a
  track task (Phases 16–20) start only when the main line has finished its
  current task or waits on calendar time, and 14.44 (main line) is IN
  PROGRESS; §34 says nothing is ingested before 20.1's answers, whose row
  allows only the feeds named on 2026-11-28. The operator decided on
  2026-12-04 ("first add news section", "go ahead, start building part 1")
  to build 20.12 now and to add these free RSS sources. Recorded in the
  20.12 row and as a note on 20.1's row.

## 10. Approaches considered

- **A — News tab, banner, Telegram, faster collection, timed calendar.**
  Chosen 2026-12-04: a reminder only helps if it reaches the operator.
- **B — A panel on the Signals page**, refreshing, nothing else. Smaller;
  seen only on Signals; no reminder.
- **C — A plus events found by an AI from headlines.** Rejected for part 1:
  the calendar's rule is that every date is read on its page. Part 2 brings
  AI, with every point citing its headlines.
- **News source:** FYERS (no news in its API), a free news API (delayed or
  tiny), a paid one (from about $29 a month), or more RSS. RSS chosen: free,
  within minutes, already the pipeline's method.

## 11. Acceptance

- The §6 categories on the frozen fixtures: every named title kept or left
  out as listed, with the categories given; the left-out rules hold.
- Each new feed in §5 has a verbatim fixture and parses; `feeds.test.ts`
  holds the list; the scheduler gives section feeds 10-minute slots, 2-minute
  slots inside an event window and none for an untimed event, topic queries
  30-minute slots, and a failing query backs off without stopping others.
- The morning read selects only from its original feeds.
- `GET /events`, `GET /news` (market-moving view) and both relay routes
  tested.
- Every `time` in `market-events.json` has `timeBasis`, `timeSource` and
  `timeEvidence`; `market-events.test.ts` holds that; the upsert updating a
  stored row's time runs in `news-repositories.integration.test.ts` under
  `pnpm test:integration` (strict, not skipped).
- Reminder desk: fires once at T−15 for a timed event, never for an untimed
  one, nothing when the research service does not answer; the catalogue
  message rings and is not first to be dropped.
- Dashboard: helpers tested; `pnpm typecheck` and `pnpm build` pass; the
  News tab and the banner seen working in the running dashboard.

## 12. Left to the builder

Keyword lists beyond §6 (held by fixtures); the exact Google News query
strings within §5's list; response shapes; how the notifier rings a
reminder without a WARNING; the page's styling within the dashboard's
existing classes.
