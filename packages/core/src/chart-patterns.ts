/**
 * PLAN.md 14.41 — the chart patterns of skill 1 (`Chart_Patterns_Guide.pdf`):
 * double top and bottom, head and shoulders and its inverse, ascending,
 * descending and symmetrical triangles, rising and falling wedges, bull and
 * bear flags. Ported from the Python kit's `research/backtest_kit/src/
 * patterns.py`, kept to its rules so the two can be compared.
 *
 * Causal by construction — the guide's first rule, "a shape is only a
 * setup":
 *  - pivots come from a ZigZag whose swing is at least k × ATR(14), and a
 *    pivot is used only from the bar whose move away from it confirmed it;
 *  - a signal is raised on the bar whose CLOSE is beyond the pattern line by
 *    a buffer — the first such close only; a wick through is nothing;
 *  - the stop and target come from the pattern's geometry, before any order.
 *
 * Every tolerance is a multiple of ATR, so it scales across instruments and
 * timeframes. Research and display only: nothing in the order path reads it.
 */
import type { LevelBar } from "./chart-levels.js";

export type ChartPatternKind =
  | "DOUBLE_TOP"
  | "DOUBLE_BOTTOM"
  | "HEAD_SHOULDERS"
  | "INV_HEAD_SHOULDERS"
  | "ASC_TRIANGLE"
  | "DESC_TRIANGLE"
  | "SYM_TRIANGLE"
  | "RISING_WEDGE"
  | "FALLING_WEDGE"
  | "BULL_FLAG"
  | "BEAR_FLAG";

export const CHART_PATTERN_KINDS: readonly ChartPatternKind[] = [
  "DOUBLE_TOP",
  "DOUBLE_BOTTOM",
  "HEAD_SHOULDERS",
  "INV_HEAD_SHOULDERS",
  "ASC_TRIANGLE",
  "DESC_TRIANGLE",
  "SYM_TRIANGLE",
  "RISING_WEDGE",
  "FALLING_WEDGE",
  "BULL_FLAG",
  "BEAR_FLAG",
];

export const CHART_PATTERN_NAMES: Readonly<Record<ChartPatternKind, string>> = {
  DOUBLE_TOP: "Double top",
  DOUBLE_BOTTOM: "Double bottom",
  HEAD_SHOULDERS: "Head and shoulders",
  INV_HEAD_SHOULDERS: "Inverse head and shoulders",
  ASC_TRIANGLE: "Ascending triangle",
  DESC_TRIANGLE: "Descending triangle",
  SYM_TRIANGLE: "Symmetrical triangle",
  RISING_WEDGE: "Rising wedge",
  FALLING_WEDGE: "Falling wedge",
  BULL_FLAG: "Bull flag",
  BEAR_FLAG: "Bear flag",
};

/** The kit's defaults (`patterns.DEFAULT`); every length in bars, every size in ATR. */
export interface ChartPatternSettings {
  /** ZigZag swing. */
  k: number;
  /** The close must be beyond the line by this much. */
  buffer: number;
  /** Double top / bottom: how far apart the two peaks may be. */
  tolerance: number;
  /** The smallest pattern height. */
  minHeight: number;
  /** First pivot to the break. */
  maxAge: number;
  /** Last pivot to the break. */
  maxWait: number;
  /** "There was a trend before": this many bars back … */
  trendLookback: number;
  /** … at least this far away. */
  trendMin: number;
  /** Triangles: a flat line moves at most this much. */
  flatTolerance: number;
  /** Triangles: a sloping line moves at least this much. */
  slopeMin: number;
  /** Wedges: each line moves at least this much. */
  wedgeMin: number;
  /** A flag's pole is at least this tall. */
  poleMin: number;
  poleLengths: readonly number[];
  flagLengths: readonly number[];
  /** Flag target as a share of the pole: 1.0 in the guide, about 0.8 in the video. */
  flagTargetRatio: number;
  /** The stop sits this far beyond the pattern's extreme. */
  stopPad: number;
}

