import { describe, expect, it } from "vitest";
import { istDayStart } from "@neelkanth/core";
import type { BookSignal, BookTrade } from "./day.js";
import { DEFAULT_BOOK_SETTINGS } from "./settings.js";
import { decisionWords, renderStatus } from "./status.js";

const DATE = "2026-12-09";
const at = (hhmm: string): number => {
  const [h, m] = hhmm.split(":").map(Number);
  return istDayStart(DATE) + ((h ?? 0) * 60 + (m ?? 0)) * 60_000;
};
const SETTINGS = {
  ...DEFAULT_BOOK_SETTINGS,
  tradeSides: ["CE", "PE"] as BookSignal["side"][],
};

const ALL_PASS = {
  early: true,
  tightStop: true,
  oddsOk: true,
  cprOk: true,
  roomOk: true,
  three: true,
  all: true,
};

function signal(over: Partial<BookSignal> = {}): BookSignal {
  return {
    date: DATE,
    candle: "09:45",
    time: "09:50",
    side: "PE",
    entry: 26_028.95,
    stop: 26_058.37,
    t1: 25_999.53,
    t2: 25_970.11,
    t3: 25_940.69,
    atr: 25,
    odds: { targetFirst: 3_405, replays: 10_000, verdict: "EDGE" },
    reading: { cpr: "BEYOND", roomR: 2.4, roomRWithoutDayExtreme: 2.4 },
    check: ALL_PASS,
    onTime: true,
    contract: "NSE:NIFTY26D1526000PE",
    premium: null,
    skip: null,
    indexGrade: {
      kind: "OPEN",
      exitTs: null,
      exitPrice: null,
      gap: false,
      both: false,
      t1: false,
      t3: false,
    },
    money: "TAKEN",
    ...over,
  };
}

function trade(over: Partial<BookTrade> = {}): BookTrade {
  return {
    book: "MONEY",
    basis: "PREMIUM",
    date: DATE,
    candle: "09:45",
    side: "PE",
    filtersPass: true,
    contract: "NSE:NIFTY26D1526000PE",
    lots: 1,
    qty: 65,
    entry: 120.5,
    stop: 106.2,
    t1: 134.8,
    t2: 149.1,
    t3: 163.4,
    grade: {
      kind: "OPEN",
      exitTs: null,
      exitPrice: null,
      gap: false,
      both: false,
      t1: true,
      t3: false,
    },
    grossR: null,
    charges: null,
    pnl: null,
    balanceAfter: null,
    ...over,
  };
}

describe("decisionWords (why a plan was or was not bought, in plain words)", () => {
  it("names each failed condition with its value", () => {
    const s = signal({
      odds: { targetFirst: 2_200, replays: 10_000, verdict: "NO_EDGE" },
      stop: 26_078.95, // 50 points on an ATR of 25: 2 ATR
      check: { ...ALL_PASS, tightStop: false, oddsOk: false, three: false, all: false },
      money: "RULE",
    });
    expect(decisionWords(s, SETTINGS)).toBe(
      "no signal: stop 2.00 ATR > 1.5; odds 22% < 30%",
    );
  });
  it("a three-condition plan stopped by the chart filters names each filter", () => {
    const s = signal({
      reading: { cpr: "WRONG_SIDE", roomR: 0.712, roomRWithoutDayExtreme: 0.712 },
      check: { ...ALL_PASS, cprOk: false, roomOk: false, all: false },
      money: "RULE",
    });
    expect(decisionWords(s, SETTINGS)).toBe(
      "not bought: wrong side of the CPR; room 0.7R < 1R",
    );
  });
  it("says why a passing plan was not bought", () => {
    expect(decisionWords(signal({ money: "SIDE_BUSY" }), SETTINGS)).toBe(
      "not bought: already holding PE",
    );
    expect(decisionWords(signal({ money: "DAY_STOPPED" }), SETTINGS)).toBe(
      "not bought: day stopped after 2 losses",
    );
    expect(decisionWords(signal({ money: "NOT_ON_TIME" }), SETTINGS)).toBe(
      "not bought: closed before the book was running",
    );
    expect(decisionWords(signal({ money: "TAKEN" }), SETTINGS)).toBe("BOUGHT");
  });
});

