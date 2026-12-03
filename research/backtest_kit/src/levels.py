"""Causal support/resistance machinery for skill2 (price-action toolkit).

zigzag()        : same causal ZigZag as patterns.py, but returns the confirmation bar for every pivot
level_touches() : for a price at bar t, how many already-confirmed pivots sit within a tolerance (an 'at a level' test)
sr_retest()     : S/R zones from clustered pivots -> close-beyond break -> retest with rejection candle (skill2 section 3)
Nothing here looks past bar t when it makes a decision at bar t (checked by truncation test in run_skill2.py).
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from engine import Intent, atr


def zigzag(df: pd.DataFrame, k: float = 1.5):
    """returns arrays (conf, idx, price, kind): pivot idx/price is known from bar `conf` on. kind +1 = swing high, -1 = swing low."""
    h, l = df.High.to_numpy(), df.Low.to_numpy()
    a = atr(df).to_numpy()
    n = len(df)
    out = []
    trend = 0
    hi_i = hi_p = lo_i = lo_p = None
    cand_i = cand_p = None
    for t in range(n):
        at = a[t]
        if np.isnan(at):
            continue
        thr = k * at
        if trend == 0:
            if hi_i is None:
                hi_i, hi_p, lo_i, lo_p = t, h[t], t, l[t]
            else:
                if h[t] > hi_p:
                    hi_i, hi_p = t, h[t]
                if l[t] < lo_p:
                    lo_i, lo_p = t, l[t]
            if hi_p - lo_p >= thr:
                if lo_i < hi_i:
                    out.append((t, lo_i, lo_p, -1)); trend = 1; cand_i, cand_p = hi_i, hi_p
                else:
                    out.append((t, hi_i, hi_p, 1)); trend = -1; cand_i, cand_p = lo_i, lo_p
        elif trend == 1:
            if h[t] > cand_p:
                cand_i, cand_p = t, h[t]
            elif cand_p - l[t] >= thr:
                out.append((t, cand_i, cand_p, 1)); trend = -1; cand_i, cand_p = t, l[t]
        else:
            if l[t] < cand_p:
                cand_i, cand_p = t, l[t]
            elif h[t] - cand_p >= thr:
                out.append((t, cand_i, cand_p, -1)); trend = 1; cand_i, cand_p = t, h[t]
    if not out:
        z = np.array([], dtype=float)
        return z.astype(int), z.astype(int), z, z.astype(int)
    arr = np.array(out, dtype=float)
    return arr[:, 0].astype(int), arr[:, 1].astype(int), arr[:, 2], arr[:, 3].astype(int)


def level_touches(piv, t: int, price: float, tol: float, min_age: int = 3) -> int:
    """number of pivots confirmed before bar t (and formed at least min_age bars ago) within `tol` of `price`."""
    conf, idx, pr, _ = piv
    m = int(np.searchsorted(conf, t, side="left"))     # pivots with conf < t
    if m == 0:
        return 0
    ok = (np.abs(pr[:m] - price) <= tol) & (idx[:m] <= t - min_age)
    return int(ok.sum())


def sr_retest(df: pd.DataFrame, k: float = 1.5, width: float = 0.4, min_touch: int = 2, buf: float = 0.25,
              tol: float = 0.25, M: int = 12, min_rr: float = 2.0, fixed_rr: float | None = None, hold: int = 48,
              chase: bool = False, lookback: int = 1500):
    """Break-and-retest detector.

    zone      : cluster of confirmed pivots (both highs and lows) within width x ATR, valid once it has >= min_touch pivots
    break     : first CLOSE beyond zone level by buf x ATR (from the other side)
    retest    : within M bars a bar whose range comes back to within tol x ATR of the level, closing on the break side with a
                rejection body (close in the favourable 40% of the range, body in break direction)
    entry     : next open after the rejection bar.  stop: beyond zone and rejection extreme.
    target    : next valid zone in the trade direction, must give RR >= min_rr (else no trade);  fixed_rr overrides with R multiple
    chase=True: ignore the retest, enter right after the break close (stop beyond the zone, target fixed_rr or 2R)  [the thing skill2 says not to do]
    """
    o, h, l, c = (df[x].to_numpy() for x in ("Open", "High", "Low", "Close"))
    a = atr(df).to_numpy()
    n = len(df)
    pc, pi, pp, pk = zigzag(df, k)
    ptr = 0
    lv, tc, vs, last = [], [], [], []   # zone level, touches, bar where it became valid (>= min_touch), last touch bar
    events = []                        # active break events: dict(zone_level, dir, t, expire)
    out: list[Intent] = []
    for t in range(1, n):
        at = a[t]
        if np.isnan(at):
            continue
        # 1) update zones with pivots confirmed on this bar
        while ptr < len(pc) and pc[ptr] <= t:
            price = pp[ptr]
            w = width * a[pc[ptr]]
            placed = False
            for j in range(len(lv)):
                if abs(lv[j] - price) <= w:
                    lv[j] = (lv[j] * tc[j] + price) / (tc[j] + 1)
                    tc[j] += 1
                    last[j] = pc[ptr]
                    if tc[j] == min_touch and vs[j] > pc[ptr]:
                        vs[j] = pc[ptr]
                    placed = True
                    break
            if not placed:
                lv.append(price); tc.append(1); last.append(pc[ptr])
                vs.append(pc[ptr] if min_touch <= 1 else 10 ** 9)
            ptr += 1
        if not lv:
            continue
        L = np.array(lv)
        VS = np.array(vs)
        LA = np.array(last)
        valid = (VS < t) & (t - LA < lookback)
        # 2) process active break events (retest logic) BEFORE registering new breaks (so a break and its own retest can't be one bar)
        if not chase:
            keep = []
            for ev in events:
                if t > ev["expire"]:
                    continue
                Lz, d = ev["level"], ev["dir"]
                rng = h[t] - l[t]
                if d > 0:
                    if c[t] < Lz - buf * at:
                        continue                                   # break failed, drop it
                    touched = l[t] <= Lz + tol * at
                    reject = c[t] > o[t] and c[t] > Lz and rng > 0 and (c[t] - l[t]) >= 0.6 * rng
                    if touched and reject:
                        stop = min(l[t], Lz) - 0.25 * at
                        risk = c[t] - stop
                        if fixed_rr is not None:
                            tgt = c[t] + fixed_rr * risk
                        else:
                            above = L[valid & (L > c[t] + 0.5 * at)]
                            tgt = above.min() if len(above) else np.nan
                        if risk > 0 and not np.isnan(tgt) and tgt > c[t] and (tgt - c[t]) / risk >= min_rr - 1e-9:
                            out.append(Intent(i=t, side=1, stop=float(stop), target=float(tgt), max_hold=hold, tag="retest_long",
                                              meta=dict(rr=(tgt - c[t]) / risk, line=float(Lz))))
                        continue                                   # one retest per break
                else:
                    if c[t] > Lz + buf * at:
                        continue
                    touched = h[t] >= Lz - tol * at
                    reject = c[t] < o[t] and c[t] < Lz and rng > 0 and (h[t] - c[t]) >= 0.6 * rng
                    if touched and reject:
                        stop = max(h[t], Lz) + 0.25 * at
                        risk = stop - c[t]
                        if fixed_rr is not None:
                            tgt = c[t] - fixed_rr * risk
                        else:
                            below = L[valid & (L < c[t] - 0.5 * at)]
                            tgt = below.max() if len(below) else np.nan
                        if risk > 0 and not np.isnan(tgt) and tgt < c[t] and (c[t] - tgt) / risk >= min_rr - 1e-9:
                            out.append(Intent(i=t, side=-1, stop=float(stop), target=float(tgt), max_hold=hold, tag="retest_short",
                                              meta=dict(rr=(c[t] - tgt) / risk, line=float(Lz))))
                        continue
                keep.append(ev)
            events = keep
        # 3) new breaks: first close beyond level +/- buf x ATR
        up = valid & (c[t - 1] <= L + buf * at) & (c[t] > L + buf * at)
        dn = valid & (c[t - 1] >= L - buf * at) & (c[t] < L - buf * at)
        for j in np.nonzero(up)[0]:
            if chase:
                stop = L[j] - 0.5 * at
                risk = c[t] - stop
                r_ = fixed_rr or 2.0
                if risk > 0:
                    out.append(Intent(i=t, side=1, stop=float(stop), target=float(c[t] + r_ * risk), max_hold=hold, tag="chase_long",
                                      meta=dict(rr=r_, line=float(L[j]))))
                break
            events.append(dict(level=float(L[j]), dir=1, expire=t + M))
        for j in np.nonzero(dn)[0]:
            if chase:
                stop = L[j] + 0.5 * at
                risk = stop - c[t]
                r_ = fixed_rr or 2.0
                if risk > 0:
                    out.append(Intent(i=t, side=-1, stop=float(stop), target=float(c[t] - r_ * risk), max_hold=hold, tag="chase_short",
                                      meta=dict(rr=r_, line=float(L[j]))))
                break
            events.append(dict(level=float(L[j]), dir=-1, expire=t + M))
    return out
