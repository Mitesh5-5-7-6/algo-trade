import { describe, expect, it } from "vitest";
import { intervalFilter } from "./store.js";

describe("each timeframe's own records (17.15)", () => {
  it("finds a 5-minute book's records with or without their interval: those saved before 17.15 have none", () => {
    expect(intervalFilter("5m")).toEqual({ interval: { $in: ["5m", null] } });
  });

  it("finds another timeframe's records by their interval alone", () => {
    expect(intervalFilter("1m")).toEqual({ interval: "1m" });
    expect(intervalFilter("3m")).toEqual({ interval: "3m" });
    expect(intervalFilter("60m")).toEqual({ interval: "60m" });
  });
});
