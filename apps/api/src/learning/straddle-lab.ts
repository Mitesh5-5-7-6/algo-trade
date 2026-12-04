import {
  istDateKey,
  istDayStart,
  sessionOpenTsFor,
  straddleAt,
  STRADDLE_WARMUP_MINUTES,
  type StraddleDay,
  type StraddleRegime,
} from "@neelkanth/core";

/**
 * Skill 5's own validation (§4), on the straddle regime of PLAN.md 14.43:
 * after a SIDEWAYS call, does the next hour of the index stay inside the move
 * the straddle prices for an hour, more often than any hour does? After a
 * TRENDING call, does it break out more often? Precision and recall for both,
 * the direction calls, and paper's trades filed by the regime at their entry.
 *
 * The straddle prices the move to expiry; an hour's share of it is
 * premium × √(60 ÷ trading minutes left). "Stays inside": the index's 5m
 * highs and lows over the next 60 minutes keep within that of the reading's
 * spot. Readings are warm (09:45 on) and need a full hour of bars after them.
 *
 * Readings within a session are not independent, so every range resamples
 * whole sessions. No verdict below `minSessions`; above it, a call holds only
 * if it lifts its outcome in the first 60% of sessions AND the last 40%'s
 * 95% range stays above zero. Research only: nothing in the order path.
 */

export const LAB_MIN_SESSIONS = 40;
const HORIZON_MINUTES = 60;
const BAR_MS = 5 * 60_000;
const SESSION_MINUTES = 375;
const OPEN_MINUTES = 9 * 60 + 15;
const CLOSE_MINUTES = 15 * 60 + 30;
const BOOTSTRAP_RUNS = 1_000;
/** Below this many sessions a resampled range is not shown: a handful of days cannot show how wide it is. */
const MIN_SESSIONS_FOR_RANGE = 10;

/** A 5m index bar as the lab reads it. */
export interface LabBar {
  ts: number;
  high: number;
  low: number;
  close: number;
}

/** A closed paper trade as the lab reads it. */
export interface LabTrade {
  symbol: string;
  entryTime: number;
  netPnl: number;
}

/** One warm reading and what the hour after it did. */
export interface LabReading {
  /** `underlying|date` — the unit every range resamples. */
  session: string;
  underlying: string;
  expiryDay: boolean;
  asOf: number;
  regime: StraddleRegime;
  direction: "UP" | "DOWN" | null;
  pcrChange: number | null;
  /** The next hour stayed inside the straddle's hourly band. */
  inside: boolean;
  /** The index an hour later against the reading's spot; null when level. */
  moveUp: boolean | null;
}

export interface CallStats {
  call: "SIDEWAYS" | "TRENDING";
  outcome: string;
  readings: number;
  sessions: number;
  calls: number;
  base: number | null;
  precision: number | null;
  lift: number | null;
  recall: number | null;
  /** 95% range of the lift, resampling whole sessions; null under 10 sessions. */
  liftCi: [number, number] | null;
}

export interface HitRate {
  n: number;
  hits: number;
  rate: number | null;
  /** The better of always-up and always-down on the same readings: the bar a direction call must clear. */
  naive: number | null;
}

export type LabVerdict = "TOO_FEW_SESSIONS" | "HOLDS" | "DOES_NOT_HOLD";

const MINUTE = 60_000;

/** Each index's option strike spacing, the at-the-money test's yardstick. */
export const STRIKE_STEP: Readonly<Record<string, number>> = {
  NIFTY: 50,
  BANKNIFTY: 100,
};

/**
 * Whether a session's straddle is at the money: its locked strike within half
 * a strike step of the index at the lock (the first point). The archive's is
 * by construction; a far expiry rebuilt by 14.44 lists only every 500th or
 * 1000th strike at first, and its nearest one can sit hundreds of points off.
 */
