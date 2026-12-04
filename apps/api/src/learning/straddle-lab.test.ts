import { describe, expect, it } from "vitest";
import {
  IST_OFFSET_MS,
  type StraddleDay,
  type StraddlePoint,
  type StraddleRegime,
} from "@neelkanth/core";
import {
  callStats,
  forwardReadings,
  hourBand,
  labVerdict,
  straddleLab,
  tradesByRegime,
  tradingMinutesToExpiry,
  type LabBar,
  type LabReading,
} from "./straddle-lab.js";

/** Epoch ms of an IST time; 2026-12-03 is a Thursday. */
const at = (hhmm: string, day = 3, month = 12): number => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return Date.UTC(2026, month - 1, day, h, m) - IST_OFFSET_MS;
};

const point = (
  asOf: number,
  regime: StraddleRegime,
  over: Partial<StraddlePoint> = {},
): StraddlePoint => ({
  asOf,
  spot: 25_600,
  call: 150,
  put: 150,
  straddle: 300,
  vwap: 300,
  volume: 1,
  callOiChange: 1,
  putOiChange: 1,
  pcrChange: 1,
  iv: 0.15,
  regime,
  direction: null,
  reason: "",
  ...over,
});

const dayOf = (
  points: StraddlePoint[],
  over: Partial<StraddleDay> = {},
): StraddleDay => ({
  version: "1",
  underlying: "NIFTY",
  date: "2026-12-03",
  expiry: at("00:00", 8),
  expiryDay: false,
  strike: 25_600,
  lockedAt: at("09:20"),
  points,
  ...over,
});

/** Twelve 5m bars from `from`, each spanning spot ± `half`, closing at `close`. */
const hour = (
  from: number,
  spot: number,
  half: number,
  close = spot,
): LabBar[] =>
  Array.from({ length: 12 }, (_, i) => ({
    ts: from + i * 300_000,
    high: spot + half,
    low: spot - half,
    close: i === 11 ? close : spot,
  }));

