import { describe, expect, it } from "vitest";
import { contractsToRefresh } from "./live-fetch.js";

const CE = "NSE:NIFTY26D1526000CE";
const PE = "NSE:NIFTY26D1525850PE";
const OLD = "NSE:NIFTY26D1526100CE";

const exited = (contract: string) => ({ contract, grade: { exitTs: 1 } });
const open = (contract: string) => ({ contract, grade: { exitTs: null } });

describe("contractsToRefresh", () => {
  it("fetches a contract the decided candle names, even one already fetched", () => {
    const got = contractsToRefresh({ signals: [{ candle: "10:05", contract: CE }], trades: [] }, "10:05", new Set([CE]));
    expect([...got]).toEqual([CE]);
  });

  it("fetches every named contract it has never fetched, as after a restart", () => {
    const got = contractsToRefresh(
      { signals: [{ candle: "09:20", contract: OLD }, { candle: "09:25", contract: PE }], trades: [] },
      "10:05",
      new Set(),
    );
    expect([...got].sort()).toEqual([OLD, PE].sort());
  });

  it("fetches the contract of a trade still open, money or shadow", () => {
    const got = contractsToRefresh(
      { signals: [{ candle: "09:25", contract: PE }], trades: [open(PE)] },
      "10:05",
      new Set([PE]),
    );
    expect([...got]).toEqual([PE]);
  });

  it("fetches a contract with one trade exited and another still open", () => {
    const got = contractsToRefresh(
      { signals: [{ candle: "09:25", contract: PE }], trades: [exited(PE), open(PE)] },
      "10:05",
      new Set([PE]),
    );
    expect([...got]).toEqual([PE]);
  });

  it("skips a fetched contract whose trades have all exited and that the candle does not name", () => {
    const got = contractsToRefresh(
      { signals: [{ candle: "09:25", contract: PE }], trades: [exited(PE)] },
      "10:05",
      new Set([PE]),
    );
    expect([...got]).toEqual([]);
  });

  it("skips a fetched contract named only by an earlier plan that became no trade", () => {
    const got = contractsToRefresh({ signals: [{ candle: "09:20", contract: OLD }], trades: [] }, "10:05", new Set([OLD]));
    expect([...got]).toEqual([]);
  });

  it("ignores plans and trades with no contract", () => {
    const got = contractsToRefresh(
      { signals: [{ candle: "10:05", contract: null }], trades: [{ contract: null, grade: { exitTs: null } }] },
      "10:05",
      new Set(),
    );
    expect([...got]).toEqual([]);
  });
});
