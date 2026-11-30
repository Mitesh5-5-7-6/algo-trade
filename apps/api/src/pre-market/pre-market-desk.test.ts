import { describe, expect, it } from "vitest";
import {
  ALL_HEAVYWEIGHTS,
  type PreMarketCheck,
  type PreMarketQuote,
} from "@neelkanth/core";
import {
  INDIA_VIX,
  PreMarketDesk,
  type PreMarketDeskDeps,
} from "./pre-market-desk.js";

/** 2026-12-01 at an IST clock time. */
const at = (hh: number, mm: number): number =>
  Date.UTC(2026, 11, 1, hh, mm) - 19_800_000;

const NIFTY_FUT = "NSE:NIFTY26DECFUT";
const BANK_FUT = "NSE:BANKNIFTY26DECFUT";

function harness(over: Partial<PreMarketDeskDeps> = {}, futureMoves = true) {
  const asked: string[][] = [];
  const saved: PreMarketCheck[] = [];
  const told: PreMarketCheck[] = [];
  const errors: unknown[] = [];
  const quotes = (): Map<string, PreMarketQuote> => {
    const m = new Map<string, PreMarketQuote>();
    m.set(INDIA_VIX, { last: 13.4, prevClose: 13.1 });
    m.set("NSE:NIFTY50-INDEX", { last: 25_900, prevClose: 25_900 });
    m.set("NSE:NIFTYBANK-INDEX", { last: 64_000, prevClose: 64_000 });
    m.set(NIFTY_FUT, {
      last: futureMoves ? 26_090 : 26_000,
      prevClose: 26_000,
    });
    m.set(BANK_FUT, { last: futureMoves ? 64_300 : 64_200, prevClose: 64_200 });
    for (const s of ALL_HEAVYWEIGHTS) m.set(s, { last: 101, prevClose: 100 });
    return m;
  };
  const desk = new PreMarketDesk({
    readQuotes: (symbols) => {
      asked.push([...symbols]);
      return Promise.resolve(quotes());
    },
    futureOf: (u) => (u === "NIFTY" ? NIFTY_FUT : BANK_FUT),
    overnight: () => ({
      date: "2026-12-01",
      usDate: "2026-11-30",
      spxChangePct: 0.5,
      ndxChangePct: 0.7,
      source: "yahoo-chart",
    }),
    save: (c) => {
      saved.push(c);
      return Promise.resolve();
    },
    publish: (c) => {
      told.push(c);
      return Promise.resolve();
    },
    onError: (e) => errors.push(e),
    ...over,
  });
  return { desk, asked, saved, told, errors };
}

describe("PreMarketDesk (PLAN.md 20.11)", () => {
  it("reads once at 09:13 in one quotes call, keeps it and tells it once", async () => {
    const h = harness();
    await h.desk.tick(at(9, 12), "pre-open");
    expect(h.asked).toHaveLength(0);
    await h.desk.tick(at(9, 13), "pre-open");
    await h.desk.tick(at(9, 14), "pre-open");
    await h.desk.tick(at(9, 17), "open");
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]).toHaveLength(5 + ALL_HEAVYWEIGHTS.length); // VIX, 2 indices, 2 futures
    expect(h.asked[0]?.length).toBeLessThanOrEqual(50); // FYERS's limit a call
    expect(h.saved).toHaveLength(1);
    expect(h.told).toHaveLength(1);
    expect(h.told[0]?.basis).toBe("PRE_OPEN");
    expect(h.told[0]?.overall.verdict).toBe("ALIGNED_BULLISH");
  });

  it("tries once more at 09:16 when no future had a pre-open price, and tells that one", async () => {
    const h = harness({}, false);
    await h.desk.tick(at(9, 13), "pre-open");
    expect(
      h.saved[0]?.gaps.every((g) => g.verdict === "NO_PREOPEN_PRICE"),
    ).toBe(true);
    expect(h.told).toHaveLength(0);
    await h.desk.tick(at(9, 15), "open");
    expect(h.asked).toHaveLength(1);
    await h.desk.tick(at(9, 16), "open");
    expect(h.asked).toHaveLength(2);
    expect(h.told).toHaveLength(1);
    expect(h.told[0]?.basis).toBe("AT_OPEN");
    await h.desk.tick(at(9, 20), "open");
    expect(h.asked).toHaveLength(2);
  });

  it("does nothing on a closed day, or once the morning has passed", async () => {
    const h = harness();
    await h.desk.tick(at(9, 13), "closed");
    const late = harness();
    await late.desk.tick(at(9, 31), "open");
    expect(h.asked).toHaveLength(0);
    expect(late.asked).toHaveLength(0);
  });

  it("still keeps and tells a check when FYERS refuses, naming why", async () => {
    const h = harness({
      readQuotes: () =>
        Promise.reject(new Error("FYERS quotes refused (HTTP 401)")),
      overnight: () => undefined,
    });
    await h.desk.tick(at(9, 13), "pre-open");
    await h.desk.tick(at(9, 16), "open");
    expect(h.told).toHaveLength(1);
    expect(h.told[0]?.notes).toContain(
      "FYERS quotes failed: FYERS quotes refused (HTTP 401)",
    );
    expect(h.told[0]?.notes).toContain(
      "the day context (US overnight) has not arrived from the research service",
    );
    expect(h.errors.length).toBeGreaterThan(0);
  });

  it("starts again the next trading day", async () => {
    const h = harness();
    await h.desk.tick(at(9, 13), "pre-open");
    await h.desk.tick(at(9, 13) + 86_400_000, "pre-open");
    expect(h.told).toHaveLength(2);
    expect(h.told[1]?.date).toBe("2026-12-02");
  });
});
