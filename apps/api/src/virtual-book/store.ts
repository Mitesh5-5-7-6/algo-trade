import type { CandleInterval } from "@neelkanth/core";
import type { Db, Document } from "mongodb";
import type { BookDayResult, BookSignal, BookTrade } from "./day.js";
import { settingsFingerprint, type BookSettings } from "./settings.js";

/** The book's records, in the research database only (design §6.3). */
export const BOOK_COLLECTIONS = {
  signals: "virtual_book_signals",
  trades: "virtual_book_trades",
  days: "virtual_book_days",
} as const;

/**
 * One timeframe's records (17.15): each candle size is its own book. The
 * 5-minute book's records from before 17.15 carry no interval, so it finds
 * them by their absence too.
 */
export function intervalFilter(interval: CandleInterval): Document {
  return interval === "5m"
    ? { interval: { $in: ["5m", null] } }
    : { interval };
}

/** The last saved day's closing balance before `date`; the capital on the first. */
export async function openingBalance(
  db: Db,
  date: string,
  capital: number,
  interval: CandleInterval = "5m",
): Promise<number> {
  const last = await db
    .collection(BOOK_COLLECTIONS.days)
    .find({
      date: { $lt: date },
      closingBalance: { $type: "number" },
      ...intervalFilter(interval),
    })
    .sort({ date: -1 })
    .limit(1)
    .next();
  return typeof last?.["closingBalance"] === "number"
    ? last["closingBalance"]
    : capital;
}

/**
 * Note that the decision for `candle` ran at its close. The day's first
 * start is kept from the first call, so a restart does not move it.
 */
export async function markOnTime(
  db: Db,
  date: string,
  candle: string,
  now: number,
  interval: CandleInterval = "5m",
): Promise<{ firstStartedAt: number; onTime: string[] }> {
  const doc = await db.collection(BOOK_COLLECTIONS.days).findOneAndUpdate(
    { date, ...intervalFilter(interval) },
    {
      $setOnInsert: { firstStartedAt: now, interval },
      $addToSet: { onTime: candle },
    },
    { upsert: true, returnDocument: "after" },
  );
  return {
    firstStartedAt: (doc?.["firstStartedAt"] as number | undefined) ?? now,
    onTime: (doc?.["onTime"] as string[] | undefined) ?? [candle],
  };
}

/** The candles whose decisions ran on time, as recorded. */
export async function onTimeCandles(
  db: Db,
  date: string,
  interval: CandleInterval = "5m",
): Promise<string[]> {
  const doc = await db
    .collection(BOOK_COLLECTIONS.days)
    .findOne({ date, ...intervalFilter(interval) });
  return (doc?.["onTime"] as string[] | undefined) ?? [];
}

/**
 * Replace the day's signals and trades with this recompute of it, and
 * update its day record. Only `date`'s documents are touched.
 */
export async function saveDay(
  db: Db,
  date: string,
  result: BookDayResult,
  settings: BookSettings,
  interval: CandleInterval = "5m",
): Promise<void> {
  const own = { date, ...intervalFilter(interval) };
  const replace = async (name: string, docs: readonly object[]) => {
    const collection = db.collection(name);
    await collection.deleteMany(own);
    if (docs.length > 0)
      await collection.insertMany(docs.map((d) => ({ ...d, interval })));
  };
  await replace(BOOK_COLLECTIONS.signals, result.signals);
  await replace(BOOK_COLLECTIONS.trades, result.trades);
  const money = result.trades.filter((t) => t.book === "MONEY");
  await db.collection(BOOK_COLLECTIONS.days).updateOne(
    own,
    {
      $set: {
        interval,
        settings,
        fingerprint: settingsFingerprint(settings),
        closingBalance: result.closingBalance,
        moneyTrades: money.length,
        openMoneyTrades: money.filter((t) => t.grade.kind === "OPEN").length,
        shadowTrades: result.trades.length - money.length,
        savedAt: new Date(),
      },
    },
    { upsert: true },
  );
}

/** Every trade and day record from `from` to `to`, inclusive, oldest first. */
export async function loadBook(
  db: Db,
  from?: string,
  to?: string,
  interval: CandleInterval = "5m",
): Promise<{ trades: BookTrade[]; days: Document[] }> {
  const range: Document = {};
  if (from !== undefined) range["$gte"] = from;
  if (to !== undefined) range["$lte"] = to;
  const filter = {
    ...(Object.keys(range).length === 0 ? {} : { date: range }),
    ...intervalFilter(interval),
  };
  const trades = await db
    .collection(BOOK_COLLECTIONS.trades)
    .find(filter, { projection: { _id: 0 } })
    .sort({ date: 1, candle: 1 })
    .toArray();
  const days = await db
    .collection(BOOK_COLLECTIONS.days)
    .find(filter, { projection: { _id: 0 } })
    .sort({ date: 1 })
    .toArray();
  return { trades: trades as unknown as BookTrade[], days };
}

/** One day's signals, trades and day record, as the last save left them. */
export async function loadDay(
  db: Db,
  date: string,
  interval: CandleInterval = "5m",
): Promise<{ signals: BookSignal[]; trades: BookTrade[]; day: Document | null }> {
  const own = { date, ...intervalFilter(interval) };
  const read = (name: string) =>
    db
      .collection(name)
      .find(own, { projection: { _id: 0 } })
      .sort({ candle: 1 })
      .toArray();
  const [signals, trades, day] = await Promise.all([
    read(BOOK_COLLECTIONS.signals),
    read(BOOK_COLLECTIONS.trades),
    db.collection(BOOK_COLLECTIONS.days).findOne(own, { projection: { _id: 0 } }),
  ]);
  return {
    signals: signals as unknown as BookSignal[],
    trades: trades as unknown as BookTrade[],
    day,
  };
}
