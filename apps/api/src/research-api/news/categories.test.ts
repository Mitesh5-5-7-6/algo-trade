import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { categorize, isNoise, stripPublisher } from "./categories.js";

/**
 * The rules on real headlines (PLAN.md 20.12; design §6): every title below
 * is read from fixtures/news-2026-12-04.json, never retyped.
 */
interface Row {
  feed: string;
  source: string;
  title: string;
  publishedAt: number;
}
const FIXTURE = (
  JSON.parse(
    readFileSync(
      new URL("./fixtures/news-2026-12-04.json", import.meta.url),
      "utf8",
    ),
  ) as { items: Row[] }
).items;

/** The fixture's items whose title starts with `start`; at least one. */
const rows = (start: string, feed?: string): Row[] => {
  const found = FIXTURE.filter(
    (r) => r.title.startsWith(start) && (feed === undefined || r.feed === feed),
  );
  if (found.length === 0) throw new Error(`not in the fixture: ${start}`);
  return found;
};

describe("categorize — the design's kept headlines (20.12)", () => {
  const kept: [string, string[], string?][] = [
    ["Monetary Policy Statement, 2026-27 Resolution", ["RBI/Fed"], "rbi-press"],
    ["Governor’s Statement, December 4, 2026", ["RBI/Fed"], "rbi-press"],
    ["RBI MPC meeting rate hike decision today", ["RBI/Fed"]],
    ["NIFTY50, SENSEX decline after opening higher", ["RBI/Fed", "India"]],
    ["Nifty IT index jumps over 2%", ["Sectors", "Stocks"]],
    ["Dollar heads for sixth weekly gain", ["RBI/Fed", "Global"]],
    ["Rupee inches higher, forward premiums dip", ["RBI/Fed", "India"]],
    ["Reliance Industries Faces Three Target Price Cuts", ["Stocks"]],
    ["Stock market outlook today, 4 Dec", ["Global", "India"]],
    ["Oil inches up after more than 2% drop", ["Global", "Commodities"]],
    ["L&T bags mega order from GRSE", ["Stocks"]],
  ];
  for (const [start, categories, feed] of kept)
    it(`${start}… → ${categories.join(", ")}`, () => {
      for (const r of rows(start, feed))
        expect(categorize(r)).toEqual(categories);
    });
});

describe("categorize — the design's left-out headlines (20.12)", () => {
  const leftOut = [
    "The Walt Disney Company Appoints",
    "Galaxy Payroll Group Limited Received Nasdaq Notification",
    "Veeva Systems Inc. Announces Fiscal 2027 Third Quarter Results",
    "ITC Hotels Ltd marks its 50-year milestone",
    "Retail favourites! Reliance Industries, HDFC Bank among top 10 stocks",
    "Max Healthcare among 6 stocks showing White Marubozu Pattern",
    "Money Market Operations as on December 03, 2026",
    // The design names "Top stocks to buy today: …"; that title is not in
    // the window's export, and these two tip lists are.
    "Stocks to BUY, SELL or HOLD Today, December 04",
    "Top stocks to watch today",
    // Not market-moving, though a word looks it.
    "KISNA Diamond & Gold Jewellery",
    "IREDA signs USD 100 million undrawn five-year ECB facility",
    "BirlaNu gains both NCLT sanctions",
    "Airtel Money will join the FTSE 100",
    "Multibagger defence stock Paras Defence shares jump 11%",
  ];
  for (const start of leftOut)
    it(`${start}… → left out`, () => {
      for (const r of rows(start)) expect(categorize(r)).toEqual([]);
    });
});

describe("stripPublisher and isNoise (20.12)", () => {
  it("the publisher suffix is removed only from Google News items", () => {
    expect(
      stripPublisher(
        "Reliance Industries Faces Three Target Price Cuts - newskarnataka.com",
        "google-news:NSE:RELIANCE-EQ",
      ),
    ).toBe("Reliance Industries Faces Three Target Price Cuts");
    expect(stripPublisher("Gold falls - what next", "livemint-markets")).toBe(
      "Gold falls - what next",
    );
    expect(stripPublisher("No suffix here", "google-news:topic:opec")).toBe(
      "No suffix here",
    );
  });

  it("press releases, screeners and tip lists are noise", () => {
    expect(isNoise("Veeva Systems Inc. Announces Results - Nasdaq")).toBe(true);
    expect(isNoise("Acme Corp Raises Guidance - Business Wire")).toBe(true);
    expect(isNoise("HDFC Life among 4 stocks closing below 200-DMA")).toBe(
      true,
    );
    expect(isNoise("Stock Picks Today: Bank of Baroda, BPCL")).toBe(true);
    expect(isNoise("Nifty IT index jumps over 2%")).toBe(false);
  });

  it("an RBI release gets in only by the RBI rule", () => {
    expect(
      categorize({
        feed: "rbi-press",
        title: "Money Market Operations as on December 03, 2026",
      }),
    ).toEqual([]);
    // A release that would match India elsewhere is not India here.
    expect(
      categorize({
        feed: "rbi-press",
        title: "Reserve Bank releases data on India's GDP and inflation",
      }),
    ).toEqual(["RBI/Fed"]);
    expect(
      categorize({ feed: "rbi-press", title: "Rupee reference rate" }),
    ).toEqual([]);
  });

  it("every item of the commodities section is Commodities", () => {
    expect(
      categorize({ feed: "et-commodities", title: "Cardamom auction update" }),
    ).toEqual(["Commodities"]);
  });

  it("another country's inflation is Global, not India", () => {
    expect(
      categorize({
        feed: "et-markets",
        title: "US inflation cools in November",
      }),
    ).toEqual(["Global"]);
    expect(
      categorize({
        feed: "et-markets",
        title: "India's retail inflation eases",
      }),
    ).toEqual(["India"]);
  });
});
