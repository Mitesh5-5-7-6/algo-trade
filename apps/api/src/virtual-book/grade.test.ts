import { describe, expect, it } from "vitest";
import type { LevelBar } from "@neelkanth/core";
import { gradeLevels, type Levels } from "./grade.js";

const LONG: Levels = { dir: 1, entry: 100, stop: 90, t1: 110, t2: 120, t3: 130 };
const SHORT: Levels = { dir: -1, entry: 100, stop: 110, t1: 90, t2: 80, t3: 70 };

/** Bars one minute apart from ts 1; `lastTs` is the last one's unless given. */
function bars(...hlo: [open: number, high: number, low: number, close: number][]): LevelBar[] {
  return hlo.map(([open, high, low, close], i) => ({ ts: i + 1, open, high, low, close }));
}

describe("gradeLevels", () => {
  it("target: T2 fills at the level, T1 on the way, T3 watched after", () => {
    const g = gradeLevels(
      LONG,
      bars([100, 111, 99, 110], [110, 121, 108, 119], [119, 131, 118, 125]),
      3,
    );
    expect(g).toEqual({
      kind: "T2",
      exitTs: 2,
      exitPrice: 120,
      gap: false,
      both: false,
      t1: true,
      t3: true,
    });
  });

  it("one bar reaching both is the stop", () => {
    const g = gradeLevels(LONG, bars([100, 121, 89, 100]), 1);
    expect(g).toMatchObject({ kind: "STOP", both: true, exitPrice: 90, t1: false, t3: false });
  });

  it("a gap past the stop fills at the open", () => {
    const g = gradeLevels(LONG, bars([85, 95, 84, 92]), 1);
    expect(g).toMatchObject({ kind: "STOP", gap: true, exitPrice: 85, exitTs: 1 });
  });

  it("a gap past T2 fills at the open", () => {
    const g = gradeLevels(LONG, bars([125, 127, 122, 126]), 1);
    expect(g).toMatchObject({ kind: "T2", gap: true, exitPrice: 125, t1: true });
  });

  it("T1 before the stop is kept; on the stop's own bar it is not", () => {
    expect(gradeLevels(LONG, bars([100, 111, 99, 105], [105, 106, 89, 90]), 2)).toMatchObject({
      kind: "STOP",
      t1: true,
    });
  });

  it("T3 watch ends at the stop", () => {
    const g = gradeLevels(
      LONG,
      bars([100, 121, 99, 119], [119, 119, 89, 90], [90, 131, 90, 130]),
      3,
    );
    expect(g).toMatchObject({ kind: "T2", exitTs: 1, t3: false });
  });

  it("T3 is never counted past the last bar allowed", () => {
    const g = gradeLevels(LONG, bars([100, 121, 99, 119], [119, 131, 118, 130]), 1);
    expect(g).toMatchObject({ kind: "T2", t3: false });
  });

  it("nothing by the last bar closes there; short of it stays open", () => {
    expect(gradeLevels(LONG, bars([100, 105, 95, 101], [101, 108, 97, 104]), 2)).toEqual({
      kind: "CLOSE",
      exitTs: 2,
      exitPrice: 104,
      gap: false,
      both: false,
      t1: false,
      t3: false,
    });
    expect(gradeLevels(LONG, bars([100, 105, 95, 101]), 2)).toMatchObject({
      kind: "OPEN",
      exitTs: null,
      exitPrice: null,
    });
  });

  it("bars after the last allowed are not read", () => {
    const g = gradeLevels(LONG, bars([100, 105, 95, 101], [101, 125, 100, 124]), 1);
    expect(g).toMatchObject({ kind: "CLOSE", exitPrice: 101 });
  });

  it("short levels mirror", () => {
    expect(gradeLevels(SHORT, bars([100, 101, 79, 82]), 1)).toMatchObject({
      kind: "T2",
      exitPrice: 80,
      t1: true,
    });
    expect(gradeLevels(SHORT, bars([100, 111, 79, 82]), 1)).toMatchObject({
      kind: "STOP",
      exitPrice: 110,
      both: true,
    });
  });
});
