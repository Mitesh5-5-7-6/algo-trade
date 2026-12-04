import { describe, expect, it } from "vitest";
import { IST_OFFSET_MS } from "./calendar.js";
import { optionPrice } from "./greeks.js";
import type { OptionChainRow, OptionChainSnapshot } from "./option-chain.js";
import {
  StraddleReadingSchema,
  straddleAt,
  straddleDay,
  straddleDays,
  straddleReading,
  type StraddleDay,
} from "./straddle-regime.js";

/** Epoch ms of an IST wall-clock time on 2026-12-03 (a Thursday) unless a day is given. */
const at = (hhmm: string, day = 3): number => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return Date.UTC(2026, 11, day, h, m) - IST_OFFSET_MS;
};
const EXPIRY = at("00:00", 8);

interface Leg {
  call: number;
  put: number;
  /** The two legs' cumulative day volume. */
  callVol?: number;
  putVol?: number;
  callChg?: number;
  putChg?: number;
}

/** A chain whose strikes 25,500–25,700 carry the given legs; the rest default. */
function snap(
  hhmm: string,
  spot: number,
  legs: Record<number, Leg>,
  opts: { day?: number; expiry?: number } = {},
): OptionChainSnapshot {
  const rows: OptionChainRow[] = [25_500, 25_550, 25_600, 25_650, 25_700].map(
    (strike) => {
      const leg = legs[strike] ?? { call: 100, put: 100 };
      return {
        strike,
        callOI: 1_000,
        putOI: 1_000,
        callChangeOI: leg.callChg ?? 0,
        putChangeOI: leg.putChg ?? 0,
        callLtp: leg.call,
        putLtp: leg.put,
        callVolume: leg.callVol ?? 0,
        putVolume: leg.putVol ?? 0,
      };
    },
  );
  return {
    underlying: "NIFTY",
    expiry: opts.expiry ?? EXPIRY,
    asOf: at(hhmm, opts.day ?? 3),
    spot,
    rows,
  };
}

/** A day whose ATM (25,600) straddle follows `path`, one snapshot per 5 minutes from 09:15. */
function path(
  legs: Array<[call: number, put: number]>,
  spot: (i: number) => number = () => 25_600,
): OptionChainSnapshot[] {
  return legs.map(([call, put], i) => {
    const minutes = 9 * 60 + 15 + 5 * i;
    const hhmm = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
    // Equal volume every 5 minutes: the VWAP is the plain average.
    return snap(hhmm, spot(i), {
      25_600: { call, put, callVol: 100 * (i + 1), putVol: 100 * (i + 1) },
    });
  });
}

const regimeAt = (day: StraddleDay, hhmm: string) =>
  day.points.find((p) => p.asOf === at(hhmm));

