import {
  istDateKey,
  istDayStart,
  optionPrice,
  yearsToExpiry,
  type Candle,
} from "@neelkanth/core";
import type { OptionContract } from "./premium.js";
import type { BookSettings, Side } from "./settings.js";

/**
 * Contracts and their 5-minute bars for days whose options have expired, for
 * the virtual book's Phase 13 check (PLAN.md 17.13, design §4). FYERS keeps
 * no history for an expired option, so the premium is priced by
 * Black-Scholes from the index at a fixed IV — the golden cross's method
 * (14.45). A model, never a record: its bars carry the source `REPLAY`.
 */

const DAY = 86_400_000;
const STEP = 50;
const EXPIRY_MINUTES = 15 * 60 + 30;
const expiryClose = (date: string): number =>
  istDayStart(date) + EXPIRY_MINUTES * 60_000;
const weekday = (date: string): number =>
  new Date(`${date}T00:00:00Z`).getUTCDay();
const round2 = (n: number): number => Math.round(n * 100) / 100;

/** NIFTY's lot by the contract's expiry: 75 through 2025-12-30, then 65 (NSE/FAOP/70616). */
const LAST_EXPIRY_AT_75 = expiryClose("2025-12-30");
export function lotSizeFor(expiry: number): number {
  return expiry <= LAST_EXPIRY_AT_75 ? 75 : 65;
}

/**
 * The 15:30 IST close of the first weekly NIFTY expiry more than
 * `minDaysToExpiry` days after `at` — the instrument master's rule. The
 * expiry is the Tuesday, or the session before it when that Tuesday is a
 * holiday: a weekday inside the stored range that is not among `sessions`.
 * Days past the stored range are taken as sessions.
 */
export function weeklyExpiry(
  at: number,
  sessions: ReadonlySet<string>,
  minDaysToExpiry: number,
): number {
  let first = "";
  let last = "";
  for (const date of sessions) {
    if (first === "" || date < first) first = date;
    if (last === "" || date > last) last = date;
  }
  const isSession = (date: string): boolean => {
    const wd = weekday(date);
    if (wd === 0 || wd === 6) return false;
    return first !== "" && date >= first && date <= last
      ? sessions.has(date)
      : true;
  };
  const threshold = at + minDaysToExpiry * DAY;
  for (let day = istDayStart(istDateKey(at)); ; day += DAY) {
    const tuesday = istDateKey(day + 12 * 3_600_000);
    if (weekday(tuesday) !== 2) continue;
    let date = tuesday;
    for (let back = 0; back < 4 && !isSession(date); back += 1)
      date = istDateKey(istDayStart(date) - 12 * 3_600_000);
    const close = expiryClose(date);
    if (close > threshold) return close;
  }
}

/** The contract the book would buy at `at`: ATM the nearest 50 (ties low), `strikeOffset` out. */
export function syntheticContract(
  spot: number,
  side: Side,
  at: number,
  settings: Pick<BookSettings, "strikeOffset" | "minDaysToExpiry">,
  sessions: ReadonlySet<string>,
): OptionContract {
  const atm = Math.ceil(spot / STEP - 0.5) * STEP;
  const strike = atm + (side === "CE" ? 1 : -1) * STEP * settings.strikeOffset;
  const expiry = weeklyExpiry(at, sessions, settings.minDaysToExpiry);
  return {
    symbol: `SYN:NIFTY:${istDateKey(expiry)}:${String(strike)}${side}`,
    strike,
    expiry,
    optionType: side,
    lotSize: lotSizeFor(expiry),
  };
}

/**
 * The contract's 5-minute bars from the index's: the open priced at the
 * bar's start, the rest at its end. A call's high is the index's high; a
 * put's high is the index's low.
 */
export function syntheticOptionBars(
  contract: OptionContract,
  index: readonly Candle[],
  iv: number,
): Candle[] {
  const price = (spot: number, at: number): number =>
    round2(
      optionPrice({
        optionType: contract.optionType,
        spot,
        strike: contract.strike,
        years: yearsToExpiry(contract.expiry, at),
        vol: iv,
      }),
    );
  const put = contract.optionType === "PE";
  return index.map((b) => {
    const end = b.ts + 300_000;
    return {
      symbol: contract.symbol,
      interval: "5m",
      ts: b.ts,
      open: price(b.open, b.ts),
      high: price(put ? b.low : b.high, end),
      low: price(put ? b.high : b.low, end),
      close: price(b.close, end),
      volume: 0,
      source: "REPLAY",
      ingestionVersion: 1,
    };
  });
}
