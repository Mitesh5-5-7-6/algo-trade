import { describe, expect, it } from "vitest";
import type { SetupOddsQuestion } from "@neelkanth/core";
import type { OddsBody } from "../signals/card-odds.js";
import { setupOddsReader } from "./live-odds.js";

const question: SetupOddsQuestion = {
  key: "PE",
  side: "SHORT",
  entry: 25_000,
  stop: 25_040,
  target: 24_920,
  symbol: "NSE:NIFTY50-INDEX",
  date: "2026-12-14",
  time: "10:05",
};

const answer = {
  fingerprint: "abc123",
  manifest: {},
  result: {
    resampled: { replays: 10_000, targetFirst: 3_400, stopFirst: 5_900, neither: 700 },
    resampledVerdict: { breakEven: 0.3333, edgePoints: 1.2, verdict: "NEAR_BREAK_EVEN" },
  },
};

describe("setupOddsReader (PLAN.md 14.48)", () => {
  it("asks the PC run's question: its resampling, no rule, nothing kept", async () => {
    const sent: OddsBody[] = [];
    const read = setupOddsReader((body) => {
      sent.push(body);
      return Promise.resolve({ status: 200, body: answer });
    });
    await read(question);
    expect(sent).toEqual([
      {
        symbol: "NSE:NIFTY50-INDEX",
        side: "SHORT",
        entry: 25_000,
        stop: 25_040,
        target: 24_920,
        date: "2026-12-14",
        time: "10:05",
        indexSymbols: [],
        replays: 10_000,
        seed: 0,
        window: 1,
        capital: 1_000_000,
        save: false,
      },
    ]);
  });

  it("reads the resampled odds, the verdict and the fingerprint", async () => {
    const read = setupOddsReader(() =>
      Promise.resolve({ status: 200, body: answer }),
    );
    await expect(read(question)).resolves.toEqual({
      replays: 10_000,
      targetFirst: 3_400,
      stopFirst: 5_900,
      neither: 700,
      verdict: "NEAR_BREAK_EVEN",
      fingerprint: "abc123",
    });
  });

  it("rejects with the service's refusal in its words", async () => {
    const read = setupOddsReader(() =>
      Promise.resolve({
        status: 400,
        body: { error: { message: "no session before 2026-12-14 in the store" } },
      }),
    );
    await expect(read(question)).rejects.toThrow(
      "the research service answered 400: no session before 2026-12-14 in the store",
    );
  });

  it("rejects with a bare status when the refusal says nothing", async () => {
    const read = setupOddsReader(() =>
      Promise.resolve({ status: 429, body: null }),
    );
    await expect(read(question)).rejects.toThrow(
      /^the research service answered 429$/,
    );
  });

  it("rejects when the service did not answer", async () => {
    const read = setupOddsReader(() =>
      Promise.reject(new Error("The operation was aborted due to timeout")),
    );
    await expect(read(question)).rejects.toThrow(
      "the research service did not answer: The operation was aborted due to timeout",
    );
  });

  it("rejects an answer with no odds in it", async () => {
    for (const body of [
      {},
      { fingerprint: "x", result: {} },
      { ...answer, result: { ...answer.result, resampled: { ...answer.result.resampled, replays: 0 } } },
      { ...answer, fingerprint: undefined },
    ]) {
      const read = setupOddsReader(() => Promise.resolve({ status: 200, body }));
      await expect(read(question)).rejects.toThrow(
        "the research service's answer for PE held no odds",
      );
    }
  });
});
