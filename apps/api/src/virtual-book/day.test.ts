import { describe, expect, it } from "vitest";
import { istDayStart, type Candle } from "@neelkanth/core";
import type { BlindWalkRow, BlindWalkSide } from "../odds/blind-walk.js";
import { runBookDay, type BookDayInput } from "./day.js";
import { netPnl } from "./money.js";
import { DEFAULT_BOOK_SETTINGS } from "./settings.js";

const INDEX = "NSE:NIFTY50-INDEX";
const DATE = "2026-12-07";
const at = (date: string, i: number): number =>
  istDayStart(date) + (555 + 5 * i) * 60_000;

function candle(
  symbol: string,
  date: string,
  i: number,
  o: number,
  h: number,
  l: number,
  c: number,
): Candle {
  return {
    symbol,
    interval: "5m",
    ts: at(date, i),
    open: o,
    high: h,
    low: l,
    close: c,
    volume: 0,
    source: "BROKER_HISTORICAL",
    ingestionVersion: 1,
  };
}

// The day before: CPR 25,850–25,916.67, S1 25,766.67, PDL 25,700.
const EARLIER = [
  candle(INDEX, "2026-12-04", 0, 25_900, 26_000, 25_900, 25_950),
  candle(INDEX, "2026-12-04", 1, 25_950, 25_950, 25_700, 25_950),
];
/** A steady fall: each bar 2 points lower, closing at its low. */
const closeAt = (i: number): number => 25_838 - 2 * i;
const DAY = Array.from({ length: 75 }, (_, i) =>
  candle(
    INDEX,
    DATE,
    i,
    closeAt(i) + 2,
    closeAt(i) + 5,
    closeAt(i),
    closeAt(i),
  ),
);

/** Premiums flat at 60, but for the bars named: a crash to 1 or a spike to 500. */
function optionBars(crash: readonly number[], spike: readonly number[]) {
  return (symbol: string): Candle[] =>
    Array.from({ length: 75 }, (_, i) =>
      candle(
        symbol,
        DATE,
        i,
        60,
        spike.includes(i) ? 500 : 60,
        crash.includes(i) ? 1 : 60,
        60,
      ),
    );
}

const PE_CONTRACT = {
  symbol: "NSE:NIFTY26D0825700PE",
  strike: 25_700,
  expiry: Date.parse("2026-12-08T15:30:00+05:30"),
  optionType: "PE" as const,
  lotSize: 65,
};
const CE_CONTRACT = {
  ...PE_CONTRACT,
  symbol: "NSE:NIFTY26D0825900CE",
  strike: 25_900,
  optionType: "CE" as const,
};

function side(
  kind: "LONG" | "SHORT",
  entry: number,
  targetFirst: number,
): BlindWalkSide {
  const dir = kind === "LONG" ? 1 : -1;
  return {
    side: kind,
    entry,
    stop: entry - dir * 20,
    target: entry + dir * 40,
    odds: {
      replays: 10_000,
      targetFirst,
      stopFirst: 10_000 - targetFirst,
      neither: 0,
      breakEven: 1 / 3,
      edgePoints: 0,
      verdict: "NEAR_BREAK_EVEN",
      fingerprint: "f",
    },
    outcome: { kind: "OPEN", after: "15:25" },
  };
}

/** A walk row at bar `i`: the PE plan passing the odds, the CE one not, unless asked. */
function row(
  i: number,
  passing: { ce?: boolean; pe?: boolean } = { pe: true },
): BlindWalkRow {
  const close = closeAt(i);
  const clock = (n: number) => {
    const m = 555 + 5 * n;
    return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  };
  return {
    bar: i,
    candle: clock(i),
    time: clock(i + 1),
    close,
    atr: 20,
    ce: side("LONG", close, passing.ce === true ? 3_500 : 0),
    pe: side("SHORT", close, passing.pe === true ? 3_500 : 0),
  };
}

function input(
  rows: BlindWalkRow[],
  over: Partial<BookDayInput> = {},
): BookDayInput {
  return {
    date: DATE,
    walk: { rows },
    day: DAY,
    earlier: EARLIER,
    basis: "PREMIUM",
    chooseContract: (_spot, s) => (s === "PE" ? PE_CONTRACT : CE_CONTRACT),
    optionBars: optionBars([18], [30]),
    onTime: () => true,
    settings: DEFAULT_BOOK_SETTINGS,
    openingBalance: 40_000,
    ...over,
  };
}