describe("the straddle regime (skill 5, PLAN.md 14.43)", () => {
  it("locks the strike nearest the index at 09:20 and keeps it when the index moves", () => {
    const day = straddleDay([
      snap("09:15", 25_540, {}),
      snap("09:20", 25_610, { 25_600: { call: 120, put: 110 } }),
      // The index runs 80 points; the straddle stays on 25,600.
      snap("09:25", 25_690, {
        25_600: { call: 170, put: 75 },
        25_700: { call: 110, put: 120 },
      }),
    ]);
    expect(day.strike).toBe(25_600);
    expect(day.lockedAt).toBe(at("09:20"));
    expect(day.points.map((p) => [p.call, p.put, p.straddle])).toEqual([
      [120, 110, 230],
      [170, 75, 245],
    ]);
  });

  it("weights the VWAP by the two legs' volume traded since the previous snapshot", () => {
    const day = straddleDay([
      snap("09:15", 25_600, {
        25_600: { call: 1, put: 1, callVol: 60, putVol: 40 },
      }),
      // 200 traded since 09:15 at 200, then 100 at 210, then 600 at 190.
      snap("09:20", 25_600, {
        25_600: { call: 100, put: 100, callVol: 160, putVol: 140 },
      }),
      snap("09:25", 25_600, {
        25_600: { call: 105, put: 105, callVol: 210, putVol: 190 },
      }),
      snap("09:30", 25_600, {
        25_600: { call: 95, put: 95, callVol: 510, putVol: 490 },
      }),
    ]);
    expect(day.points.map((p) => p.volume)).toEqual([200, 100, 600]);
    const last = day.points.at(-1);
    expect(last?.vwap).toBeCloseTo(
      (200 * 200 + 210 * 100 + 190 * 600) / 900,
      9,
    );
  });

  it("says UNKNOWN before 09:45, however fast the premium melts", () => {
    const day = straddleDay(
      path([
        [130, 130],
        [125, 125],
        [118, 118],
        [110, 110],
        [100, 100],
        [90, 90], // 09:40
        [80, 80], // 09:45
      ]),
    );
    expect(regimeAt(day, "09:40")?.regime).toBe("UNKNOWN");
    expect(regimeAt(day, "09:40")?.reason).toMatch(/09:45/);
    expect(regimeAt(day, "09:45")?.regime).toBe("SIDEWAYS");
  });

  it("calls SIDEWAYS when the premium is below its VWAP and the call and the put are both lower than 15 minutes ago", () => {
    const day = straddleDay(
      path([
        [130, 130],
        [128, 128],
        [126, 126],
        [124, 124],
        [122, 122],
        [120, 120],
        [118, 117], // 09:45: 235 vs a VWAP of 245.8; both legs lower than at 09:30
      ]),
    );
    const p = regimeAt(day, "09:45");
    expect(p?.regime).toBe("SIDEWAYS");
    expect(p?.straddle).toBeLessThan(p?.vwap ?? 0);
    expect(p?.direction).toBeNull();
  });

  it("does not call SIDEWAYS when one leg is rising — the skill's rule, taken as written", () => {
    const day = straddleDay(
      path([
        [130, 130],
        [128, 128],
        [126, 126],
        [124, 124],
        [122, 122],
        [120, 120],
        [140, 90], // 09:45: below its VWAP, but the call is up on 09:30
      ]),
    );
    const p = regimeAt(day, "09:45");
    expect(p?.regime).toBe("UNKNOWN");
    expect(p?.reason).toMatch(/call/);
  });

  it("calls TRENDING when the premium is above its VWAP and expanding, the direction from the index against its average since the open", () => {
    const day = straddleDay(
      path(
        [
          [110, 110],
          [110, 110],
          [110, 110],
          [110, 110],
          [112, 110],
          [118, 108],
          [140, 100], // 09:45: 240 vs a VWAP of 224.7, up on 09:30's 220
        ],
        (i) => 25_600 + 10 * i,
      ),
    );
    const p = regimeAt(day, "09:45");
    expect(p?.regime).toBe("TRENDING");
    expect(p?.direction).toBe("UP");
  });

  it("is UNKNOWN above its VWAP when the premium is not expanding", () => {
    const day = straddleDay(
      path([
        [100, 100],
        [100, 100],
        [100, 100],
        [130, 130], // 09:30
        [126, 126],
        [125, 125],
        [124, 124], // 09:45: 248, above its VWAP of 235, below 09:30's 260
      ]),
    );
    expect(regimeAt(day, "09:45")?.regime).toBe("UNKNOWN");
    expect(regimeAt(day, "09:45")?.reason).toMatch(/not expanding/);
  });

  it("reads the chain's change in OI as put added ÷ call added; null when either side shed OI on balance", () => {
    const added = straddleDay([
      snap("09:20", 25_600, {
        25_550: { call: 140, put: 80, callChg: 300, putChg: 900 },
        25_600: { call: 110, put: 105, callChg: 300, putChg: 500 },
      }),
    ]);
    // Puts 900 + 500 = 1,400 added against calls 300 + 300 = 600.
    expect(added.points[0]?.putOiChange).toBe(1_400);
    expect(added.points[0]?.callOiChange).toBe(600);
    expect(added.points[0]?.pcrChange).toBeCloseTo(1_400 / 600, 12);
    const shed = straddleDay([
      snap("09:20", 25_600, {
        25_600: { call: 110, put: 105, callChg: -500, putChg: 400 },
      }),
    ]);
    expect(shed.points[0]?.pcrChange).toBeNull();
  });

  it("reads the at-the-money IV back from the two premiums", () => {
    const asOf = at("09:20");
    const expiryClose = Date.UTC(2026, 11, 8, 10, 0); // 15:30 IST on the expiry date
    const years = (expiryClose - asOf) / (365 * 86_400_000);
    const price = (optionType: "CE" | "PE") =>
      optionPrice({
        optionType,
        spot: 25_600,
        strike: 25_600,
        years,
        vol: 0.12,
      });
    const day = straddleDay([
      snap("09:20", 25_600, {
        25_600: { call: price("CE"), put: price("PE") },
      }),
    ]);
    expect(day.points[0]?.iv).toBeCloseTo(0.12, 4);
  });

  it("tracks the pair it locked: a snapshot of another expiry is skipped, never rolled to", () => {
    const day = straddleDay([
      snap("09:20", 25_600, { 25_600: { call: 120, put: 110 } }),
      snap(
        "09:25",
        25_600,
        { 25_600: { call: 300, put: 290 } },
        { expiry: at("00:00", 15) },
      ),
      snap("09:30", 25_600, { 25_600: { call: 118, put: 108 } }),
    ]);
    expect(day.points.map((p) => p.asOf)).toEqual([at("09:20"), at("09:30")]);
  });

  it("decides each reading from what was known then: later snapshots change nothing before them", () => {
    const snaps = path(
      Array.from({ length: 20 }, (_, i) => [
        120 + 8 * Math.sin(i),
        115 + 6 * Math.cos(i * 1.3),
      ]),
      (i) => 25_600 + 15 * Math.sin(i / 2),
    );
    const full = straddleDay(snaps);
    for (let k = 1; k <= snaps.length; k += 1) {
      const cut = straddleDay(snaps.slice(0, k));
      expect(cut.points).toEqual(full.points.slice(0, cut.points.length));
    }
  });

  it("splits snapshots into IST sessions and marks the expiry day", () => {
    const days = straddleDays([
      snap("09:20", 25_600, { 25_600: { call: 120, put: 110 } }, { day: 7 }),
      snap("09:20", 25_600, { 25_600: { call: 60, put: 55 } }, { day: 8 }),
    ]);
    expect(days.map((d) => [d.date, d.expiryDay])).toEqual([
      ["2026-12-07", false],
      ["2026-12-08", true],
    ]);
  });

  it("keeps a compact reading for a signal's record, valid against its schema", () => {
    const day = straddleDay(
      path([
        [130, 130],
        [128, 128],
        [126, 126],
      ]),
    );
    const reading = straddleReading(day, at("09:27"));
    expect(StraddleReadingSchema.parse(reading)).toEqual({
      version: "1",
      asOf: at("09:25"),
      strike: 25_600,
      expiry: EXPIRY,
      expiryDay: false,
      straddle: 252,
      vwap: 254,
      call: 126,
      put: 126,
      pcrChange: null,
      iv: reading?.iv,
      regime: "UNKNOWN",
      direction: null,
    });
    expect(straddleReading(day, at("09:19"))).toBeNull();
  });

  it("finds the reading in force at an instant", () => {
    const day = straddleDay(
      path([
        [130, 130],
        [128, 128],
        [126, 126],
      ]),
    );
    expect(straddleAt(day, at("09:27"))?.asOf).toBe(at("09:25"));
    expect(straddleAt(day, at("09:19"))).toBeNull();
  });
});