export function atTheMoney(day: StraddleDay): boolean {
  const step = STRIKE_STEP[day.underlying];
  const lock = day.points[0];
  if (step === undefined || lock === undefined || day.strike === null)
    return false;
  return Math.abs(day.strike - lock.spot) <= step / 2;
}

/** Trading minutes from `now` to the expiry's 15:30 close; weekends skipped, holidays not. */
export function tradingMinutesToExpiry(now: number, expiry: number): number {
  const expiryDate = istDateKey(expiry);
  const today = istDateKey(now);
  const todayStart = istDayStart(today);
  const open = todayStart + OPEN_MINUTES * MINUTE;
  const close = todayStart + CLOSE_MINUTES * MINUTE;
  let minutes = Math.max(0, (close - Math.max(now, open)) / MINUTE);
  for (
    let day = todayStart + 86_400_000;
    istDateKey(day) <= expiryDate;
    day += 86_400_000
  ) {
    const weekday = new Date(day + 12 * 3_600_000).getUTCDay();
    if (weekday !== 0 && weekday !== 6) minutes += SESSION_MINUTES;
  }
  return today > expiryDate ? 0 : minutes;
}

/** The index move the straddle prices for the next hour. */
export function hourBand(straddle: number, minutesLeft: number): number {
  return (
    straddle *
    Math.sqrt(Math.min(1, HORIZON_MINUTES / Math.max(1, minutesLeft)))
  );
}

/** Every warm reading with a full hour of bars after it, and what that hour did. */
export function forwardReadings(
  day: StraddleDay,
  bars: readonly LabBar[],
): LabReading[] {
  const first = day.points[0];
  if (first === undefined || day.expiry === null) return [];
  const expiry = day.expiry;
  const warmFrom =
    sessionOpenTsFor(first.asOf) + STRADDLE_WARMUP_MINUTES * MINUTE;
  const sorted = [...bars].sort((a, b) => a.ts - b.ts);
  const need = HORIZON_MINUTES / 5;
  const out: LabReading[] = [];
  for (const p of day.points) {
    if (p.asOf < warmFrom) continue;
    const from = Math.floor(p.asOf / BAR_MS) * BAR_MS;
    const window = sorted.filter(
      (b) => b.ts >= from && b.ts < from + HORIZON_MINUTES * MINUTE,
    );
    const last = window.at(-1);
    if (window.length < need || last === undefined) continue;
    const band = hourBand(p.straddle, tradingMinutesToExpiry(p.asOf, expiry));
    const high = Math.max(...window.map((b) => b.high));
    const low = Math.min(...window.map((b) => b.low));
    out.push({
      session: `${day.underlying}|${day.date}`,
      underlying: day.underlying,
      expiryDay: day.expiryDay,
      asOf: p.asOf,
      regime: p.regime,
      direction: p.direction,
      pcrChange: p.pcrChange,
      inside: high <= p.spot + band && low >= p.spot - band,
      moveUp: last.close === p.spot ? null : last.close > p.spot,
    });
  }
  return out;
}

