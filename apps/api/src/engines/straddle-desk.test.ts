import { describe, expect, it } from "vitest";
import { IST_OFFSET_MS, type OptionChainSnapshot } from "@neelkanth/core";
import { StraddleDesk } from "./straddle-desk.js";

/** Epoch ms of an IST time on 2026-12-03 unless a day is given. */
const at = (hhmm: string, day = 3): number => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return Date.UTC(2026, 11, day, h, m) - IST_OFFSET_MS;
};

const snap = (
  hhmm: string,
  call: number,
  put: number,
  day = 3,
): OptionChainSnapshot => ({
  underlying: "NIFTY",
  expiry: at("00:00", 8),
  asOf: at(hhmm, day),
  spot: 25_600,
  rows: [
    {
      strike: 25_600,
      callOI: 1,
      putOI: 1,
      callChangeOI: 0,
      putChangeOI: 0,
      callLtp: call,
      putLtp: put,
    },
  ],
});

function desk(stored: OptionChainSnapshot[] = [], fail = false) {
  const errors: unknown[] = [];
  const loads: Array<[string, number, number]> = [];
  const d = new StraddleDesk({
    load: (underlying, from, to) => {
      loads.push([underlying, from, to]);
      return fail
        ? Promise.reject(new Error("mongo down"))
        : Promise.resolve(stored.filter((s) => s.asOf >= from && s.asOf < to));
    },
    onError: (e) => errors.push(e),
  });
  return { d, errors, loads };
}

describe("the straddle desk (PLAN.md 14.43)", () => {
  it("keeps each fresh snapshot and reads the regime in force", () => {
    const { d } = desk();
    d.add(snap("09:15", 100, 100));
    d.add(snap("09:20", 120, 110));
    expect(d.reading("NIFTY", at("09:22"))).toMatchObject({
      strike: 25_600,
      straddle: 230,
      regime: "UNKNOWN",
    });
    expect(d.reading("BANKNIFTY", at("09:22"))).toBeNull();
  });

  it("ignores a repeat of the same instant", () => {
    const { d } = desk();
    d.add(snap("09:20", 120, 110));
    d.add(snap("09:20", 300, 300));
    expect(d.today("NIFTY", at("09:22"))?.points).toHaveLength(1);
    expect(d.reading("NIFTY", at("09:22"))?.straddle).toBe(230);
  });

  it("starts over on a new day, and reads nothing for another day", () => {
    const { d } = desk();
    d.add(snap("09:20", 120, 110, 3));
    d.add(snap("09:20", 90, 95, 4));
    expect(d.reading("NIFTY", at("09:30", 4))?.straddle).toBe(185);
    expect(d.reading("NIFTY", at("09:30", 3))).toBeNull();
  });

  it("rebuilds today from the archive after a restart, with what arrives meanwhile", async () => {
    const { d, loads } = desk([
      snap("09:15", 100, 100, 2),
      snap("09:20", 120, 110),
      snap("09:25", 118, 108),
    ]);
    d.add(snap("09:30", 116, 106));
    await d.load(["NIFTY"], at("09:31"));
    expect(loads).toEqual([["NIFTY", at("00:00"), at("09:31") + 1]]);
    expect(
      d.today("NIFTY", at("09:31"))?.points.map((p) => p.straddle),
    ).toEqual([230, 226, 222]);
  });

  it("never throws when the archive cannot be read", async () => {
    const { d, errors } = desk([], true);
    await expect(d.load(["NIFTY"], at("09:31"))).resolves.toBeUndefined();
    expect(errors).toHaveLength(1);
  });
});
