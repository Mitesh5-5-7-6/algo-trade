import { z } from "zod";
import { istDateKey, istDayStart, sessionOpenTsFor } from "./calendar.js";
import { impliedVolatility, yearsToExpiry } from "./greeks.js";
import type { OptionChainSnapshot } from "./option-chain.js";
import { TimestampSchema } from "./primitives.js";

/**
 * Skill 5's regime filter (PLAN.md 14.43, operator 2026-12-03): is the day
 * trending or sideways, read from the at-the-money straddle against its VWAP
 * and from the change in open interest — before any strategy is chosen.
 *
 * Shown and recorded only. Nothing in the order path reads it until it has
 * been tested on enough sessions (the skill's own §4) and the operator
 * applies it.
 *
 * The series, documented here so backtest and live compute it identically:
 * - The strike is the one nearest the index at the first snapshot at or after
 *   09:20, held all day with that snapshot's expiry. It is never rolled with
 *   the index; a snapshot of another expiry is skipped.
 * - The straddle is that strike's call plus put, at each 5-minute snapshot.
 * - Its VWAP runs from the lock: each snapshot's straddle weighted by the two
 *   legs' volume traded since the day's previous snapshot (the chain carries
 *   each leg's cumulative day volume). With no volume yet, the plain average.
 * - SIDEWAYS: the straddle below its VWAP and the call and the put both lower
 *   than 15 minutes earlier — premium melting, no momentum.
 * - TRENDING: the straddle above its VWAP and higher than 15 minutes earlier
 *   — premium expanding. Its direction is the index against its own average
 *   since the open (an index has no volume, so equal weights).
 * - Otherwise, and always before 09:45, UNKNOWN.
 * - Alongside, not in the rule: the chain's change in OI (put added ÷ call
 *   added), and the ATM IV read back from the two premiums.
 *
 * Every reading uses only snapshots at or before it.
 */

/** Bumped whenever what a reading means changes. */
export const STRADDLE_REGIME_VERSION = "1";
/** The strike is locked at the first snapshot this long after the open (09:20). */
export const STRADDLE_LOCK_MINUTES = 5;
/** UNKNOWN until this long after the open (09:45): both inputs need time to build. */
export const STRADDLE_WARMUP_MINUTES = 30;
/** "Falling" and "expanding" are against the reading this long before. */
export const STRADDLE_LOOKBACK_MINUTES = 15;

const MINUTE = 60_000;
/** The expiry contract settles at the close, 15:30 IST, on its date. */
const EXPIRY_CLOSE_MINUTES = 15 * 60 + 30;

export type StraddleRegime = "SIDEWAYS" | "TRENDING" | "UNKNOWN";

/** One 5-minute reading of the locked straddle. */
export interface StraddlePoint {
  asOf: number;
  spot: number;
  call: number;
  put: number;
  straddle: number;
  /** The straddle's VWAP from the lock to this reading. */
  vwap: number;
  /** The two legs' volume since the day's previous snapshot: this reading's weight. */
  volume: number;
  /** OI added today across the chain, calls and puts (negative: shed). */
  callOiChange: number;
  putOiChange: number;
  /** putOiChange ÷ callOiChange; null unless both sides added OI. */
  pcrChange: number | null;
  /** At-the-money IV from the two premiums, a fraction a year; null when unreadable. */
  iv: number | null;
  regime: StraddleRegime;
  /** TRENDING only: the index above (UP) or below (DOWN) its average since the open. */
  direction: "UP" | "DOWN" | null;
  /** Why, in words. */
  reason: string;
}

/** One session's straddle for one underlying. */
export interface StraddleDay {
  version: string;
  underlying: string;
  /** IST trading date, YYYY-MM-DD. */
  date: string;
  /** The expiry locked with the strike; null before the lock. */
  expiry: number | null;
  /** Whether the locked expiry settles today: its premium melts by design. */
  expiryDay: boolean;
  strike: number | null;
  lockedAt: number | null;
  points: StraddlePoint[];
}

const fmt = (x: number): string => x.toFixed(1);

/** The ATM IV from the two legs: their mean, or whichever one can be read. */
function atmIv(
  snapshot: OptionChainSnapshot,
  strike: number,
  call: number,
  put: number,
  expiry: number,
): number | null {
  const expiryClose =
    istDayStart(istDateKey(expiry)) + EXPIRY_CLOSE_MINUTES * MINUTE;
  const years = yearsToExpiry(expiryClose, snapshot.asOf);
  const read = (optionType: "CE" | "PE", premium: number) =>
    impliedVolatility({
      optionType,
      spot: snapshot.spot,
      strike,
      years,
      premium,
    });
  const ivs = [read("CE", call), read("PE", put)].filter(
    (v): v is number => v !== null,
  );
  return ivs.length === 0 ? null : ivs.reduce((a, b) => a + b, 0) / ivs.length;
}

