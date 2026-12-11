import type { Db } from "mongodb";
import { MarketEventSchema, type MarketEvent } from "@neelkanth/core";
import { COLLECTIONS } from "./collections.js";

/**
 * Scheduled events by the Indian session they affect — RBI policy, the Union
 * Budget, US FOMC decisions (operator decision 2026-11-28) — RESEARCH
 * database only. Each with the page its date was read from. One row per
 * (date, kind, title): loading the calendar again adds nothing.
 */
export class MarketEventsRepository {
  private readonly collection;

  constructor(db: Db) {
    this.collection = db.collection(COLLECTIONS.marketEvents);
  }

  /**
   * Keeps the event; false when it was already kept. A time (PLAN.md 20.12)
   * is set on a row already kept too — the calendar gained times after its
   * dates were loaded, and a row is otherwise never rewritten.
   */
  async upsert(event: MarketEvent): Promise<boolean> {
    const { time, timeBasis, timeSource, ...rest } =
      MarketEventSchema.parse(event);
    const timed = time === undefined ? {} : { time, timeBasis, timeSource };
    const result = await this.collection.updateOne(
      { date: rest.date, kind: rest.kind, title: rest.title },
      {
        $setOnInsert: { ...rest },
        ...(time === undefined ? {} : { $set: timed }),
      },
      { upsert: true },
    );
    return result.upsertedCount === 1;
  }

  /**
   * The events from one IST date to another, both included: by date, then
   * time — an untimed event after the timed ones of its day — then title.
   */
  async between(from: string, to: string): Promise<MarketEvent[]> {
    const docs = await this.collection
      .find({ date: { $gte: from, $lte: to } }, { projection: { _id: 0 } })
      .toArray();
    return docs
      .map((doc) => MarketEventSchema.parse(doc))
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          (a.time ?? "99:99").localeCompare(b.time ?? "99:99") ||
          a.title.localeCompare(b.title),
      );
  }

  /** The events of one IST session date. */
  async onDate(date: string): Promise<MarketEvent[]> {
    const docs = await this.collection
      .find({ date }, { projection: { _id: 0 } })
      .sort({ kind: 1, title: 1 })
      .toArray();
    return docs.map((doc) => MarketEventSchema.parse(doc));
  }

  async count(): Promise<number> {
    return this.collection.countDocuments();
  }
}