const money = (r: ReturnType<typeof runBookDay>) =>
  r.trades.filter((t) => t.book === "MONEY");
const shadow = (r: ReturnType<typeof runBookDay>) =>
  r.trades.filter((t) => t.book === "SHADOW");

describe("runBookDay", () => {
  it("one money trade per side: the second signal while the first is open is shadow only", () => {
    const result = runBookDay(input([row(5), row(6), row(20)]));
    expect(money(result).map((t) => t.candle)).toEqual(["09:40", "10:55"]);
    expect(shadow(result).map((t) => t.candle)).toEqual([
      "09:40",
      "09:45",
      "10:55",
    ]);
    const at0945 = result.signals.find(
      (s) => s.candle === "09:45" && s.side === "PE",
    );
    expect(at0945?.money).toBe("SIDE_BUSY");
    expect(money(result)[0]?.grade).toMatchObject({
      kind: "STOP",
      exitTs: at(DATE, 18),
    });
    expect(money(result)[1]?.grade).toMatchObject({
      kind: "T2",
      exitTs: at(DATE, 30),
      t3: true,
    });
  });

  it("picks the contract at the candle's own close, whatever its size (17.15)", () => {
    // An hourly candle: 09:40 to 10:40, its plans set at 10:40.
    const hourly = { ...row(5), time: "10:40" };
    const asked: number[] = [];
    runBookDay(
      input([hourly], {
        chooseContract: (_spot, s, when) => {
          asked.push(when);
          return s === "PE" ? PE_CONTRACT : CE_CONTRACT;
        },
      }),
    );
    expect(asked).toEqual([istDayStart(DATE) + (10 * 60 + 40) * 60_000]);
  });

  it("a side frees at the candle its trade exits in", () => {
    // The 09:40 trade is stopped inside the 10:55 bar; that candle's own signal is bought.
    const result = runBookDay(
      input([row(5), row(20)], { optionBars: optionBars([20], [30]) }),
    );
    expect(money(result).map((t) => t.candle)).toEqual(["09:40", "10:55"]);
    expect(money(result)[0]?.grade.exitTs).toBe(at(DATE, 20));
  });

  it("a candle not decided on time is never a money trade, but is shadowed", () => {
    const result = runBookDay(
      input([row(5), row(6)], { onTime: (c) => c !== "09:40" }),
    );
    expect(
      result.signals.find((s) => s.candle === "09:40" && s.side === "PE")
        ?.money,
    ).toBe("NOT_ON_TIME");
    expect(money(result).map((t) => t.candle)).toEqual(["09:45"]);
    expect(shadow(result).map((t) => t.candle)).toEqual(["09:40", "09:45"]);
  });

  it("the balance moves by net P&L, charges included", () => {
    const result = runBookDay(input([row(5), row(6), row(20)]));
    const trades = money(result);
    for (const t of trades) {
      expect(t.qty).toBe(t.lots * 65);
      expect(t.pnl).toBeCloseTo(
        netPnl(t.entry, t.grade.exitPrice ?? Number.NaN, t.qty),
        9,
      );
    }
    const total = trades.reduce((sum, t) => sum + (t.pnl ?? 0), 0);
    expect(result.closingBalance).toBeCloseTo(40_000 + total, 9);
    expect(trades.at(-1)?.balanceAfter).toBeCloseTo(result.closingBalance, 9);
    expect(trades[0]?.pnl).toBeLessThan(0);
    expect(trades[1]?.pnl).toBeGreaterThan(0);
  });

  it("CE is recorded, not traded, by default; traded when its side is set", () => {
    const loose = {
      ...DEFAULT_BOOK_SETTINGS,
      cprFilter: false,
      roomFilter: false,
    };
    const ce = row(8, { ce: true });
    const recorded = runBookDay(input([ce], { settings: loose }));
    expect(shadow(recorded).map((t) => t.side)).toEqual(["CE"]);
    expect(money(recorded)).toEqual([]);
    expect(recorded.signals.find((s) => s.side === "CE")?.money).toBe(
      "NOT_TRADED_SIDE",
    );
    const traded = runBookDay(
      input([ce], { settings: { ...loose, tradeSides: ["CE", "PE"] } }),
    );
    expect(money(traded).map((t) => t.side)).toEqual(["CE"]);
  });

  it("a plan failing a filter is shadowed, tagged, and not bought", () => {
    // 12:10 closes at 25,768, 1.33 points over S1 (25,766.67): room 0.07 R.
    const result = runBookDay(input([row(35)]));
    const signal = result.signals.find((s) => s.side === "PE");
    expect(signal?.check).toMatchObject({
      three: true,
      roomOk: false,
      all: false,
    });
    expect(signal?.money).toBe("RULE");
    expect(shadow(result)[0]?.filtersPass).toBe(false);
    expect(money(result)).toEqual([]);
  });

  it("a session with no day before it in the data refuses", () => {
    expect(() => runBookDay(input([row(5)], { earlier: [] }))).toThrow(
      /backfill/,
    );
  });

  it("INDEX basis grades on the index and keeps no rupees", () => {
    const result = runBookDay(input([row(5)], { basis: "INDEX" }));
    const [trade] = money(result);
    expect(trade).toMatchObject({
      basis: "INDEX",
      contract: null,
      pnl: null,
      grossR: 2,
    });
    // 25,828 − 40 = 25,788: the bar closing there, bar 25, reaches it.
    expect(trade?.grade).toMatchObject({ kind: "T2", exitTs: at(DATE, 25) });
    expect(result.closingBalance).toBe(40_000);
  });

  it("a contract with no bar at the candle is recorded and skipped", () => {
    const result = runBookDay(input([row(5)], { optionBars: () => [] }));
    expect(result.signals.find((s) => s.side === "PE")?.skip).toBe(
      "NO_PREMIUM_BAR",
    );
    expect(result.trades).toEqual([]);
  });
});