describe("renderStatus (one file, rewritten after every candle)", () => {
  const signals = [
    signal({ candle: "09:40", side: "CE", money: "RULE",
      check: { ...ALL_PASS, oddsOk: false, three: false, all: false },
      odds: { targetFirst: 1_800, replays: 10_000, verdict: "NO_EDGE" } }),
    signal({ candle: "09:45", side: "PE", money: "TAKEN",
      premium: { iv: 13.2, delta: -0.45, gamma: 0.0012, entry: 120.5, stop: 106.2, t1: 134.8, t2: 149.1, t3: 163.4 } }),
  ];
  const trades = [
    trade(),
    trade({ book: "SHADOW", candle: "09:30", side: "CE", filtersPass: false,
      grade: { kind: "STOP", exitTs: at("10:05"), exitPrice: 80.1, gap: false, both: false, t1: false, t3: false },
      grossR: -1, pnl: -1_020 }),
  ];
  const text = renderStatus({
    date: DATE,
    updatedAt: at("09:51") + 7_000,
    settings: SETTINGS,
    openingBalance: 40_000,
    closingBalance: 40_000,
    signals,
    trades,
  });

  it("names its candle size in the title, each timeframe being its own book (17.15)", () => {
    expect(text.split("\n")[0]).toBe(`# Virtual book — ${DATE}`);
    const hourly = renderStatus({
      date: DATE,
      timeframe: "60m",
      updatedAt: at("09:51"),
      settings: SETTINGS,
      openingBalance: 40_000,
      closingBalance: 40_000,
      signals,
      trades,
    });
    expect(hourly.split("\n")[0]).toBe(
      `# Virtual book — ${DATE} · 60-minute candles`,
    );
  });

  it("opens with the time, the last candle, the balance and what is open", () => {
    expect(text).toContain("Updated 09:51:07 IST, after the 09:45 candle");
    expect(text).toContain("Balance ₹40,000");
    expect(text).toContain("Open money trades: 1");
  });
  it("lists the money trade with its contract, levels and state", () => {
    expect(text).toMatch(
      /\| 09:45 \| PE \| NSE:NIFTY26D1526000PE \| 1 \| 120\.5 \| 106\.2 \| 134\.8 \| 149\.1 \| 163\.4 \| open, T1 hit \|/,
    );
  });
  it("gives every candle its own section, newest first", () => {
    const at945 = text.indexOf("### 09:45 candle");
    const at940 = text.indexOf("### 09:40 candle");
    expect(at945).toBeGreaterThan(-1);
    expect(at940).toBeGreaterThan(at945);
  });
  it("details each side's plan: the decision, the levels, the Time Machine, every check", () => {
    const pe = text.slice(
      text.indexOf("#### PE (bearish) — BOUGHT"),
      text.indexOf("### 09:40 candle"),
    );
    expect(pe).toContain(
      "NIFTY plan: entry 26,028.95 · stop 26,058.37 (29.42 points, 1.18 ATR) · T1 25,999.53 · T2 25,970.11 · T3 25,940.69",
    );
    expect(pe).toContain("Time Machine: target first 34% of 10,000 replays (needs ≥ 30%) ✓");
    expect(pe).toContain("Before 14:30 ✓ · stop ≤ 1.5 ATR ✓");
    expect(pe).toContain("CPR: beyond ✓ · room to the next level 2.4R ✓ (needs ≥ 1R)");
    expect(pe).toContain(
      "Option NSE:NIFTY26D1526000PE: entry 120.5 · stop 106.2 · T1 134.8 · T2 149.1 · T3 163.4 (IV 13.2%, delta -0.45)",
    );
    expect(pe).toContain("Money book: 1 lot (65 qty), open, T1 hit");
    expect(text).toContain("#### CE (bullish) — no signal: odds 18% < 30%");
  });
  it("keeps the shadow book with its results", () => {
    expect(text).toMatch(/\| 09:30 \| CE \| failed \|.*\| stop 80\.1 at 10:05 \| -1\.00 \| ₹-1,020 \|/);
  });
});
