import { beforeEach, describe, expect, it, vi } from "vitest";
import { istDayStart, type Candle } from "@neelkanth/core";
import { buildPool } from "../odds/pool.js";
import { previousTradingDay } from "../scanner/scan.js";
import { prepareLive, type LiveModels } from "./live.js";
import {
  LivePredictionService,
  LiveRefusal,
  type PrepareRequest,
} from "./live-service.js";
import { marketCandles, TEST_SYMBOL } from "./test-support.js";

const SLOW = 240_000;
const breathe = () => new Promise((done) => setImmediate(done));
beforeEach(async () => {
  await breathe();
});

const DATE = "2026-05-08"; // a Friday
const candles = marketCandles({
  seed: 4,
  fromDate: "2026-01-01",
  toDate: DATE,
  momentum: 0.25,
});
const start = istDayStart(DATE);
const history = candles.filter((b) => b.ts < start);
const today = candles.filter((b) => b.ts >= start);
const BELL = start + 555 * 60_000;
const STEP = 300_000;
const NO_HOLIDAYS = {
  holidays: new Set<string>(),
  specialSessions: new Set<string>(),
};
const MINUTE = 60_000;

/** A service on a clock the test moves, fitting only when the test says. */
function harness(
  over: {
    stored?: () => Candle[];
    holidays?: Set<string>;
    fit?: (request: PrepareRequest) => Promise<LiveModels>;
  } = {},
) {
  let now = BELL + 10 * STEP + MINUTE;
  const opened: Array<() => void> = [];
  const failed: Array<(error: Error) => void> = [];
  const loads = vi.fn((symbol: string, date: string) =>
    Promise.resolve(
      (over.stored ?? (() => history))().filter(
        (b) => b.symbol === symbol && b.ts < istDayStart(date),
      ),
    ),
  );
  const prepare = vi.fn(
    over.fit ??
      ((request: PrepareRequest) =>
        new Promise<LiveModels>((resolve, reject) => {
          opened.push(() => {
            resolve(
              prepareLive(
                buildPool(request.candles, { planDate: request.date }),
                request.symbol,
                request.date,
              ),
            );
          });
          failed.push(reject);
        })),
  );
  const calendar = {
    ...NO_HOLIDAYS,
    holidays: over.holidays ?? new Set<string>(),
  };
  const service = new LivePredictionService({
    history: loads,
    now: () => now,
    calendar,
    dayBefore: (date) =>
      previousTradingDay(date, calendar.holidays, calendar.specialSessions),
    prepare,
  });
  return {
    service,
    loads,
    prepare,
    at: (ts: number) => {
      now = ts;
    },
    get now() {
      return now;
    },
    /** Lets the fit that was started finish, and its answer land. */
    fitted: async () => {
      for (const open of opened.splice(0)) open();
      await breathe();
    },
    fail: async (message: string) => {
      for (const reject of failed.splice(0)) reject(new Error(message));
      await breathe();
    },
  };
}

