/**
 * PLAN.md 14.32 — settle, once, every open option position whose contract has
 * expired, at its value at expiry: the same settlement the runtime now makes
 * by itself at boot and after each expiry, for a position the deployed
 * process cannot reach yet. A dry run unless --apply.
 *
 *   node --env-file=../../.env.local scripts/settle-expired.mts --dns=1.1.1.1            # show
 *   node --env-file=../../.env.local scripts/settle-expired.mts --dns=1.1.1.1 --apply    # write
 *
 * Writes, per settlement: the paper book entry and the order (the same values,
 * so reconciliation agrees), then closes the position and the trade through
 * the real Position and Trade Engines — never by hand-editing their rows.
 *
 * Run it while the market is closed, then RESTART the API before the next
 * open: the running process holds positions in memory and reloads them only
 * at boot.
 *
 * Refuses any database that is not a paper (or scratch) one.
 */
import dns from "node:dns";
import { randomUUID } from "node:crypto";
import { MongoClient } from "mongodb";
import {
  CandlesRepository,
  OrdersRepository,
  PaperBrokerOrdersRepository,
  PositionsRepository,
  TradeCardsRepository,
  TradesRepository,
} from "@neelkanth/db";
import { PositionEngine, TradeEngine } from "@neelkanth/engines";
import {
  expiryCloseTs,
  planExpirySettlements,
  // Built output, not src: Node type-stripping does not remap a .js
  // specifier onto a .ts file. Run `pnpm build` first.
} from "../dist/engines/expiry-settlement.js";

const args = new Map(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith("--"))
    .map((a) => {
      const [k, v] = a.replace(/^--/, "").split("=");
      return [k, v ?? "true"] as const;
    }),
);
const APPLY = args.has("apply");
const servers = args.get("dns");
if (servers !== undefined) dns.setServers(servers.split(","));

const uri = process.env["MONGO_URI"];
if (!uri) throw new Error("MONGO_URI is not set");
const client = new MongoClient(uri);
await client.connect();
const db = client.db();
const name = db.databaseName;
if (!/_paper$|^neelkanth_(it|ci)_/.test(name)) {
  await client.close();
  throw new Error(
    `refusing ${name}: settle-expired runs on a paper (or scratch) database only`,
  );
}

try {
  const positions = new PositionsRepository(db);
  const candles = new CandlesRepository(db);
  const cards = new TradeCardsRepository(db);
  const open = await positions.findOpen();
  const now = Date.now();
  const { settlements, skipped } = await planExpirySettlements({
    now,
    mode: "paper",
    positions: open,
    ports: {
      expiryOf: (symbol) => cards.expiryOfContract(symbol),
      indexCloseOn: async (index, expiry) => {
        const close = expiryCloseTs(expiry);
        const bars = await candles.findRange(
          index,
          "1m",
          close - 30 * 60_000,
          close,
        );
        return bars.at(-1)?.close ?? null;
      },
    },
  });

  console.log(`${name}: ${String(open.length)} open position(s)`);
  for (const s of skipped) console.log(`  SKIPPED ${s.symbol}: ${s.reason}`);
  for (const s of settlements) {
    const pnl =
      (s.value - s.position.avgEntryPrice) *
      s.position.qty *
      (s.position.side === "LONG" ? 1 : -1);
    console.log(
      `  SETTLE ${s.position.symbol} ${s.position.side} ${String(s.position.qty)} @ ${s.position.avgEntryPrice.toFixed(2)}` +
        ` — ${s.index} closed ${String(s.indexClose)} on ${new Date(s.expiry + 19_800_000).toISOString().slice(0, 10)}` +
        ` → worth ${s.value.toFixed(2)}; realized ${pnl.toFixed(2)}`,
    );
  }
  if (settlements.length === 0) console.log("  nothing to settle");
  if (!APPLY) {
    console.log("\nDry run — nothing written. Add --apply to settle.");
  } else if (settlements.length > 0) {
    const orders = new OrdersRepository(db);
    const book = new PaperBrokerOrdersRepository(db);
    const trades = new TradesRepository(db);
    const errors: unknown[] = [];
    const onError = (error: unknown): void => {
      errors.push(error);
    };
    const positionEngine = new PositionEngine({
      ports: {
        writePosition: (p) => positions.upsert(p),
        publish: () => Promise.resolve(),
      },
      nextPositionId: () => `pos_${randomUUID()}`,
      onError,
    });
    positionEngine.hydrate(open);
    const tradeEngine = new TradeEngine({
      ports: {
        saveTrade: (t) => trades.save(t),
        loadOpenTrades: () => trades.findAllOpen(),
        findTradeByOrderId: (id) => trades.findByOrderId(id),
        resolvePositionId: (strategyId, symbol) =>
          positionEngine.getPosition(strategyId, symbol)?.positionId ?? null,
      },
      nextTradeId: () => `trd_${randomUUID()}`,
      onError,
    });
    await tradeEngine.hydrate();
    for (const s of settlements) {
      if (s.book !== null) await book.record(s.book);
      await orders.insert(s.order);
      await positionEngine.onOrderFilled(s.fill);
      await tradeEngine.onOrderFilled(s.fill);
    }
    if (errors.length > 0) {
      console.error("engine errors:", errors);
      process.exitCode = 1;
    }
    // Read back what was written: the proof, not the intention.
    for (const s of settlements) {
      const p = (await positions.findOpen()).find(
        (x) => x.positionId === s.position.positionId,
      );
      const t = await trades.findByOrderId(s.order.orderId);
      console.log(
        `  ${s.position.symbol}: position ${p === undefined ? "CLOSED" : "STILL OPEN"};` +
          ` trade ${t?.status ?? "NOT FOUND"} at ${String(t?.exitPrice)}, ${t?.exitReason ?? "-"}, net ${String(t?.netPnl)}`,
      );
    }
    console.log(
      "\nSettled. Restart the API before the next open so it reloads its positions.",
    );
  }
} finally {
  await client.close();
}
