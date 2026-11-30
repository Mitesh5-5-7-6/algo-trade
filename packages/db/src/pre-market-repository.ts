import type { Db } from "mongodb";
import { PreMarketCheckSchema, type PreMarketCheck } from "@neelkanth/core";
import { COLLECTIONS } from "./collections.js";

/**
 * The pre-market check, one per trading day (PLAN.md 20.11). A second
 * attempt on the same day replaces the first: the latest reading is the one
 * worth keeping.
 */
export class PreMarketChecksRepository {
  private readonly collection;

  constructor(db: Db) {
    this.collection = db.collection(COLLECTIONS.preMarketChecks);
  }

  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ date: 1 }, { unique: true });
  }

  async save(check: PreMarketCheck): Promise<void> {
    const doc = PreMarketCheckSchema.parse(check);
    await this.collection.replaceOne({ date: doc.date }, doc, { upsert: true });
  }

  async findByDate(date: string): Promise<PreMarketCheck | null> {
    const doc = await this.collection.findOne(
      { date },
      { projection: { _id: 0 } },
    );
    return doc === null ? null : PreMarketCheckSchema.parse(doc);
  }

  /** The newest first. */
  async findRecent(limit: number): Promise<PreMarketCheck[]> {
    const docs = await this.collection
      .find({}, { projection: { _id: 0 } })
      .sort({ date: -1 })
      .limit(limit)
      .toArray();
    return docs.map((d) => PreMarketCheckSchema.parse(d));
  }
}