export const CHART_PATTERN_DEFAULTS: Readonly<ChartPatternSettings> = {
  k: 2,
  buffer: 0.1,
  tolerance: 0.5,
  minHeight: 2,
  maxAge: 120,
  maxWait: 40,
  trendLookback: 20,
  trendMin: 2,
  flatTolerance: 0.6,
  slopeMin: 0.6,
  wedgeMin: 0.3,
  poleMin: 5,
  poleLengths: [6, 10, 15],
  flagLengths: [4, 6, 8, 10, 12],
  flagTargetRatio: 1,
  stopPad: 0.1,
};

/** A ZigZag turning point. */
export interface PatternPivot {
  kind: "HIGH" | "LOW";
  /** The extreme bar. */
  index: number;
  price: number;
  /** The bar whose move away from it confirmed it — when it became known. */
  confirmedAt: number;
}

/** A line of the pattern, for drawing: from a pivot to the break. */
export interface PatternLine {
  label: string;
  from: { index: number; price: number };
  to: { index: number; price: number };
}

export interface ChartPatternSignal {
  kind: ChartPatternKind;
  /**
   * From the trend before the pattern's first pivot (the guide: "classify
   * the family from the trend that came before"): a break the trend's way is
   * a continuation, against it a reversal.
   */
  family: "REVERSAL" | "CONTINUATION" | "NO_PRIOR_TREND";
  direction: 1 | -1;
  /** The bar whose close broke the line. */
  index: number;
  close: number;
  /** The line plus the buffer, at the break: the level the close crossed. */
  line: number;
  stop: number;
  target: number;
  /** Target over risk, both from the break's close. */
  rr: number;
  /** The measured move: the pattern's height, or the flag's pole. */
  height: number;
  pivots: PatternPivot[];
  lines: PatternLine[];
  reason: string;
}

/**
 * Wilder's ATR as the kit computes it (an exponential average with
 * α = 1/period, seeded with the first bar's range); unknown for the first
 * period − 1 bars.
 */
export function averageTrueRange(
  bars: readonly LevelBar[],
  period = 14,
): (number | null)[] {
  const out: (number | null)[] = [];
  let avg = 0;
  bars.forEach((b, i) => {
    const prev = bars[i - 1];
    const tr =
      prev === undefined
        ? b.high - b.low
        : Math.max(
            b.high - b.low,
            Math.abs(b.high - prev.close),
            Math.abs(b.low - prev.close),
          );
    avg = i === 0 ? tr : avg + (tr - avg) / period;
    out.push(i >= period - 1 ? avg : null);
  });
  return out;
}

/**
 * The causal ZigZag: a pivot is recorded when price has moved k × ATR away
 * from the running extreme, and `confirmedAt` is that bar.
 */
export function zigzagPivots(
  bars: readonly LevelBar[],
  atr: readonly (number | null)[],
  k: number,
): PatternPivot[] {
  const z = new ZigZag(k);
  for (let t = 0; t < bars.length; t += 1) {
    const bar = bars[t];
    const a = atr[t];
    if (bar !== undefined && a != null) z.step(t, bar, a);
  }
  return z.pivots;
}

class ZigZag {
  pivots: PatternPivot[] = [];
  private trend: 0 | 1 | -1 = 0;
  private hi: { i: number; p: number } | null = null;
  private lo: { i: number; p: number } | null = null;
  private cand: { i: number; p: number } = { i: 0, p: 0 };
  private readonly k: number;
  constructor(k: number) {
    this.k = k;
  }

