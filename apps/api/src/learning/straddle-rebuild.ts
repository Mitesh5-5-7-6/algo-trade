import {
  istDateKey,
  type OptionChainRow,
  type OptionChainSnapshot,
} from "@neelkanth/core";

/**
 * Skill 5's straddle for sessions before the 14.23 archive began (PLAN.md
 * 14.44): a chain snapshot rebuilt for every 5 minutes from the FYERS 5m
 * history of one option contract still listed — its legs' close, volume and
 * OI — in the archive's own shape, so `straddleDay` and the lab read it
 * exactly as they read the archive.
 *
 * What it is NOT: the archive keeps the NEAREST expiry; a contract that
 * expired cannot be fetched, so a rebuilt session uses whichever listed
 * expiry the caller chose (one to five months out for the December monthly).
 *
 * The snapshot at T is the state at the close of the bar [T−5m, T): its
 * close, the day's volume through it, its OI; a leg with no trade in that
 * bar carries its last price and OI. Change in OI is against the leg's last
 * OI before the session (none: zero).
 */

/** A 5m bar as FYERS history returns it; `oi` for options with `oi_flag=1`. */
export interface RebuildBar {
  ts: number;
  close: number;
  volume: number;
  oi?: number;
}

const BAR_MS = 5 * 60_000;

const nearest = (price: number, step: number): number =>
  Math.round(price / step) * step;

/** Every strike a session's chain needs: each bar's nearest strike, `each` either side. */
export function neededStrikes(
  index: readonly RebuildBar[],
  step: number,
  each: number,
): number[] {
  const out = new Set<number>();
  for (const b of index) {
    const atm = nearest(b.close, step);
    for (let k = -each; k <= each; k += 1) out.add(atm + k * step);
  }
  return [...out].sort((a, b) => a - b);
}

interface LegState {
  ltp: number;
  volume: number;
  oi: number;
  changeOi: number;
}

/** A leg's state at the close of each of the session's bars, by bar ts. */
function legStates(
  bars: readonly RebuildBar[],
  date: string,
  barTimes: readonly number[],
): Map<number, LegState> {
  const sorted = [...bars].sort((a, b) => a.ts - b.ts);
  const before = sorted.filter((b) => istDateKey(b.ts) < date);
  const baseline =
    [...before].reverse().find((b) => b.oi !== undefined)?.oi ?? 0;
  const session = sorted.filter((b) => istDateKey(b.ts) === date);
  const out = new Map<number, LegState>();
  let i = 0;
  let volume = 0;
  let last: RebuildBar | undefined;
  let oi = baseline;
  for (const t of barTimes) {
    for (; i < session.length && (session[i]?.ts ?? Infinity) <= t; i += 1) {
      const b = session[i];
      if (b === undefined) continue;
      volume += b.volume;
      last = b;
      if (b.oi !== undefined) oi = b.oi;
    }
    if (last !== undefined)
      out.set(t, { ltp: last.close, volume, oi, changeOi: oi - baseline });
  }
  return out;
}

/** One session's chain snapshots, one per index bar, oldest first. */
export function rebuildSession(input: {
  underlying: string;
  /** IST date, YYYY-MM-DD. */
  date: string;
  expiry: number;
  strikeStep: number;
  strikesEachSide: number;
  /** The index's 5m bars of the session. */
  index: readonly RebuildBar[];
  /** Each leg's 5m bars, keyed `strike|CE` or `strike|PE`, the session before included. */
  legs: ReadonlyMap<string, readonly RebuildBar[]>;
}): OptionChainSnapshot[] {
  const index = input.index
    .filter((b) => istDateKey(b.ts) === input.date)
    .sort((a, b) => a.ts - b.ts);
  const times = index.map((b) => b.ts);
  const states = new Map<string, Map<number, LegState>>();
  const stateOf = (key: string) => {
    let s = states.get(key);
    if (s === undefined) {
      s = legStates(input.legs.get(key) ?? [], input.date, times);
      states.set(key, s);
    }
    return s;
  };
  const out: OptionChainSnapshot[] = [];
  for (const b of index) {
    const atm = nearest(b.close, input.strikeStep);
    const rows: OptionChainRow[] = [];
    for (let k = -input.strikesEachSide; k <= input.strikesEachSide; k += 1) {
      const strike = atm + k * input.strikeStep;
      const call = stateOf(`${String(strike)}|CE`).get(b.ts);
      const put = stateOf(`${String(strike)}|PE`).get(b.ts);
      if (call === undefined || put === undefined) continue;
      rows.push({
        strike,
        callOI: call.oi,
        putOI: put.oi,
        callChangeOI: call.changeOi,
        putChangeOI: put.changeOi,
        callLtp: call.ltp,
        putLtp: put.ltp,
        callVolume: call.volume,
        putVolume: put.volume,
      });
    }
    if (rows.length === 0) continue;
    out.push({
      underlying: input.underlying,
      expiry: input.expiry,
      asOf: b.ts + BAR_MS,
      spot: b.close,
      rows,
    });
  }
  return out;
}
