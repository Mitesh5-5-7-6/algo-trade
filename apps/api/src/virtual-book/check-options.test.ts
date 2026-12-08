import { describe, expect, it } from "vitest";
import {
  istDayStart,
  optionPrice,
  yearsToExpiry,
  type Candle,
} from "@neelkanth/core";
import {
  lotSizeFor,
  syntheticContract,
  syntheticOptionBars,
  weeklyExpiry,
} from "./check-options.js";

const close = (date: string): number =>
  istDayStart(date) + (15 * 60 + 30) * 60_000;
const at = (date: string, hhmm: string): number => {
  const [h, m] = hhmm.split(":").map(Number);
  return istDayStart(date) + ((h ?? 0) * 60 + (m ?? 0)) * 60_000;
};
/** Weekdays from `from` to `to`, less the ones named. */
function sessions(
  from: string,
  to: string,
  holidays: string[] = [],
): Set<string> {
  const out = new Set<string>();
  for (
    let d = new Date(`${from}T00:00:00Z`);
    d <= new Date(`${to}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    const key = d.toISOString().slice(0, 10);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6 && !holidays.includes(key))
      out.add(key);
  }
  return out;
}

describe("lotSizeFor (NSE/FAOP/70616: 75 to 65 by expiry)", () => {
  it("is 75 through the 2025-12-30 expiry and 65 from the 2026-01-06 one", () => {
    expect(lotSizeFor(close("2025-12-23"))).toBe(75);
    expect(lotSizeFor(close("2025-12-30"))).toBe(75);
    expect(lotSizeFor(close("2026-01-06"))).toBe(65);
  });
});

describe("weeklyExpiry (Tuesday; the session before when it is a holiday)", () => {
  const known = sessions("2026-01-01", "2026-12-07");
  it("a Monday buys the next day's expiry: it is more than a day away", () => {
    expect(weeklyExpiry(at("2026-12-07", "10:00"), known, 1)).toBe(
      close("2026-12-08"),
    );
  });
  it("an expiry Tuesday buys next week's, past the stored days", () => {
    expect(weeklyExpiry(at("2026-12-08", "10:00"), known, 1)).toBe(
      close("2026-12-15"),
    );
  });
  it("with no minimum, an expiry Tuesday morning buys its own day", () => {
    expect(weeklyExpiry(at("2026-12-08", "10:00"), known, 0)).toBe(
      close("2026-12-08"),
    );
  });
  it("a Tuesday holiday moves the expiry to the Monday", () => {
    const withHoliday = sessions("2026-01-01", "2026-12-07", ["2026-03-31"]);
    expect(weeklyExpiry(at("2026-03-27", "10:00"), withHoliday, 1)).toBe(
      close("2026-03-30"),
    );
  });
});

describe("syntheticContract", () => {
  const known = sessions("2026-01-01", "2026-12-07");
  it("one strike out of the money, as the instrument master picks it", () => {
    const pe = syntheticContract(
      25_812,
      "PE",
      at("2026-12-07", "10:00"),
      { strikeOffset: 1, minDaysToExpiry: 1 },
      known,
    );
    const ce = syntheticContract(
      25_812,
      "CE",
      at("2026-12-07", "10:00"),
      { strikeOffset: 1, minDaysToExpiry: 1 },
      known,
    );
    expect(pe).toMatchObject({
      strike: 25_750,
      optionType: "PE",
      expiry: close("2026-12-08"),
      lotSize: 65,
    });
    expect(ce).toMatchObject({ strike: 25_850, optionType: "CE" });
    expect(pe.symbol).toBe("SYN:NIFTY:2026-12-08:25750PE");
  });
  it("a spot halfway between strikes takes the lower one as the money, as the master does", () => {
    const ce = syntheticContract(
      25_825,
      "CE",
      at("2026-12-07", "10:00"),
      { strikeOffset: 1, minDaysToExpiry: 1 },
      known,
    );
    expect(ce.strike).toBe(25_850);
  });
});

describe("syntheticOptionBars (Black-Scholes from the index)", () => {
  const contract = {
    symbol: "SYN:NIFTY:2026-12-15:25750PE",
    strike: 25_750,
    expiry: close("2026-12-15"),
    optionType: "PE" as const,
    lotSize: 65,
  };
  const bar = (
    o: number,
    h: number,
    l: number,
    c: number,
    i: number,
  ): Candle => ({
    symbol: "NSE:NIFTY50-INDEX",
    interval: "5m",
    ts: at("2026-12-08", "10:00") + i * 300_000,
    open: o,
    high: h,
    low: l,
    close: c,
    volume: 0,
    source: "BROKER_HISTORICAL",
    ingestionVersion: 1,
  });
  it("a put's high is priced at the index's low, its low at the index's high", () => {
    const [b] = syntheticOptionBars(
      contract,
      [bar(25_800, 25_830, 25_770, 25_790, 0)],
      0.13,
    );
    const end = at("2026-12-08", "10:05");
    const put = (spot: number) =>
      optionPrice({
        optionType: "PE",
        spot,
        strike: 25_750,
        years: yearsToExpiry(contract.expiry, end),
        vol: 0.13,
      });
    expect(b?.high).toBeCloseTo(put(25_770), 2);
    expect(b?.low).toBeCloseTo(put(25_830), 2);
    expect(b?.symbol).toBe(contract.symbol);
    expect(b?.source).toBe("REPLAY");
  });
  it("prices are positive, and a higher index closes the put lower", () => {
    const bars = syntheticOptionBars(
      contract,
      [
        bar(25_800, 25_810, 25_790, 25_800, 0),
        bar(25_800, 25_860, 25_790, 25_850, 1),
      ],
      0.13,
    );
    expect(bars.every((b) => b.low > 0 && b.high >= b.low)).toBe(true);
    expect(bars[1]!.close).toBeLessThan(bars[0]!.close);
  });
});
