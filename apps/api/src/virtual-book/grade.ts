import type { LevelBar } from "@neelkanth/core";

/**
 * A trade's levels on one price: the index (CE long, PE short) or the
 * option's premium (always long — a bought option gains as it rises).
 */
export interface Levels {
  dir: 1 | -1;
  entry: number;
  stop: number;
  t1: number;
  /** The final target: the trade exits here. */
  t2: number;
  /** Recorded only: watched after the T2 exit, until the stop or the last bar. */
  t3: number;
}

/** What the bars after the entry did with the levels. */
export interface Graded {
  /** CLOSE: nothing by the last bar allowed; OPEN: the bars stop short of it. */
  kind: "T2" | "STOP" | "CLOSE" | "OPEN";
  exitTs: number | null;
  exitPrice: number | null;
  /** The exit bar opened past its level, and filled at that open. */
  gap: boolean;
  /** The stop's bar reached T2 too: five-minute bars cannot say which came first. */
  both: boolean;
  /** T1 reached on a bar before the stop's, or on the way to T2. */
  t1: boolean;
  t3: boolean;
}

/**
 * Grade `levels` on `after` — the bars after the entry candle, oldest first —
 * up to and including the bar at `lastTs` (the exit candle's). The stop is
 * checked first on every bar, as the Time Machine and the blind walk do.
 */
export function gradeLevels(
  levels: Levels,
  after: readonly LevelBar[],
  lastTs: number,
): Graded {
  const { dir } = levels;
  const reaches = (bar: LevelBar, price: number): boolean =>
    dir === 1 ? bar.high >= price : bar.low <= price;
  const opensPast = (bar: LevelBar, price: number): boolean =>
    dir === 1 ? bar.open >= price : bar.open <= price;
  const stopped = (bar: LevelBar): boolean =>
    dir === 1 ? bar.low <= levels.stop : bar.high >= levels.stop;

  const bars = after
    .filter((bar) => bar.ts <= lastTs)
    .sort((a, b) => a.ts - b.ts);
  let t1 = false;
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    if (bar === undefined) break;
    if (stopped(bar)) {
      const gap = dir === 1 ? bar.open <= levels.stop : bar.open >= levels.stop;
      return {
        kind: "STOP",
        exitTs: bar.ts,
        exitPrice: gap ? bar.open : levels.stop,
        gap,
        both: reaches(bar, levels.t2),
        t1,
        t3: false,
      };
    }
    if (reaches(bar, levels.t2)) {
      const gap = opensPast(bar, levels.t2);
      let t3 = reaches(bar, levels.t3);
      for (const later of bars.slice(i + 1)) {
        if (t3 || stopped(later)) break;
        t3 = reaches(later, levels.t3);
      }
      return {
        kind: "T2",
        exitTs: bar.ts,
        exitPrice: gap ? bar.open : levels.t2,
        gap,
        both: false,
        t1: true,
        t3,
      };
    }
    if (reaches(bar, levels.t1)) t1 = true;
  }
  const last = bars.at(-1);
  if (last !== undefined && last.ts === lastTs)
    return {
      kind: "CLOSE",
      exitTs: last.ts,
      exitPrice: last.close,
      gap: false,
      both: false,
      t1,
      t3: false,
    };
  return {
    kind: "OPEN",
    exitTs: null,
    exitPrice: null,
    gap: false,
    both: false,
    t1,
    t3: false,
  };
}