  step(t: number, bar: LevelBar, atr: number): void {
    const thr = this.k * atr;
    const push = (kind: "HIGH" | "LOW", at: { i: number; p: number }) =>
      this.pivots.push({ kind, index: at.i, price: at.p, confirmedAt: t });
    if (this.trend === 0) {
      if (this.hi === null || this.lo === null) {
        this.hi = { i: t, p: bar.high };
        this.lo = { i: t, p: bar.low };
      } else {
        if (bar.high > this.hi.p) this.hi = { i: t, p: bar.high };
        if (bar.low < this.lo.p) this.lo = { i: t, p: bar.low };
      }
      if (this.hi.p - this.lo.p >= thr) {
        if (this.lo.i < this.hi.i) {
          push("LOW", this.lo);
          this.trend = 1;
          this.cand = { ...this.hi };
        } else {
          push("HIGH", this.hi);
          this.trend = -1;
          this.cand = { ...this.lo };
        }
      }
    } else if (this.trend === 1) {
      if (bar.high > this.cand.p) this.cand = { i: t, p: bar.high };
      else if (this.cand.p - bar.low >= thr) {
        push("HIGH", this.cand);
        this.trend = -1;
        this.cand = { i: t, p: bar.low };
      }
    } else {
      if (bar.low < this.cand.p) this.cand = { i: t, p: bar.low };
      else if (bar.high - this.cand.p >= thr) {
        push("LOW", this.cand);
        this.trend = 1;
        this.cand = { i: t, p: bar.high };
      }
    }
  }
}

/**
 * Every pattern signal in the bars, oldest first. Each pattern is signalled
 * once, on the first close beyond its line; the output up to bar t does not
 * change when bars after t are added.
 */
