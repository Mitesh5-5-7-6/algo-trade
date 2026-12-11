import {
  NEWS_CATEGORIES,
  type NewsCategory,
  type NewsItem,
} from "@neelkanth/core";
import { symbolsIn, topicsIn } from "./symbols.js";

/**
 * Which headlines move the market, and what they are about (PLAN.md 20.12;
 * design NEWS_PAGE_AND_EVENT_REMINDERS §6). Decided on the title alone at
 * read time, so a rule can change without rewriting stored items. A filter,
 * not a judgement of importance: a miss is fixed by a fixture and a rule,
 * never by guessing. Every rule here was checked against the 363 headlines
 * of fixtures/news-2026-12-04.json.
 */

/** The text after the last " - " of a Google News title: its publisher. */
export function stripPublisher(title: string, feed: string): string {
  if (!feed.startsWith("google-news")) return title;
  const at = title.lastIndexOf(" - ");
  return at > 0 ? title.slice(0, at).trim() : title;
}

const NOISE: readonly RegExp[] = [
  // Press releases carried by Google News under a wire's name.
  / - (Nasdaq|GlobeNewswire|Business Wire|PR Newswire|PRNewswire)$/i,
  // Screeners and technical lists.
  /\bamong (the )?(top )?\d+ stocks\b/i,
  /\bstocks (showing|closing (above|below)|hitting)\b/i,
  /\btop gainers (and|&) losers\b/i,
  // Tip lists.
  /\bstocks? to (buy|sell|hold|watch)\b/i,
  /\bstock (recommendations|picks)\b/i,
  /\brecommends \w+ stocks\b/i,
];

/** Always left out, whatever else matches. Tested on the title as collected. */
export function isNoise(title: string): boolean {
  return NOISE.some((p) => p.test(title));
}

const any = (title: string, patterns: readonly RegExp[]): boolean =>
  patterns.some((p) => p.test(title));

/** A market moving, in either direction. */
const MOVE =
  "(rise|rises|rising|rose|fall|falls|falling|fell|gain|gains|drop|drops|slump|slumps|rally|rallies|record|close|closes|futures|sell-?off|jump|jumps|surge|surges|tumble|tumbles|slide|slides|slips?|climbs?|sinks?|rebounds?|steady|flat|higher|lower|cues)";
/** `a` then `b`, or `b` then `a`, in one title. */
const near = (a: string, b: string): RegExp =>
  new RegExp(`\\b${a}\\b.*\\b${b}\\b|\\b${b}\\b.*\\b${a}\\b`, "i");