describe("the daily stop (operator 2026-12-08: stop the day after 2 losses)", () => {
  it("by default, once two money trades have closed at a loss, later signals are shadow only", () => {
    // 09:40 is stopped in the 09:45 bar, 09:45 in the 09:50 bar: two losses by 10:55.
    const result = runBookDay(
      input([row(5), row(6), row(20)], {
        optionBars: optionBars([6, 7], [30]),
      }),
    );
    expect(money(result).map((t) => t.candle)).toEqual(["09:40", "09:45"]);
    expect(money(result).every((t) => (t.pnl ?? 0) < 0)).toBe(true);
    expect(
      result.signals.find((s) => s.candle === "10:55" && s.side === "PE")
        ?.money,
    ).toBe("DAY_STOPPED");
    expect(shadow(result).map((t) => t.candle)).toEqual([
      "09:40",
      "09:45",
      "10:55",
    ]);
  });

  it("a loss counts once it has closed, never before: while it is open the side is busy", () => {
    // The 09:45 trade loses, but only in the 10:05 bar: at 09:50 it is open.
    const result = runBookDay(
      input([row(5), row(6), row(7)], {
        optionBars: optionBars([6, 10], [30]),
      }),
    );
    expect(
      result.signals.find((s) => s.candle === "09:50" && s.side === "PE")
        ?.money,
    ).toBe("SIDE_BUSY");
  });

  it("a win is not a loss: one of each leaves the book trading", () => {
    const result = runBookDay(
      input([row(5), row(6), row(20)], { optionBars: optionBars([6], [8]) }),
    );
    expect(money(result).map((t) => t.grade.kind)).toEqual([
      "STOP",
      "T2",
      "CLOSE",
    ]);
  });

  it("0 switches the stop off", () => {
    const off = { ...DEFAULT_BOOK_SETTINGS, maxLossesPerDay: 0 };
    const result = runBookDay(
      input([row(5), row(6), row(20)], {
        optionBars: optionBars([6, 7], [30]),
        settings: off,
      }),
    );
    expect(money(result).map((t) => t.candle)).toEqual([
      "09:40",
      "09:45",
      "10:55",
    ]);
  });

  it("on the INDEX basis a loss is a negative R", () => {
    // From 09:45 every bar wicks 30 points up: each PE plan is stopped in the bar after it.
    const wicks = DAY.map((b, i) =>
      i >= 6 ? { ...b, high: b.close + 30 } : b,
    );
    const result = runBookDay(
      input([row(5), row(6), row(7)], { basis: "INDEX", day: wicks }),
    );
    expect(money(result).map((t) => t.grossR)).toEqual([-1, -1]);
    expect(
      result.signals.find((s) => s.candle === "09:50" && s.side === "PE")
        ?.money,
    ).toBe("DAY_STOPPED");
  });
});
