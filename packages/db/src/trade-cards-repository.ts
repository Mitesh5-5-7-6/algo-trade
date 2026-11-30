import type { Db } from "mongodb";
import {
  CardOddsSchema,
  TradeCardSchema,
  type CardOdds,
  type TradeCard,
} from "@neelkanth/core";
import { COLLECTIONS } from "./collections.js";

/**
 * `trade_cards`: what to trade for each approved entry (decided by the
 * operator 2026-11-18). Written once per signal by the runtime, read by the
 * dashboard; nothing in the order path reads it.
 */
export class TradeCardsRepository {
  private readonly collection;

  constructor(db: Db) {
    this.collection = db.collection(COLLECTIONS.tradeCards);
  }

  /** One card per signal: a second write of the same signal is ignored. */
  async insert(card: TradeCard): Promise<void> {
    const doc = TradeCardSchema.parse(card);
    await this.collection.updateOne(
      { signalId: doc.signalId },
      { $setOnInsert: doc },
      { upsert: true },
    );
  }

  /** The Time Machine's odds for a card, once they are known. */
  async setOdds(signalId: string, odds: CardOdds): Promise<void> {
    await this.collection.updateOne(
      { signalId },
      { $set: { odds: CardOddsSchema.parse(odds) } },
    );
  }

  /** The cards of these signals, newest first. */
  async findBySignalIds(signalIds: readonly string[]): Promise<TradeCard[]> {
    if (signalIds.length === 0) return [];
    const docs = await this.collection
      .find({ signalId: { $in: [...signalIds] } }, { projection: { _id: 0 } })
      .sort({ ts: -1 })
      .toArray();
    return docs.map((doc) => TradeCardSchema.parse(doc));
  }

  /**
   * When a contract expires, from the newest card that named it — for a
   * contract already gone from the instrument master (PLAN.md 14.32).
   */
  async expiryOfContract(contract: string): Promise<number | null> {
    const doc = await this.collection.findOne(
      { contract, expiry: { $type: "number" } },
      { projection: { _id: 0, expiry: 1 }, sort: { ts: -1 } },
    );
    const expiry = (doc as { expiry?: unknown } | null)?.expiry;
    return typeof expiry === "number" ? expiry : null;
  }

  /** Cards at or after `since`, newest first, at most `limit`. */
  async findSince(since: number, limit: number): Promise<TradeCard[]> {
    const docs = await this.collection
      .find({ ts: { $gte: since } }, { projection: { _id: 0 } })
      .sort({ ts: -1 })
      .limit(limit)
      .toArray();
    return docs.map((doc) => TradeCardSchema.parse(doc));
  }
}