const CENTRAL_BANKS: readonly RegExp[] = [
  // "ECB" is also an external commercial borrowing; only with policy words.
  near(
    "(ECB|European Central Bank)",
    "(rates?|policy|Lagarde|hikes?|cuts?|inflation)",
  ),
  /\b(Bank of Japan|BOJ|Bank of England|BOE|PBoC|People's Bank of China)\b/,
];

/** On an RBI release only: what the policy day itself is called. */
const RBI_PRESS: readonly RegExp[] = [
  /\bmonetary policy\b/i,
  /\bGovernor.s Statement\b/i,
];

const GLOBAL: readonly RegExp[] = [
  near("(Wall St(reet|\\.)?)", MOVE),
  near("(S&P\\s?500|S&P|Dow Jones|Dow|Nasdaq)", MOVE),
  /\bDJIA\b/,
  near("(FTSE|DAX|Nikkei|Hang Seng|Kospi|Shanghai)", MOVE),
  /\bUS (inflation|CPI|jobs|payrolls|economy|GDP|recession|futures|stock futures|yields?)\b/i,
  /\b(non-?farm payrolls|jobs report)\b/i,
  /\bTreasury yields?\b/i,
  /\b(dollar index|DXY)\b/i,
  /^(US )?dollar\b/i,
  /\b(US|Trump|reciprocal|import|retaliatory|trade) tariffs?\b/i,
  /\btariffs? on\b/i,
  /\btrade (war|deal|pact|talks|agreement)\b/i,
  /\bsanctions (on|against)\b/i,
  /\b(ceasefire|geopolitical|Middle East)\b/i,
  /(?<!\b(price|talent|bidding|turf) )\bwar\b/i,
  /\bglobal (markets?|stocks|cues|sell-?off)\b/i,
  /\bAsian (markets?|stocks|shares)\b/i,
];

const INDIA: readonly RegExp[] = [
  // A Nifty sector index ("Nifty IT") is Sectors, not the market as a whole.
  /\bNifty\b(?! (IT|Pharma|Auto|Metal|FMCG|Realty|Energy|PSU Bank|Private Bank|Financial Services|Media|Infra|Oil)\b)/i,
  /\b(Sensex|NIFTY50|Bank Nifty|GIFT Nifty|India VIX|Dalal Street)\b/i,
  /\bIndian (stock )?(market|markets|stocks|equities|shares)\b/i,
  /\bstock market (today|outlook)\b/i,
  /(?<!\b(US|Asian|global|world|European) )\bstock markets? (inch|inches|rise|rises|fall|falls|open|opens|end|ends|close|closes|extend|extends|rebound|rebounds|trade|trades)\b/i,
  // Not another country's: "US inflation" is Global.
  /(?<!\b(US|U\.S\.|China|China's|Japan|Japan's|euro ?zone|UK|German|global) )\b(inflation|CPI|WPI|GDP|IIP|PMI)\b/i,
  /\bfiscal deficit\b/i,
  /\bGST (collections?|mop-?up)\b/i,
  /\btrade deficit\b/i,
  /\bbond yields?\b/i,
  /\bIndia bonds?\b/i,
  /\brupee\b/i,
  /\b(FIIs?|FPIs?|DIIs?)\b/,
  /\bforeign (institutional |portfolio )?investors?\b/i,
  /\bSEBI\b/i,
  /\b(Indian (firms|companies)|India Inc)\b.*\b(earnings|profits?)\b/i,
];

const COMMODITIES: readonly RegExp[] = [
  /\b(crude|Brent|WTI|OPEC\+?)\b/i,
  /^oil\b/i,
  /\boil prices?\b/i,
  /^(spot )?(gold|silver|copper)\b/i,
  near(
    "(gold|silver|copper)",
    `(prices?|rates?|futures|ounce|MCX|${MOVE.slice(1, -1)})`,
  ),
  /\bnatural gas\b/i,
  /\bmetal prices?\b/i,
];

const SECTOR =
  "(bank|banking|PSU bank|pharma|auto|metal|FMCG|realty|energy|oil (&|and) gas|telecom|infra|power|cement|defence|PSU)";
const SECTOR_GROUP = new RegExp(
  `\\b${SECTOR} (stocks|shares|sector|index|counters)\\b`,
  "gi",
);
/** "IT" only in capitals: "it shares" is not a sector. */
const IT_GROUP = /\bIT (stocks|shares|sector|index|counters)\b/g;
/** Words that may stand before a sector without naming a company. */
const SECTOR_QUALIFIERS = new Set([
  "Green",
  "Private",
  "Public",
  "Indian",
  "Top",
  "The",
  "Select",
]);
const NIFTY_INDEX =
  /\bNifty (Bank|IT|Pharma|Auto|Metal|FMCG|Realty|Energy|PSU Bank|Private Bank|Financial Services|Media|Infra|Oil (&|and) Gas)\b/i;

/**
 * A sector named as a group. A capitalised word before it is a company's
 * name ("Paras Defence shares", "Tata Power shares"), not the sector.
 */
function namesSector(title: string): boolean {
  if (NIFTY_INDEX.test(title)) return true;
  for (const pattern of [SECTOR_GROUP, IT_GROUP])
    for (const m of title.matchAll(pattern)) {
      const before = title.slice(0, m.index).trimEnd().split(/\s+/).pop() ?? "";
      // A name is one Title-case word: "Paras", "Tata" — not "BUY-rated".
      if (!/^[A-Z][a-z]+$/.test(before) || SECTOR_QUALIFIERS.has(before))
        return true;
    }
  return false;
}

const PRICE_WORDS: readonly RegExp[] = [
  /\b(results?|earnings|profit|loss)\b/i,
  /\bQ[1-4]\s*(FY\s*\d{2,4}\s*)?(results?|earnings|profit|numbers|update)\b/i,
  /\btarget( price)?\b/i,
  /\b(upside|upgrades?|downgrades?|rating|initiates|outperform|underperform|overweight|underweight)\b/i,
  /\b(buy|sell) calls?\b/i,
  /\b(jumps?|jumped|surges?|surged|rall(y|ies|ied)|rises?|rose|falls?|fell|slumps?|slumped|crash(es|ed)?|plunges?|plunged|soars?|soared|tumbles?|tumbled|slides?|slid|slips?|slipped|declines|declined|drops?|dropped|gains?|gained|climbs?|sinks?|dips?)\b/i,
  /\bblock deal\b/i,
  /\bstake\b/i,
  /\bpromoters?\b.*\b(buy|buys|sell|sells|shares|pledge)\b/i,
  /\b(acquisition|acquires?|merger|JV|joint venture)\b/i,
  /\b(bags?|secures?|awards?|gets?|wins?|won|receives?)\b.*\b(order|contract)\b/i,
  /\border (win|wins|worth)\b/i,
  /\b(penalty|probe|SEBI)\b/i,
  /\b(dividend|buyback|bonus|split)\b/i,
];

/**
 * The categories of a headline, in `NEWS_CATEGORIES` order; empty when it
 * is left out. Noise is always left out. An RBI release gets in only by the
 * RBI/Fed rule, so its routine notices ("Money Market Operations…") do not.
 */
export function categorize(
  item: Pick<NewsItem, "title" | "feed">,
): NewsCategory[] {
  if (isNoise(item.title)) return [];
  const title = stripPublisher(item.title, item.feed);
  const topics = topicsIn(title);
  const rbiFed =
    topics.includes("RBI") ||
    topics.includes("FED") ||
    any(title, CENTRAL_BANKS);
  if (item.feed === "rbi-press")
    return rbiFed || any(title, RBI_PRESS) ? ["RBI/Fed"] : [];
  const hit: Record<NewsCategory, boolean> = {
    "RBI/Fed": rbiFed,
    Global: any(title, GLOBAL),
    India: topics.includes("BUDGET") || any(title, INDIA),
    Commodities: item.feed === "et-commodities" || any(title, COMMODITIES),
    Sectors: namesSector(title),
    Stocks: symbolsIn(title).length > 0 && any(title, PRICE_WORDS),
  };
  return NEWS_CATEGORIES.filter((c) => hit[c]);
}