export function detectChartPatterns(
  bars: readonly LevelBar[],
  settings: Partial<ChartPatternSettings> = {},
): ChartPatternSignal[] {
  const p: ChartPatternSettings = { ...CHART_PATTERN_DEFAULTS, ...settings };
  const n = bars.length;
  const c = bars.map((b) => b.close);
  const h = bars.map((b) => b.high);
  const l = bars.map((b) => b.low);
  const atr = averageTrueRange(bars);
  const zz = new ZigZag(p.k);
  const piv = zz.pivots;
  const out: ChartPatternSignal[] = [];
  const used = new Set<string>();
  const L = p.trendLookback;
  const start = Math.max(...p.poleLengths) + Math.max(...p.flagLengths) + 2;

  /** The close L bars before bar i0 was at least trendMin ATR below (1) or above (−1) `price`. */
  const trendBefore = (i0: number, price: number, at: number): 1 | -1 | 0 => {
    const j = i0 - L;
    const cj = c[j];
    if (j < 0 || cj === undefined) return 0;
    if (cj <= price - p.trendMin * at) return 1;
    if (cj >= price + p.trendMin * at) return -1;
    return 0;
  };
  const familyOf = (
    direction: 1 | -1,
    trend: 1 | -1 | 0,
  ): ChartPatternSignal["family"] =>
    trend === 0
      ? "NO_PRIOR_TREND"
      : trend === direction
        ? "CONTINUATION"
        : "REVERSAL";

  const emit = (
    key: string,
    s: Omit<ChartPatternSignal, "rr" | "close">,
  ): boolean => {
    if (used.has(key)) return false;
    const close = c[s.index] ?? 0;
    const risk = Math.abs(close - s.stop);
    if (!(risk > 0)) return false;
    if (s.direction === 1 && !(s.stop < close && close < s.target))
      return false;
    if (s.direction === -1 && !(s.target < close && close < s.stop))
      return false;
    used.add(key);
    out.push({ ...s, close, rr: Math.abs(s.target - close) / risk });
    return true;
  };
  /** Every close from bar `from` to t − 1 on the near side of `level(x)`. */
  const heldInside = (
    from: number,
    t: number,
    direction: 1 | -1,
    level: (x: number) => number,
  ): boolean => {
    for (let x = from; x < t; x += 1)
      if (direction * ((c[x] ?? 0) - level(x)) > 0) return false;
    return true;
  };
  const rollingEdge = (t: number, m: number, side: 1 | -1): number | null => {
    if (t - m < 0) return null;
    let v = side === 1 ? -Infinity : Infinity;
    for (let x = t - m; x < t; x += 1)
      v = side === 1 ? Math.max(v, h[x] ?? v) : Math.min(v, l[x] ?? v);
    return v;
  };

  for (let t = 0; t < n; t += 1) {
    const bar = bars[t];
    const at = atr[t];
    if (bar === undefined || at == null) continue;
    zz.step(t, bar, at);
    if (t < start) continue;
    const ct = c[t] ?? 0;
    const buf = p.buffer * at;
    const pad = p.stopPad * at;

    // --- Double top / bottom: the last three pivots, peak–pullback–peak ---
    if (piv.length >= 3) {
      const [A, B, C] = piv.slice(-3) as [
        PatternPivot,
        PatternPivot,
        PatternPivot,
      ];
      for (const direction of [-1, 1] as const) {
        const peak = direction === -1 ? "HIGH" : "LOW";
        if (A.kind !== peak || C.kind !== peak) continue;
        const height = direction * (B.price - (A.price + C.price) / 2);
        const trend = trendBefore(A.index, A.price, at);
        if (
          Math.abs(A.price - C.price) <= p.tolerance * at &&
          height >= p.minHeight * at &&
          C.index - A.index >= 5 &&
          t - A.index <= p.maxAge &&
          t - C.index <= p.maxWait &&
          trend === -direction
        ) {
          const level = B.price + direction * buf;
          if (
            direction * (ct - level) > 0 &&
            heldInside(C.index, t, direction, () => level)
          ) {
            const kind = direction === -1 ? "DOUBLE_TOP" : "DOUBLE_BOTTOM";
            emit(`${kind}:${String(C.index)}`, {
              kind,
              family: familyOf(direction, trend),
              direction,
              index: t,
              line: level,
              stop:
                direction === -1
                  ? Math.max(A.price, C.price) + pad
                  : Math.min(A.price, C.price) - pad,
              target: B.price + direction * height,
              height,
              pivots: [A, B, C],
              lines: [
                {
                  label: "neckline",
                  from: { index: A.index, price: B.price },
                  to: { index: t, price: B.price },
                },
              ],
              reason: `two ${peak === "HIGH" ? "peaks" : "bottoms"} ${A.price.toFixed(2)} and ${C.price.toFixed(2)}, neckline ${B.price.toFixed(2)}, closed ${direction === -1 ? "below" : "above"} it`,
            });
          }
        }
      }
    }

    // --- Head and shoulders (and inverse): the last five pivots ---
    if (piv.length >= 5) {
      const [LS, N1, HD, N2, RS] = piv.slice(-5) as [
        PatternPivot,
        PatternPivot,
        PatternPivot,
        PatternPivot,
        PatternPivot,
      ];
      for (const direction of [-1, 1] as const) {
        const top = direction === -1 ? "HIGH" : "LOW";
        const bottom = direction === -1 ? "LOW" : "HIGH";
        if (
          LS.kind !== top ||
          N1.kind !== bottom ||
          HD.kind !== top ||
          N2.kind !== bottom ||
          RS.kind !== top
        )
          continue;
        const neck = (N1.price + N2.price) / 2;
        const height = direction * (neck - HD.price);
        const trend = trendBefore(LS.index, LS.price, at);
        if (
          direction * (LS.price - HD.price) > 0.5 * at &&
          direction * (RS.price - HD.price) > 0.5 * at &&
          height >= p.minHeight * at &&
          Math.abs(LS.price - RS.price) <= 0.35 * height &&
          Math.abs(N1.price - N2.price) <= 0.35 * height &&
          t - LS.index <= p.maxAge &&
          t - RS.index <= p.maxWait &&
          trend === -direction
        ) {
          const slope = (N2.price - N1.price) / (N2.index - N1.index);
          const neckAt = (x: number) => N1.price + slope * (x - N1.index);
          const level = neckAt(t) + direction * buf;
          if (
            direction * (ct - level) > 0 &&
            heldInside(
              RS.index,
              t,
              direction,
              (x) => neckAt(x) + direction * buf,
            )
          ) {
            const kind =
              direction === -1 ? "HEAD_SHOULDERS" : "INV_HEAD_SHOULDERS";
            const measured = Math.abs(HD.price - neckAt(HD.index));
            emit(`${kind}:${String(RS.index)}`, {
              kind,
              family: familyOf(direction, trend),
              direction,
              index: t,
              line: level,
              stop: RS.price - direction * pad,
              target: neckAt(t) + direction * measured,
              height: measured,
              pivots: [LS, N1, HD, N2, RS],
              lines: [
                {
                  label: "neckline",
                  from: { index: N1.index, price: N1.price },
                  to: { index: t, price: neckAt(t) },
                },
              ],
              reason: `shoulders ${LS.price.toFixed(2)} and ${RS.price.toFixed(2)}, head ${HD.price.toFixed(2)}, closed ${direction === -1 ? "below" : "above"} the neckline`,
            });
          }
        }
      }
    }

    // --- Triangles and wedges: the last four pivots, alternating ---
    if (piv.length >= 4) {
      const q = piv.slice(-4);
      const seq = q.map((x) => x.kind[0]).join("");
      if (seq === "HLHL" || seq === "LHLH") {
        const [H1, H2] = q.filter((x) => x.kind === "HIGH") as [
          PatternPivot,
          PatternPivot,
        ];
        const [L1, L2] = q.filter((x) => x.kind === "LOW") as [
          PatternPivot,
          PatternPivot,
        ];
        const first = (q[0] as PatternPivot).index;
        const last = (q[3] as PatternPivot).index;
        if (t - first <= p.maxAge && t - last <= p.maxWait) {
          const sh = (H2.price - H1.price) / (H2.index - H1.index);
          const sl = (L2.price - L1.price) / (L2.index - L1.index);
          const upper = (x: number) => H1.price + sh * (x - H1.index);
          const lower = (x: number) => L1.price + sl * (x - L1.index);
          const width0 = upper(first) - lower(first);
          const trend = trendBefore(first, c[first] ?? 0, at);
          const sides = (to: number): PatternLine[] => [
            {
              label: "upper line",
              from: { index: H1.index, price: H1.price },
              to: { index: to, price: upper(to) },
            },
            {
              label: "lower line",
              from: { index: L1.index, price: L1.price },
              to: { index: to, price: lower(to) },
            },
          ];
          const breakOf = (
            kind: ChartPatternKind,
            direction: 1 | -1,
            edge: (x: number) => number,
            stop: number,
            target: number,
            height: number,
            key: string,
            why: string,
          ) => {
            const level = edge(t) + direction * buf;
            if (
              direction * (ct - level) > 0 &&
              heldInside(last, t, direction, (x) => edge(x) + direction * buf)
            )
              emit(`${kind}:${key}`, {
                kind,
                family: familyOf(direction, trend),
                direction,
                index: t,
                line: level,
                stop,
                target,
                height,
                pivots: q,
                lines: sides(t),
                reason: why,
              });
          };

          // Ascending: flat resistance, rising lows — breaks up.
          if (
            Math.abs(H2.price - H1.price) <= p.flatTolerance * at &&
            L2.price - L1.price >= p.slopeMin * at
          ) {
            const R = Math.max(H1.price, H2.price);
            const height = R - L1.price;
            if (height >= p.minHeight * at)
              breakOf(
                "ASC_TRIANGLE",
                1,
                () => R,
                L2.price - pad,
                R + height,
                height,
                String(last),
                `flat resistance ${R.toFixed(2)}, rising lows ${L1.price.toFixed(2)} → ${L2.price.toFixed(2)}, closed above`,
              );
          }
          // Descending: flat support, falling highs — breaks down.
          if (
            Math.abs(L2.price - L1.price) <= p.flatTolerance * at &&
            H1.price - H2.price >= p.slopeMin * at
          ) {
            const S = Math.min(L1.price, L2.price);
            const height = H1.price - S;
            if (height >= p.minHeight * at)
              breakOf(
                "DESC_TRIANGLE",
                -1,
                () => S,
                H2.price + pad,
                S - height,
                height,
                String(last),
                `flat support ${S.toFixed(2)}, falling highs ${H1.price.toFixed(2)} → ${H2.price.toFixed(2)}, closed below`,
              );
          }
          // Symmetrical: lower highs and higher lows — either way.
          if (
            H1.price - H2.price >= p.slopeMin * at &&
            L2.price - L1.price >= p.slopeMin * at &&
            width0 >= p.minHeight * at &&
            upper(t) > lower(t)
          ) {
            breakOf(
              "SYM_TRIANGLE",
              1,
              upper,
              L2.price - pad,
              upper(t) + width0,
              width0,
              `up:${String(last)}`,
              `lower highs and higher lows, closed above the upper line`,
            );
            breakOf(
              "SYM_TRIANGLE",
              -1,
              lower,
              H2.price + pad,
              lower(t) - width0,
              width0,
              `down:${String(last)}`,
              `lower highs and higher lows, closed below the lower line`,
            );
          }
          // Rising wedge: both lines rise, the lower one faster — breaks down.
          if (
            H2.price > H1.price + p.wedgeMin * at &&
            L2.price > L1.price + p.wedgeMin * at &&
            sl > sh &&
            sh > 0 &&
            width0 >= p.minHeight * at &&
            upper(t) > lower(t)
          )
            breakOf(
              "RISING_WEDGE",
              -1,
              lower,
              H2.price + pad,
              lower(t) - width0,
              width0,
              String(last),
              `both lines rising and closing in, closed below the lower line`,
            );
          // Falling wedge: both lines fall, the upper one faster — breaks up.
          if (
            H2.price < H1.price - p.wedgeMin * at &&
            L2.price < L1.price - p.wedgeMin * at &&
            sh < sl &&
            sl < 0 &&
            width0 >= p.minHeight * at &&
            upper(t) > lower(t)
          )
            breakOf(
              "FALLING_WEDGE",
              1,
              upper,
              L2.price - pad,
              upper(t) + width0,
              width0,
              String(last),
              `both lines falling and closing in, closed above the upper line`,
            );
        }
      }
    }

    // --- Flags: a pole, then a tight pause; the first close beyond its edge.
    // One flag a bar each way: an 8-bar and a 10-bar pause read off the same
    // pole are one flag (the kit's one-position engine took only one too). ---
    const flagged = new Set<1 | -1>();
    for (const m of p.flagLengths) {
      const fh = rollingEdge(t, m, 1);
      const fl = rollingEdge(t, m, -1);
      if (fh === null || fl === null) continue;
      const cPrev = c[t - 1] ?? 0;
      const bullBreak = ct > fh + buf && cPrev <= fh + buf;
      const bearBreak = ct < fl - buf && cPrev >= fl - buf;
      if (!bullBreak && !bearBreak) continue;
      const fs = t - m;
      for (const pl of p.poleLengths) {
        const ps = fs - pl;
        if (ps < 0) continue;
        let ib = 0;
        let ia = 0;
        for (let x = 1; x < pl; x += 1) {
          if ((h[ps + x] ?? -Infinity) > (h[ps + ib] ?? -Infinity)) ib = x;
          if ((l[ps + x] ?? Infinity) < (l[ps + ia] ?? Infinity)) ia = x;
        }
        const poleHigh = h[ps + ib] ?? 0;
        const poleLow = l[ps + ia] ?? 0;
        const pole = poleHigh - poleLow;
        if (pole < p.poleMin * at || fh - fl > 0.5 * pole) continue;
        const cFs = c[fs] ?? 0;
        const flagLines = (top: number, bottom: number): PatternLine[] => [
          {
            label: "pole",
            from: {
              index: ps + (bullBreak ? ia : ib),
              price: bullBreak ? poleLow : poleHigh,
            },
            to: {
              index: ps + (bullBreak ? ib : ia),
              price: bullBreak ? poleHigh : poleLow,
            },
          },
          {
            label: "flag top",
            from: { index: fs, price: top },
            to: { index: t, price: top },
          },
          {
            label: "flag bottom",
            from: { index: fs, price: bottom },
            to: { index: t, price: bottom },
          },
        ];
        if (
          bullBreak &&
          !flagged.has(1) &&
          ia < ib &&
          ps + ib >= fs - 3 &&
          poleHigh - fl <= 0.5 * pole &&
          cPrev <= cFs
        ) {
          if (
            emit(`BULL_FLAG:${String(ps + ib)}`, {
              kind: "BULL_FLAG",
              family: "CONTINUATION",
              direction: 1,
              index: t,
              line: fh + buf,
              stop: fl - pad,
              target: fh + p.flagTargetRatio * pole,
              height: pole,
              pivots: [],
              lines: flagLines(fh, fl),
              reason: `pole ${pole.toFixed(2)} up, ${String(m)}-bar pause, closed above it`,
            })
          )
            flagged.add(1);
        }
        if (
          bearBreak &&
          !flagged.has(-1) &&
          ib < ia &&
          ps + ia >= fs - 3 &&
          fh - poleLow <= 0.5 * pole &&
          cPrev >= cFs
        ) {
          if (
            emit(`BEAR_FLAG:${String(ps + ia)}`, {
              kind: "BEAR_FLAG",
              family: "CONTINUATION",
              direction: -1,
              index: t,
              line: fl - buf,
              stop: fh + pad,
              target: fl - p.flagTargetRatio * pole,
              height: pole,
              pivots: [],
              lines: flagLines(fh, fl),
              reason: `pole ${pole.toFixed(2)} down, ${String(m)}-bar pause, closed below it`,
            })
          )
            flagged.add(-1);
        }
      }
    }
  }
  return out;
}