/** The strike nearest the index whose call and put both have a price; the lower on a tie. */
function nearestPricedStrike(snapshot: OptionChainSnapshot): number | null {
  let best: number | null = null;
  for (const row of snapshot.rows) {
    if (row.callLtp === undefined || row.putLtp === undefined) continue;
    const d = Math.abs(row.strike - snapshot.spot);
    const bestD = best === null ? Infinity : Math.abs(best - snapshot.spot);
    if (d < bestD || (d === bestD && best !== null && row.strike < best))
      best = row.strike;
  }
  return best;
}

function classify(
  point: Omit<StraddlePoint, "regime" | "direction" | "reason">,
  back: StraddlePoint | undefined,
  warm: boolean,
  spotAverage: number,
): Pick<StraddlePoint, "regime" | "direction" | "reason"> {
  const unknown = (reason: string) => ({
    regime: "UNKNOWN" as const,
    direction: null,
    reason,
  });
  if (!warm)
    return unknown("before 09:45 — the straddle and the OI are still building");
  if (back === undefined)
    return unknown(
      `no reading ${String(STRADDLE_LOOKBACK_MINUTES)} minutes back yet`,
    );
  const vs = `premium ${fmt(point.straddle)} vs its VWAP ${fmt(point.vwap)}`;
  if (point.straddle < point.vwap) {
    const callDown = point.call < back.call;
    const putDown = point.put < back.put;
    if (callDown && putDown)
      return {
        regime: "SIDEWAYS",
        direction: null,
        reason: `${vs}, below; call and put both lower than ${String(STRADDLE_LOOKBACK_MINUTES)} minutes ago — premium melting`,
      };
    const rising = [callDown ? null : "call", putDown ? null : "put"]
      .filter((x) => x !== null)
      .join(" and ");
    return unknown(`${vs}, below; but the ${rising} is not falling`);
  }
  if (point.straddle > point.vwap) {
    if (point.straddle > back.straddle)
      return {
        regime: "TRENDING",
        direction:
          point.spot > spotAverage
            ? "UP"
            : point.spot < spotAverage
              ? "DOWN"
              : null,
        reason: `${vs}, above; up ${fmt(point.straddle - back.straddle)} in ${String(STRADDLE_LOOKBACK_MINUTES)} minutes — premium expanding`,
      };
    return unknown(`${vs}, above; but not expanding`);
  }
  return unknown(`${vs}, at it`);
}

/**
 * One session's straddle and regime from its chain snapshots, oldest first.
 * Snapshots of other dates than the first one's are ignored.
 */
