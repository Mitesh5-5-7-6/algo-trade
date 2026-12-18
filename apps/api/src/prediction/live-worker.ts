import { parentPort, workerData } from "node:worker_threads";
import { buildPool } from "../odds/pool.js";
import { prepareLive } from "./live.js";
import type { PrepareRequest } from "./live-service.js";

/**
 * A day's models fitted in a thread of their own (PLAN.md 17.22 D3), so the
 * research service goes on answering. Started by `prepareInWorker`, which
 * ends it once it has answered. An error ends it too, and reaches the
 * service as the worker's error event.
 */
const { symbol, date, candles } = workerData as PrepareRequest;
parentPort?.postMessage(
  prepareLive(buildPool(candles, { planDate: date }), symbol, date),
);
