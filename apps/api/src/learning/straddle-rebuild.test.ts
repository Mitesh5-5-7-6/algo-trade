import { describe, expect, it } from "vitest";
import { IST_OFFSET_MS, straddleDay } from "@neelkanth/core";
import {
  neededStrikes,
  rebuildSession,
  type RebuildBar,
} from "./straddle-rebuild.js";

/** Epoch ms of an IST time; 2026-11-12 is a Thursday. */
const at = (hhmm: string, day = 12): number => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return Date.UTC(2026, 10, day, h, m) - IST_OFFSET_MS;
};
const EXPIRY = Date.UTC(2026, 11, 29) - IST_OFFSET_MS;

const bar = (
  hhmm: string,
  close: number,
  volume = 0,
  oi?: number,
  day = 12,
): RebuildBar => ({
  ts: at(hhmm, day),
  close,
  volume,
  ...(oi === undefined ? {} : { oi }),
});

describe("the straddle rebuilt from listed contracts (PLAN.md 14.44)", () => {
  it("names the strikes a session needs: each bar's nearest strike, ten either side", () => {
    expect(
      neededStrikes([bar("09:15", 25_612), bar("09:20", 25_688)], 50, 2),
    ).toEqual([25_500, 25_550, 25_600, 25_650, 25_700, 25_750, 25_800]);
  });

  it("turns each index bar's close into a chain snapshot at that instant, as the archive keeps one", () => {
    const legs = new Map<string, RebuildBar[]>([
      [
        "25600|CE",
        [
          bar("15:25", 140, 900, 1_000, 11), // the session before: the OI baseline
          bar("09:15", 150, 100, 1_100),
          bar("09:20", 152, 50, 1_250),
        ],
      ],
      [
        "25600|PE",
        [
          bar("15:25", 130, 700, 2_000, 11),
          bar("09:15", 128, 300, 2_300),
          // No trade in the 09:20 bar: the last price and OI carry forward.
        ],
      ],
    ]);
    const snaps = rebuildSession({
      underlying: "NIFTY",
      date: "2026-11-12",
      expiry: EXPIRY,
      strikeStep: 50,
      strikesEachSide: 0,
      index: [bar("09:15", 25_610), bar("09:20", 25_590)],
      legs,
    });
    expect(snaps.map((s) => s.asOf)).toEqual([at("09:20"), at("09:25")]);
    expect(snaps[1]).toEqual({
      underlying: "NIFTY",
      expiry: EXPIRY,
      asOf: at("09:25"),
      spot: 25_590,
      rows: [
        {
          strike: 25_600,
          callOI: 1_250,
          putOI: 2_300,
          callChangeOI: 250,
          putChangeOI: 300,
          callLtp: 152,
          putLtp: 128,
          callVolume: 150,
          putVolume: 300,
        },
      ],
    });
  });

  it("leaves out a strike with no bar yet, and a session with no rows", () => {
    const snaps = rebuildSession({
      underlying: "NIFTY",
      date: "2026-11-12",
      expiry: EXPIRY,
      strikeStep: 50,
      strikesEachSide: 1,
      index: [bar("09:15", 25_600)],
      legs: new Map([
        ["25600|CE", [bar("09:15", 150, 10, 100)]],
        ["25600|PE", [bar("09:15", 140, 10, 100)]],
      ]),
    });
    expect(snaps[0]?.rows.map((r) => r.strike)).toEqual([25_600]);
    expect(
      rebuildSession({
        underlying: "NIFTY",
        date: "2026-11-12",
        expiry: EXPIRY,
        strikeStep: 50,
        strikesEachSide: 1,
        index: [bar("09:15", 25_600)],
        legs: new Map(),
      }),
    ).toEqual([]);
  });

  it("reads into the same straddle regime as the archive: locked at 09:20, weighted by each bar's volume", () => {
    const index = ["09:15", "09:20", "09:25"].map((t) => bar(t, 25_600));
    const legs = new Map<string, RebuildBar[]>([
      [
        "25600|CE",
        [
          bar("09:15", 120, 100, 1),
          bar("09:20", 118, 300, 1),
          bar("09:25", 116, 100, 1),
        ],
      ],
      [
        "25600|PE",
        [
          bar("09:15", 110, 100, 1),
          bar("09:20", 108, 100, 1),
          bar("09:25", 106, 100, 1),
        ],
      ],
    ]);
    const day = straddleDay(
      rebuildSession({
        underlying: "NIFTY",
        date: "2026-11-12",
        expiry: EXPIRY,
        strikeStep: 50,
        strikesEachSide: 0,
        index,
        legs,
      }),
    );
    expect(day.lockedAt).toBe(at("09:20"));
    expect(day.points.map((p) => [p.straddle, p.volume])).toEqual([
      [230, 200],
      [226, 400],
      [222, 200],
    ]);
  });
});
