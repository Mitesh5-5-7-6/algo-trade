import { describe, expect, it } from "vitest";
import type { StraddleDay, StraddlePoint } from "@neelkanth/core";
import {
  pcrWords,
  regimeColor,
  regimeCounts,
  regimeHeadline,
} from "./straddle";

const point = (over: Partial<StraddlePoint>): StraddlePoint => ({
  asOf: 1,
  spot: 25_600,
  call: 120,
  put: 110,
  straddle: 230,
  vwap: 240,
  volume: 100,
  callOiChange: 600,
  putOiChange: 840,
  pcrChange: 1.4,
  iv: 0.14,
  regime: "UNKNOWN",
  direction: null,
  reason: "before 09:45 — the straddle and the OI are still building",
  ...over,
});

describe("the straddle regime in words (PLAN.md 14.43)", () => {
  it("says what each regime means for an option buyer, as the skill reads it", () => {
    expect(regimeHeadline(point({ regime: "SIDEWAYS" }))).toBe(
      "Sideways — premium melting; the skill says avoid buying options",
    );
    expect(
      regimeHeadline(point({ regime: "TRENDING", direction: "DOWN" })),
    ).toBe("Trending down — premium expanding; the skill allows buying");
    expect(regimeHeadline(point({ regime: "UNKNOWN" }))).toBe(
      "Unclear — before 09:45 — the straddle and the OI are still building",
    );
  });

  it("colours the straddle line by regime", () => {
    expect(regimeColor("SIDEWAYS")).toBe("#eeb653");
    expect(regimeColor("TRENDING")).toBe("#3ecf8e");
    expect(regimeColor("UNKNOWN")).toBe("#9aa1c0");
  });

  it("counts the day's readings by regime", () => {
    const day = {
      points: [
        point({ regime: "UNKNOWN" }),
        point({ regime: "SIDEWAYS" }),
        point({ regime: "UNKNOWN" }),
      ],
    } as StraddleDay;
    expect(regimeCounts(day)).toEqual({ SIDEWAYS: 1, TRENDING: 0, UNKNOWN: 2 });
  });

  it("reads the change in OI with the video's caveat", () => {
    expect(pcrWords(point({}))).toBe(
      "puts added 1.40× calls — put side heavier (support, in the video's reading; contested)",
    );
    expect(pcrWords(point({ pcrChange: 0.5 }))).toBe(
      "puts added 0.50× calls — call side heavier (resistance, in the video's reading; contested)",
    );
    expect(
      pcrWords(
        point({ pcrChange: null, callOiChange: -200, putOiChange: 500 }),
      ),
    ).toBe("calls shed OI on balance — no ratio");
  });
});