/** Deterministic: the same ranges on every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const outcomeOf = (call: "SIDEWAYS" | "TRENDING") =>
  call === "SIDEWAYS"
    ? (r: LabReading) => r.inside
    : (r: LabReading) => !r.inside;

function lift(
  readings: readonly LabReading[],
  call: "SIDEWAYS" | "TRENDING",
): number | null {
  const hit = outcomeOf(call);
  let calls = 0;
  let callHits = 0;
  let hits = 0;
  for (const r of readings) {
    const h = hit(r);
    if (h) hits += 1;
    if (r.regime === call) {
      calls += 1;
      if (h) callHits += 1;
    }
  }
  return calls === 0 || readings.length === 0
    ? null
    : callHits / calls - hits / readings.length;
}

function bySession(readings: readonly LabReading[]): Map<string, LabReading[]> {
  const out = new Map<string, LabReading[]>();
  for (const r of readings) {
    const list = out.get(r.session);
    if (list === undefined) out.set(r.session, [r]);
    else list.push(r);
  }
  return out;
}

/** Precision, base rate, lift and recall of one call, with its session-resampled range. */
export function callStats(
  readings: readonly LabReading[],
  call: "SIDEWAYS" | "TRENDING",
  seed: number,
): CallStats {
  const hit = outcomeOf(call);
  const calls = readings.filter((r) => r.regime === call);
  const callHits = calls.filter(hit).length;
  const hits = readings.filter(hit).length;
  const sessions = [...bySession(readings).values()];
  let liftCi: [number, number] | null = null;
  if (sessions.length >= MIN_SESSIONS_FOR_RANGE) {
    const next = rng(seed);
    const lifts: number[] = [];
    for (let run = 0; run < BOOTSTRAP_RUNS; run += 1) {
      const sample: LabReading[] = [];
      for (let i = 0; i < sessions.length; i += 1)
        sample.push(...(sessions[Math.floor(next() * sessions.length)] ?? []));
      const l = lift(sample, call);
      if (l !== null) lifts.push(l);
    }
    lifts.sort((a, b) => a - b);
    const q = (f: number) =>
      lifts[Math.min(lifts.length - 1, Math.floor(f * lifts.length))] ?? 0;
    if (lifts.length > 0) liftCi = [q(0.025), q(0.975)];
  }
  const precision = calls.length === 0 ? null : callHits / calls.length;
  const base = readings.length === 0 ? null : hits / readings.length;
  return {
    call,
    outcome:
      call === "SIDEWAYS"
        ? "the next hour stays inside the straddle's hourly band"
        : "the next hour breaks out of the straddle's hourly band",
    readings: readings.length,
    sessions: sessions.length,
    calls: calls.length,
    base,
    precision,
    lift: precision === null || base === null ? null : precision - base,
    recall: hits === 0 ? null : callHits / hits,
    liftCi,
  };
}

/** One underlying's call judged on the first 60% of sessions and the last 40%. */
export function labVerdict(
  readings: readonly LabReading[],
  call: "SIDEWAYS" | "TRENDING",
  minSessions: number,
  seed: number,
): {
  verdict: LabVerdict;
  sessions: number;
  learn: CallStats | null;
  test: CallStats | null;
} {
  const keys = [...bySession(readings).keys()].sort();
  if (keys.length < minSessions)
    return {
      verdict: "TOO_FEW_SESSIONS",
      sessions: keys.length,
      learn: null,
      test: null,
    };
  const learnKeys = new Set(keys.slice(0, Math.floor(keys.length * 0.6)));
  const learn = callStats(
    readings.filter((r) => learnKeys.has(r.session)),
    call,
    seed,
  );
  const test = callStats(
    readings.filter((r) => !learnKeys.has(r.session)),
    call,
    seed,
  );
  const holds =
    learn.lift !== null &&
    learn.lift > 0 &&
    test.liftCi !== null &&
    test.liftCi[0] > 0;
  return {
    verdict: holds ? "HOLDS" : "DOES_NOT_HOLD",
    sessions: keys.length,
    learn,
    test,
  };
}

function hitRate(pairs: ReadonlyArray<[boolean, boolean]>): HitRate {
  const hits = pairs.filter(([a, b]) => a === b).length;
  const ups = pairs.filter(([, up]) => up).length;
  const n = pairs.length;
  return {
    n,
    hits,
    rate: n === 0 ? null : hits / n,
    naive: n === 0 ? null : Math.max(ups, n - ups) / n,
  };
}

/** The underlying a paper trade's symbol belongs to; null for anything else. */
function underlyingOf(symbol: string): string | null {
  if (/BANKNIFTY|NIFTYBANK/.test(symbol)) return "BANKNIFTY";
  if (/NIFTY/.test(symbol)) return "NIFTY";
  return null;
}