describe("skill 5's lab (PLAN.md 14.43)", () => {
  it("counts trading minutes to the expiry's close, weekends skipped", () => {
    // Thu 10:00 → Tue 15:30: 330 + 375 (Fri) + 375 (Mon) + 375 (Tue).
    expect(tradingMinutesToExpiry(at("10:00"), at("00:00", 8))).toBe(1_455);
    expect(tradingMinutesToExpiry(at("14:30", 8), at("00:00", 8))).toBe(60);
  });

  it("sizes the next hour's band from the straddle: premium × √(60 ÷ minutes left)", () => {
    expect(hourBand(300, 1_500)).toBeCloseTo(300 * Math.sqrt(60 / 1_500), 12);
  });

  it("asks of each warm reading with a full hour after it whether the index stayed inside its band", () => {
    const band = hourBand(
      300,
      tradingMinutesToExpiry(at("10:00"), at("00:00", 8)),
    );
    const day = dayOf([
      point(at("09:40") + 900, "UNKNOWN"), // before 09:45: not asked
      point(at("10:00") + 900, "SIDEWAYS"),
      point(at("11:00") + 900, "TRENDING", { direction: "UP" }),
      point(at("14:35") + 900, "UNKNOWN"), // no full hour left
    ]);
    const bars = [
      ...hour(at("10:00"), 25_600, band * 0.9),
      ...hour(at("11:00"), 25_600, band * 1.1, 25_650),
      ...hour(at("14:35"), 25_600, 1).slice(0, 10),
    ];
    const r = forwardReadings(day, bars);
    expect(r.map((x) => [x.regime, x.inside, x.moveUp])).toEqual([
      ["SIDEWAYS", true, null],
      ["TRENDING", false, true],
    ]);
  });

  it("works out precision, base rate, lift and recall for a call", () => {
    const reading = (regime: StraddleRegime, inside: boolean): LabReading => ({
      session: "NIFTY|2026-12-03",
      underlying: "NIFTY",
      expiryDay: false,
      asOf: 0,
      regime,
      direction: null,
      pcrChange: null,
      inside,
      moveUp: null,
    });
    const rs = [
      reading("SIDEWAYS", true),
      reading("SIDEWAYS", true),
      reading("SIDEWAYS", false),
      reading("UNKNOWN", true),
      reading("UNKNOWN", false),
      reading("TRENDING", false),
    ];
    // SIDEWAYS → stays inside: 2 of 3 calls; base 3 of 6; recall 2 of 3 inside hours.
    const s = callStats(rs, "SIDEWAYS", 1);
    expect(s).toMatchObject({ readings: 6, calls: 3, sessions: 1 });
    expect(s.precision).toBeCloseTo(2 / 3, 12);
    expect(s.base).toBeCloseTo(0.5, 12);
    expect(s.lift).toBeCloseTo(2 / 3 - 0.5, 12);
    expect(s.recall).toBeCloseTo(2 / 3, 12);
    // TRENDING → breaks out: 1 of 1; base 3 of 6.
    const t = callStats(rs, "TRENDING", 1);
    expect(t.precision).toBe(1);
    expect(t.recall).toBeCloseTo(1 / 3, 12);
  });

  it("gives no range under 10 sessions: resampling a handful of days cannot show how wide it really is", () => {
    const rs = (n: number): LabReading[] =>
      Array.from({ length: n }, (_, d) =>
        (["SIDEWAYS", "UNKNOWN"] as const).map((regime, i) => ({
          session: `NIFTY|d${String(d).padStart(3, "0")}`,
          underlying: "NIFTY",
          expiryDay: false,
          asOf: d * 10 + i,
          regime,
          direction: null,
          pcrChange: null,
          inside: regime === "SIDEWAYS" || d % 2 === 0,
          moveUp: null,
        })),
      ).flat();
    expect(callStats(rs(9), "SIDEWAYS", 1).liftCi).toBeNull();
    expect(callStats(rs(10), "SIDEWAYS", 1).liftCi).not.toBeNull();
  });

  it("gives no verdict below 40 sessions, then holds a call only if it lifts in learn and its test range clears zero", () => {
    const sessions = (n: number, insideWhenSideways: boolean): LabReading[] =>
      Array.from({ length: n }, (_, d) =>
        Array.from({ length: 10 }, (_, i): LabReading => ({
          session: `NIFTY|d${String(d).padStart(3, "0")}`,
          underlying: "NIFTY",
          expiryDay: false,
          asOf: d * 1_000 + i,
          regime: i < 3 ? "SIDEWAYS" : "UNKNOWN",
          direction: null,
          pcrChange: null,
          // Sideways calls always quiet, the rest quiet half the time — or no difference.
          inside: i < 3 ? insideWhenSideways : i % 2 === 0,
          moveUp: null,
        })),
      ).flat();
    expect(labVerdict(sessions(4, true), "SIDEWAYS", 40, 7).verdict).toBe(
      "TOO_FEW_SESSIONS",
    );
    expect(labVerdict(sessions(50, true), "SIDEWAYS", 40, 7).verdict).toBe(
      "HOLDS",
    );
    expect(labVerdict(sessions(50, false), "SIDEWAYS", 40, 7).verdict).toBe(
      "DOES_NOT_HOLD",
    );
  });

  it("files each paper trade under the regime in force at its entry", () => {
    const days = [
      dayOf([point(at("10:00"), "SIDEWAYS"), point(at("10:05"), "TRENDING")]),
    ];
    const rows = tradesByRegime(
      [
        {
          symbol: "NSE:NIFTY26D0825600CE",
          entryTime: at("10:03"),
          netPnl: -500,
        },
        {
          symbol: "NSE:NIFTY26D0825600PE",
          entryTime: at("10:07"),
          netPnl: 900,
        },
        {
          symbol: "NSE:NIFTY26D0825600PE",
          entryTime: at("09:30"),
          netPnl: 100,
        },
        {
          symbol: "NSE:BANKNIFTY26DEC63900CE",
          entryTime: at("10:07"),
          netPnl: 50,
        },
        { symbol: "NSE:RELIANCE-EQ", entryTime: at("10:07"), netPnl: 7 },
      ],
      days,
    );
    expect(rows).toEqual([
      { regime: "SIDEWAYS", trades: 1, wins: 0, netPnl: -500 },
      { regime: "TRENDING", trades: 1, wins: 1, netPnl: 900 },
      { regime: "UNKNOWN", trades: 0, wins: 0, netPnl: 0 },
      // Before the first reading, or no BANK NIFTY day kept.
      { regime: "NO_READING", trades: 2, wins: 2, netPnl: 150 },
    ]);
  });

  it("reports the same numbers on every run", () => {
    const day = dayOf([
      point(at("10:00") + 900, "SIDEWAYS"),
      point(at("10:30") + 900, "UNKNOWN"),
    ]);
    const bars = [
      ...hour(at("10:00"), 25_600, 5),
      ...hour(at("11:00"), 25_600, 5),
    ];
    const input = {
      days: [day],
      bars: new Map([["NIFTY|2026-12-03", bars]]),
      trades: [],
    };
    expect(straddleLab(input)).toEqual(straddleLab(input));
    expect(straddleLab(input).sessions).toEqual({ NIFTY: 1, BANKNIFTY: 0 });
  });

  it("sets each direction call's hit rate beside the better of always-up and always-down on the same readings", () => {
    const down = { direction: "DOWN" as const, pcrChange: 0.5 };
    const day = dayOf([
      point(at("10:00") + 900, "TRENDING", down),
      point(at("11:00") + 900, "TRENDING", down),
      point(at("12:00") + 900, "TRENDING", down),
    ]);
    const bars = [
      ...hour(at("10:00"), 25_600, 5, 25_700),
      ...hour(at("11:00"), 25_600, 5, 25_500),
      ...hour(at("12:00"), 25_600, 5, 25_500),
    ];
    const report = straddleLab({
      days: [day],
      bars: new Map([["NIFTY|2026-12-03", bars]]),
      trades: [],
    });
    const all = report.forward.find(
      (f) => f.underlying === "NIFTY" && f.days === "all",
    );
    // Two of three hours fell: "always down" hits 2 of 3, as the call does.
    expect(all?.trendDirection).toEqual({
      n: 3,
      hits: 2,
      rate: 2 / 3,
      naive: 2 / 3,
    });
    expect(all?.oiDirection).toEqual(all?.trendDirection);
  });

  it("judges only sessions locked at the money — within half a strike step of the index at the lock — and names the rest", () => {
    // PLAN.md 14.44: a far expiry lists only every 500th or 1000th strike at
    // first, so its "nearest" strike can sit hundreds of points away.
    const atm = dayOf([point(at("10:00") + 900, "SIDEWAYS", { spot: 25_625 })]);
    const off = dayOf(
      [point(at("10:00", 2) + 900, "SIDEWAYS", { spot: 25_626 })],
      { date: "2026-12-02" },
    );
    const bank = dayOf(
      [point(at("10:00") + 900, "SIDEWAYS", { spot: 58_050 })],
      { underlying: "BANKNIFTY", strike: 58_000 },
    );
    const report = straddleLab({
      days: [atm, off, bank],
      bars: new Map([
        ["NIFTY|2026-12-03", hour(at("10:00"), 25_600, 5)],
        ["NIFTY|2026-12-02", hour(at("10:00", 2), 25_600, 5)],
        ["BANKNIFTY|2026-12-03", hour(at("10:00"), 58_000, 5)],
      ]),
      trades: [],
    });
    expect(report.sessions).toEqual({ NIFTY: 1, BANKNIFTY: 1 });
    expect(report.readings).toBe(2);
    expect(report.offTheMoney).toEqual([
      { underlying: "NIFTY", date: "2026-12-02", strike: 25_600, spot: 25_626 },
    ]);
  });
});