describe("today's predictions, served (17.22)", () => {
  it(
    "are PREPARING until the day's models are fitted, which happens once (D3)",
    async () => {
      const h = harness();
      const first = await h.service.today(TEST_SYMBOL, today.slice(0, 11));
      expect(first).toEqual({
        status: "PREPARING",
        symbol: TEST_SYMBOL,
        date: DATE,
        since: h.now,
      });
      h.at(h.now + MINUTE);
      expect(
        (await h.service.today(TEST_SYMBOL, today.slice(0, 11))).status,
      ).toBe("PREPARING");
      await h.fitted();
      const ready = await h.service.today(TEST_SYMBOL, today.slice(0, 11));
      expect(ready.status).toBe("READY");
      if (ready.status !== "READY") return;
      expect(ready.day.bars).toHaveLength(10);
      expect(h.prepare).toHaveBeenCalledTimes(1);
      expect(h.prepare.mock.calls[0]?.[0]).toMatchObject({
        symbol: TEST_SYMBOL,
        date: DATE,
      });
      expect(h.prepare.mock.calls[0]?.[0].candles).toHaveLength(history.length);
    },
    SLOW,
  );

  it(
    "keep an answer until a candle closes, and then move on",
    async () => {
      const h = harness();
      await h.service.today(TEST_SYMBOL, today.slice(0, 11));
      await h.fitted();
      const a = await h.service.today(TEST_SYMBOL, today.slice(0, 11));
      h.at(h.now + MINUTE);
      const b = await h.service.today(TEST_SYMBOL, today.slice(0, 11));
      expect(b).toBe(a);
      h.at(BELL + 11 * STEP + MINUTE);
      const c = await h.service.today(TEST_SYMBOL, today.slice(0, 12));
      expect(c).not.toBe(a);
      if (c.status !== "READY") throw new Error("not ready");
      expect(c.day.bars).toHaveLength(11);
      // The stored sessions are read once in ten minutes, not each time.
      expect(h.loads).toHaveBeenCalledTimes(1);
    },
    SLOW,
  );

  it("refuse a day the exchange is shut", async () => {
    const h = harness({ holidays: new Set([DATE]) });
    await expect(h.service.today(TEST_SYMBOL, today)).rejects.toThrow(
      new LiveRefusal(
        `${DATE} is not a trading day: there is nothing to predict today`,
      ),
    );
    expect(h.loads).not.toHaveBeenCalled();
  });

  it("refuse when the stored sessions miss the day before, and name it (D4)", async () => {
    const thursday = istDayStart("2026-05-07");
    const h = harness({ stored: () => history.filter((b) => b.ts < thursday) });
    await expect(h.service.today(TEST_SYMBOL, today)).rejects.toThrow(
      /end on 2026-05-06, and 2026-05-07 is missing/,
    );
    // Asked again within two minutes, it does not read a year again.
    h.at(h.now + MINUTE);
    await expect(h.service.today(TEST_SYMBOL, today)).rejects.toThrow(
      LiveRefusal,
    );
    expect(h.loads).toHaveBeenCalledTimes(1);
    h.at(h.now + 2 * MINUTE);
    await expect(h.service.today(TEST_SYMBOL, today)).rejects.toThrow(
      LiveRefusal,
    );
    expect(h.loads).toHaveBeenCalledTimes(2);
    expect(h.prepare).not.toHaveBeenCalled();
  });

  it("say a fit failed, and try again five minutes on", async () => {
    const h = harness();
    await h.service.today(TEST_SYMBOL, today.slice(0, 11));
    await h.fail("out of memory");
    await expect(
      h.service.today(TEST_SYMBOL, today.slice(0, 11)),
    ).rejects.toThrow(/could not be fitted: out of memory/);
    h.at(h.now + 4 * MINUTE);
    await expect(
      h.service.today(TEST_SYMBOL, today.slice(0, 11)),
    ).rejects.toThrow(/out of memory/);
    expect(h.prepare).toHaveBeenCalledTimes(1);
    h.at(h.now + 2 * MINUTE);
    expect(
      (await h.service.today(TEST_SYMBOL, today.slice(0, 11))).status,
    ).toBe("PREPARING");
    expect(h.prepare).toHaveBeenCalledTimes(2);
  });

  it("fit again when the stored sessions change, not before", async () => {
    let stored = history;
    const h = harness({ stored: () => stored });
    await h.service.today(TEST_SYMBOL, today.slice(0, 11));
    // Ten minutes on, the same sessions: the same models.
    h.at(h.now + 11 * MINUTE);
    await h.service.today(TEST_SYMBOL, today.slice(0, 11));
    expect(h.loads).toHaveBeenCalledTimes(2);
    expect(h.prepare).toHaveBeenCalledTimes(1);
    // A day added to the front of the store: fitted again.
    stored = history.slice(75);
    h.at(h.now + 11 * MINUTE);
    await h.service.today(TEST_SYMBOL, today.slice(0, 11));
    expect(h.prepare).toHaveBeenCalledTimes(2);
  });

  it(
    "read only the symbol's own 5-minute candles",
    async () => {
      const h = harness();
      await h.service.today(TEST_SYMBOL, today.slice(0, 11));
      await h.fitted();
      const other = today.map((b) => ({ ...b, symbol: "NSE:NIFTYBANK-INDEX" }));
      const minute = today.map((b) => ({ ...b, interval: "1m" as const }));
      const ready = await h.service.today(TEST_SYMBOL, [
        ...today.slice(0, 11),
        ...other,
        ...minute,
      ]);
      if (ready.status !== "READY") throw new Error("not ready");
      expect(ready.day.bars).toHaveLength(10);
    },
    SLOW,
  );
});