/** Paper's trades on the two indices, filed under the regime in force at their entry. */
export function tradesByRegime(
  trades: readonly LabTrade[],
  days: readonly StraddleDay[],
): Array<{
  regime: StraddleRegime | "NO_READING";
  trades: number;
  wins: number;
  netPnl: number;
}> {
  const order = ["SIDEWAYS", "TRENDING", "UNKNOWN", "NO_READING"] as const;
  const rows = order.map((regime) => ({
    regime,
    trades: 0,
    wins: 0,
    netPnl: 0,
  }));
  for (const t of trades) {
    const underlying = underlyingOf(t.symbol);
    if (underlying === null) continue;
    const day = days.find(
      (d) => d.underlying === underlying && d.date === istDateKey(t.entryTime),
    );
    const reading = day === undefined ? null : straddleAt(day, t.entryTime);
    const row = rows[order.indexOf(reading?.regime ?? "NO_READING")];
    if (row === undefined) continue;
    row.trades += 1;
    if (t.netPnl > 0) row.wins += 1;
    row.netPnl += t.netPnl;
  }
  return rows;
}

/**
 * The whole lab: forward tests per underlying and kind of day, verdicts,
 * paper's trades. Only sessions locked at the money are judged; the others
 * are named in `offTheMoney`, and a trade in one is filed as NO_READING.
 */
export function straddleLab(input: {
  days: readonly StraddleDay[];
  /** 5m index bars per `underlying|date`. */
  bars: ReadonlyMap<string, readonly LabBar[]>;
  trades: readonly LabTrade[];
  minSessions?: number;
  seed?: number;
}) {
  const minSessions = input.minSessions ?? LAB_MIN_SESSIONS;
  const seed = input.seed ?? 1443;
  const live = input.days.filter((d) => d.points.length > 0);
  const days = live.filter(atTheMoney);
  const offTheMoney = live
    .filter((d) => !atTheMoney(d))
    .map((d) => ({
      underlying: d.underlying,
      date: d.date,
      strike: d.strike,
      spot: d.points[0]?.spot ?? null,
    }));
  const readings = days.flatMap((d) =>
    forwardReadings(d, input.bars.get(`${d.underlying}|${d.date}`) ?? []),
  );
  const underlyings = ["NIFTY", "BANKNIFTY"] as const;
  const sessions = Object.fromEntries(
    underlyings.map((u) => [u, days.filter((d) => d.underlying === u).length]),
  ) as Record<(typeof underlyings)[number], number>;
  const kinds = [
    ["all", () => true],
    ["non-expiry", (r: LabReading) => !r.expiryDay],
    ["expiry", (r: LabReading) => r.expiryDay],
  ] as const;
  const forward = underlyings.flatMap((u) =>
    kinds.map(([days, keep]) => {
      const rs = readings.filter((r) => r.underlying === u && keep(r));
      return {
        underlying: u,
        days,
        sideways: callStats(rs, "SIDEWAYS", seed),
        trending: callStats(rs, "TRENDING", seed),
        trendDirection: hitRate(
          rs.flatMap((r): Array<[boolean, boolean]> =>
            r.regime === "TRENDING" && r.direction !== null && r.moveUp !== null
              ? [[r.direction === "UP", r.moveUp]]
              : [],
          ),
        ),
        oiDirection: hitRate(
          rs.flatMap((r): Array<[boolean, boolean]> =>
            r.pcrChange !== null && r.moveUp !== null
              ? [[r.pcrChange >= 1, r.moveUp]]
              : [],
          ),
        ),
      };
    }),
  );
  const verdicts = underlyings.flatMap((u) =>
    (["SIDEWAYS", "TRENDING"] as const).map((call) => ({
      underlying: u,
      call,
      ...labVerdict(
        readings.filter((r) => r.underlying === u),
        call,
        minSessions,
        seed,
      ),
    })),
  );
  return {
    minSessions,
    sessions,
    offTheMoney,
    readings: readings.length,
    forward,
    verdicts,
    trades: tradesByRegime(input.trades, days),
  };
}