export function straddleDay(
  snapshots: readonly OptionChainSnapshot[],
): StraddleDay {
  const sorted = [...snapshots].sort((a, b) => a.asOf - b.asOf);
  const first = sorted[0];
  const date = first === undefined ? "" : istDateKey(first.asOf);
  const day = sorted.filter((s) => istDateKey(s.asOf) === date);
  const out: StraddleDay = {
    version: STRADDLE_REGIME_VERSION,
    underlying: first?.underlying ?? "",
    date,
    expiry: null,
    expiryDay: false,
    strike: null,
    lockedAt: null,
    points: [],
  };
  if (first === undefined) return out;
  const open = sessionOpenTsFor(first.asOf);
  const lockFrom = open + STRADDLE_LOCK_MINUTES * MINUTE;
  const warmFrom = open + STRADDLE_WARMUP_MINUTES * MINUTE;

  // The snapshot the next weight is measured from: the latest before the
  // lock, then the latest reading. A snapshot skipped in between (another
  // expiry, a missing price) leaves its volume to the next reading's weight.
  let baseline: OptionChainSnapshot | null = null;
  let weighted = 0;
  let weights = 0;
  let plainSum = 0;
  let spotSum = 0;
  let spotCount = 0;
  for (const snapshot of day) {
    spotSum += snapshot.spot;
    spotCount += 1;
    if (out.strike === null && snapshot.asOf >= lockFrom) {
      const strike = nearestPricedStrike(snapshot);
      if (strike !== null) {
        out.strike = strike;
        out.expiry = snapshot.expiry;
        out.expiryDay = istDateKey(snapshot.expiry) === date;
        out.lockedAt = snapshot.asOf;
      }
    }
    const strike = out.strike;
    if (strike === null) {
      baseline = snapshot;
      continue;
    }
    if (snapshot.expiry !== out.expiry) continue;
    const row = snapshot.rows.find((r) => r.strike === strike);
    if (row?.callLtp === undefined || row.putLtp === undefined) continue;
    const legsVolume = (s: OptionChainSnapshot | null): number => {
      const r = s?.rows.find((x) => x.strike === strike);
      return s === null || s.expiry !== out.expiry || r === undefined
        ? 0
        : (r.callVolume ?? 0) + (r.putVolume ?? 0);
    };
    const volume = Math.max(0, legsVolume(snapshot) - legsVolume(baseline));
    baseline = snapshot;
    const straddle = row.callLtp + row.putLtp;
    weighted += straddle * volume;
    weights += volume;
    plainSum += straddle;
    const vwap =
      weights > 0 ? weighted / weights : plainSum / (out.points.length + 1);
    const oi = snapshot.rows.reduce(
      (s, r) => ({ call: s.call + r.callChangeOI, put: s.put + r.putChangeOI }),
      { call: 0, put: 0 },
    );
    const base = {
      asOf: snapshot.asOf,
      spot: snapshot.spot,
      call: row.callLtp,
      put: row.putLtp,
      straddle,
      vwap,
      volume,
      callOiChange: oi.call,
      putOiChange: oi.put,
      pcrChange: oi.call > 0 && oi.put > 0 ? oi.put / oi.call : null,
      iv: atmIv(snapshot, strike, row.callLtp, row.putLtp, snapshot.expiry),
    };
    const lookback = snapshot.asOf - STRADDLE_LOOKBACK_MINUTES * MINUTE;
    const back = [...out.points].reverse().find((p) => p.asOf <= lookback);
    out.points.push({
      ...base,
      ...classify(base, back, snapshot.asOf >= warmFrom, spotSum / spotCount),
    });
  }
  return out;
}

/** Every session's straddle, one per IST date, oldest first. */
export function straddleDays(
  snapshots: readonly OptionChainSnapshot[],
): StraddleDay[] {
  const byDate = new Map<string, OptionChainSnapshot[]>();
  for (const s of snapshots) {
    const key = `${s.underlying}|${istDateKey(s.asOf)}`;
    const list = byDate.get(key);
    if (list === undefined) byDate.set(key, [s]);
    else list.push(s);
  }
  return [...byDate.values()]
    .map((list) => straddleDay(list))
    .sort((a, b) =>
      a.date === b.date
        ? a.underlying.localeCompare(b.underlying)
        : a.date.localeCompare(b.date),
    );
}

/** The regime as kept with an entry signal's conditions (`signal_contexts`). */
export const StraddleReadingSchema = z.object({
  version: z.string().min(1),
  asOf: TimestampSchema,
  strike: z.number().positive(),
  expiry: TimestampSchema,
  expiryDay: z.boolean(),
  straddle: z.number(),
  vwap: z.number(),
  call: z.number(),
  put: z.number(),
  pcrChange: z.number().nullable(),
  iv: z.number().nullable(),
  regime: z.enum(["SIDEWAYS", "TRENDING", "UNKNOWN"]),
  direction: z.enum(["UP", "DOWN"]).nullable(),
});
export type StraddleReading = z.infer<typeof StraddleReadingSchema>;

/** The reading in force at `ts`, compact; null before the first. */
export function straddleReading(
  day: StraddleDay,
  ts: number,
): StraddleReading | null {
  const p = straddleAt(day, ts);
  if (p === null || day.strike === null || day.expiry === null) return null;
  return {
    version: day.version,
    asOf: p.asOf,
    strike: day.strike,
    expiry: day.expiry,
    expiryDay: day.expiryDay,
    straddle: p.straddle,
    vwap: p.vwap,
    call: p.call,
    put: p.put,
    pcrChange: p.pcrChange,
    iv: p.iv,
    regime: p.regime,
    direction: p.direction,
  };
}

/** The reading in force at `ts`: the latest at or before it; null before the first. */
export function straddleAt(day: StraddleDay, ts: number): StraddlePoint | null {
  let found: StraddlePoint | null = null;
  for (const p of day.points) {
    if (p.asOf > ts) break;
    found = p;
  }
  return found;
}