export type ChartPatternStatus =
  "CONFIRMED" | "TARGET_HIT" | "STOPPED" | "FAILED" | "EXPIRED";

/**
 * Where a confirmed pattern stands at the last bar: the stop or target
 * touched (the stop first when one bar holds both), FAILED on a close back
 * inside the line within `failWithin` bars, EXPIRED after `maxHold` bars,
 * otherwise still CONFIRMED. `index` is the bar that decided it.
 */
export function chartPatternOutcome(
  bars: readonly LevelBar[],
  s: ChartPatternSignal,
  opts: { failWithin?: number; maxHold?: number } = {},
): { status: ChartPatternStatus; index: number | null } {
  const failWithin = opts.failWithin ?? 6;
  const maxHold = opts.maxHold ?? 72;
  const d = s.direction;
  for (let k = s.index + 1; k < bars.length; k += 1) {
    const b = bars[k];
    if (b === undefined) break;
    if (d === 1 ? b.low <= s.stop : b.high >= s.stop)
      return { status: "STOPPED", index: k };
    if (d === 1 ? b.high >= s.target : b.low <= s.target)
      return { status: "TARGET_HIT", index: k };
    if (k - s.index <= failWithin && d * (b.close - s.line) < 0)
      return { status: "FAILED", index: k };
    if (k - s.index >= maxHold) return { status: "EXPIRED", index: k };
  }
  return { status: "CONFIRMED", index: null };
}

