import type { Db, Document } from "mongodb";
import type { BookDayResult, BookTrade } from "./day.js";
import { settingsFingerprint, type BookSettings } from "./settings.js";

/** The book's records, in the research database only (design §6.3). */
export const BOOK_COLLECTIONS = {
  signals: "virtual_book_signals",
  trades: "virtual_book_trades",
  days: "virtual_book_days",
} as const;

/** The last saved day's closing balance before `date`; the capital on the first. */
export async function openingBalance(
  db: Db,
  date: string,
  capital: number,
): Promise<number> {
  const last = await db
    .collection(BOOK_COLLECTIONS.days)
    .find({ date: { $lt: date }, closingBalance: { $type: "number" } })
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
): Promise<{ firstStartedAt: number; onTime: string[] }> {
  const doc = await db.collection(BOOK_COLLECTIONS.days).findOneAndUpdate(
    { date },
    { $setOnInsert: { firstStartedAt: now }, $addToSet: { onTime: candle } },
    { upsert: true, returnDocument: "after" },
  );
  return {
    firstStartedAt: (doc?.["firstStartedAt"] as number | undefined) ?? now,
    onTime: (doc?.["onTime"] as string[] | undefined) ?? [candle],
  };
}

/** The candles whose decisions ran on time, as recorded. */
export async function onTimeCandles(db: Db, date: string): Promise<string[]> {
  const doc = await db.collection(BOOK_COLLECTIONS.days).findOne({ date });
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
): Promise<void> {
  const replace = async (name: string, docs: readonly object[]) => {
    const collection = db.collection(name);
    await collection.deleteMany({ date });
    if (docs.length > 0) await collection.insertMany(docs.map((d) => ({ ...d })));
  };
  await replace(BOOK_COLLECTIONS.signals, result.signals);
  await replace(BOOK_COLLECTIONS.trades, result.trades);
  const money = result.trades.filter((t) => t.book === "MONEY");
  await db.collection(BOOK_COLLECTIONS.days).updateOne(
    { date },
    {
      $set: {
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
): Promise<{ trades: BookTrade[]; days: Document[] }> {
  const range: Document = {};
  if (from !== undefined) range["$gte"] = from;
  if (to !== undefined) range["$lte"] = to;
  const filter = Object.keys(range).length === 0 ? {} : { date: range };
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