/** The video's "trap": a break that failed, traded the other way. */
export interface FailedBreakout {
  /** The pattern whose break failed. */
  kind: ChartPatternKind;
  /** The bar whose close came back inside. */
  index: number;
  direction: 1 | -1;
  stop: number;
  target: number;
}

/**
 * The kit's `trap_intents`: within `within` bars of the break, the first
 * close back beyond the line is a signal against the break — stop past the
 * failed move's extreme, target `rr` times the risk. A hypothesis to test,
 * not a rule.
 */
export function failedBreakout(
  bars: readonly LevelBar[],
  atr: readonly (number | null)[],
  s: ChartPatternSignal,
  opts: { within?: number; rr?: number; pad?: number } = {},
): FailedBreakout | null {
  const within = opts.within ?? 6;
  const rr = opts.rr ?? 2;
  const pad = opts.pad ?? 0.1;
  const d = s.direction;
  for (let u = s.index + 1; u <= s.index + within && u < bars.length; u += 1) {
    const b = bars[u];
    if (b === undefined) break;
    if (d * (b.close - s.line) >= 0) continue;
    const span = bars.slice(s.index, u + 1);
    const a = atr[u] ?? 0;
    const stop =
      d === 1
        ? Math.max(...span.map((x) => x.high)) + pad * a
        : Math.min(...span.map((x) => x.low)) - pad * a;
    const risk = d * (stop - b.close);
    if (!(risk > 0)) return null;
    return {
      kind: s.kind,
      index: u,
      direction: d === 1 ? -1 : 1,
      stop,
      target: b.close - d * rr * risk,
    };
  }
  return null;
}
