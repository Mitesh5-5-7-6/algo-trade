"""Chart-pattern detectors that follow skill1-chart-pattern-rules.

Causal by construction:
  * pivots come from a ZigZag with minimum swing = k x ATR(14); a pivot is only used from the bar where the reversal confirms it
  * a signal is raised on a bar CLOSE that is beyond the pattern line (first close beyond only)
  * stop / target are computed from the pattern geometry (skill1 table)
Each detector emits Intent objects tagged with the pattern name. Trades are simulated per tag by the engine.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from engine import Intent, atr

DEFAULT = dict(
    k=2.0,            # ZigZag swing, in ATR
    buf=0.1,          # close must be beyond the line by this many ATR
    tol=0.5,          # double top/bottom: equal-level tolerance (ATR)
    min_h=2.0,        # minimum pattern height (ATR)
    max_age=120,      # first pivot -> trigger, bars
    max_wait=40,      # last pivot -> trigger, bars
    trend_L=20,       # look-back for "there was a trend before"
    trend_min=2.0,    # the trend must be at least this many ATR
    flat_tol=0.6,     # triangles: flat line tolerance (ATR)
    slope_min=0.6,    # triangles: sloping line must move at least this (ATR)
    wedge_min=0.3,
    pole_min=5.0,     # flag pole size (ATR)
    pole_lens=(6, 10, 15),
    flag_lens=(4, 6, 8, 10, 12),
    flag_ratio=1.0,   # target = ratio x pole (skill1: PDF 1.0, video ~0.8)
    stop_pad=0.1,
    hold=72,          # time stop in bars
    sym_trend_only=False,
)


def detect(df: pd.DataFrame, **kw) -> list[Intent]:
    p = {**DEFAULT, **kw}
    o, h, l, c = (df[x].to_numpy() for x in ("Open", "High", "Low", "Close"))
    a = atr(df).to_numpy()
    n = len(df)
    buf, pad, L = p["buf"], p["stop_pad"], p["trend_L"]
    piv: list[tuple[int, float, str]] = []
    out: list[Intent] = []
    used: set = set()

    # rolling flag edges, shifted so index t uses bars t-n .. t-1 only
    hs, ls = pd.Series(h), pd.Series(l)
    fh_arr = {m: hs.rolling(m).max().shift(1).to_numpy() for m in p["flag_lens"]}
    fl_arr = {m: ls.rolling(m).min().shift(1).to_numpy() for m in p["flag_lens"]}

    def up_before(i0, price, at):
        j = i0 - L
        return j >= 0 and c[j] <= price - p["trend_min"] * at

    def dn_before(i0, price, at):
        j = i0 - L
        return j >= 0 and c[j] >= price + p["trend_min"] * at

    def emit(name, t, side, stop, target, key, **meta):
        kk = (name, key)
        if kk in used:
            return
        risk = abs(c[t] - stop)
        if risk <= 0:
            return
        if side > 0 and not (stop < c[t] < target):
            return
        if side < 0 and not (target < c[t] < stop):
            return
        used.add(kk)
        out.append(Intent(i=t, side=side, stop=float(stop), target=float(target), max_hold=p["hold"], tag=name,
                          meta=dict(rr=abs(target - c[t]) / risk, **meta)))

    trend = 0
    hi_i = hi_p = lo_i = lo_p = None
    cand_i = cand_p = None
    start = max(p["pole_lens"]) + max(p["flag_lens"]) + 2

    for t in range(n):
        at = a[t]
        if np.isnan(at):
            continue
        thr = p["k"] * at
        # ------------------------------------------------ causal ZigZag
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
                    piv.append((lo_i, lo_p, "L")); trend = 1; cand_i, cand_p = hi_i, hi_p
                else:
                    piv.append((hi_i, hi_p, "H")); trend = -1; cand_i, cand_p = lo_i, lo_p
        elif trend == 1:
            if h[t] > cand_p:
                cand_i, cand_p = t, h[t]
            elif cand_p - l[t] >= thr:
                piv.append((cand_i, cand_p, "H")); trend = -1; cand_i, cand_p = t, l[t]
        else:
            if l[t] < cand_p:
                cand_i, cand_p = t, l[t]
            elif h[t] - cand_p >= thr:
                piv.append((cand_i, cand_p, "L")); trend = 1; cand_i, cand_p = t, h[t]

        if t < start:
            continue

        # ------------------------------------------------ double top / bottom
        if len(piv) >= 3:
            A, B, C = piv[-3], piv[-2], piv[-1]
            if A[2] == "H" and C[2] == "H":
                hgt = (A[1] + C[1]) / 2 - B[1]
                if (abs(A[1] - C[1]) <= p["tol"] * at and hgt >= p["min_h"] * at and C[0] - A[0] >= 5
                        and t - A[0] <= p["max_age"] and t - C[0] <= p["max_wait"] and up_before(A[0], A[1], at)):
                    lvl = B[1] - buf * at
                    if c[t] < lvl and np.all(c[C[0]:t] >= lvl):
                        emit("double_top", t, -1, max(A[1], C[1]) + pad * at, B[1] - hgt, C[0], line=lvl)
            if A[2] == "L" and C[2] == "L":
                hgt = B[1] - (A[1] + C[1]) / 2
                if (abs(A[1] - C[1]) <= p["tol"] * at and hgt >= p["min_h"] * at and C[0] - A[0] >= 5
                        and t - A[0] <= p["max_age"] and t - C[0] <= p["max_wait"] and dn_before(A[0], A[1], at)):
                    lvl = B[1] + buf * at
                    if c[t] > lvl and np.all(c[C[0]:t] <= lvl):
                        emit("double_bottom", t, 1, min(A[1], C[1]) - pad * at, B[1] + hgt, C[0], line=lvl)

        # ------------------------------------------------ head and shoulders (and inverse)
        if len(piv) >= 5:
            LS, N1, HD, N2, RS = piv[-5:]
            if LS[2] == "H" and N1[2] == "L" and HD[2] == "H" and N2[2] == "L" and RS[2] == "H":
                nk = (N1[1] + N2[1]) / 2
                hgt = HD[1] - nk
                if (HD[1] > LS[1] + 0.5 * at and HD[1] > RS[1] + 0.5 * at and hgt >= p["min_h"] * at
                        and abs(LS[1] - RS[1]) <= 0.35 * hgt and abs(N1[1] - N2[1]) <= 0.35 * hgt
                        and t - LS[0] <= p["max_age"] and t - RS[0] <= p["max_wait"] and up_before(LS[0], LS[1], at)):
                    sl_ = (N2[1] - N1[1]) / (N2[0] - N1[0])
                    line = lambda x: N1[1] + sl_ * (x - N1[0])  # noqa: E731
                    xs = np.arange(RS[0], t + 1)
                    if c[t] < line(t) - buf * at and np.all(c[RS[0]:t] >= line(xs[:-1]) - buf * at):
                        emit("head_shoulders", t, -1, RS[1] + pad * at, line(t) - (HD[1] - line(HD[0])), RS[0], line=line(t) - buf * at)
            if LS[2] == "L" and N1[2] == "H" and HD[2] == "L" and N2[2] == "H" and RS[2] == "L":
                nk = (N1[1] + N2[1]) / 2
                hgt = nk - HD[1]
                if (HD[1] < LS[1] - 0.5 * at and HD[1] < RS[1] - 0.5 * at and hgt >= p["min_h"] * at
                        and abs(LS[1] - RS[1]) <= 0.35 * hgt and abs(N1[1] - N2[1]) <= 0.35 * hgt
                        and t - LS[0] <= p["max_age"] and t - RS[0] <= p["max_wait"] and dn_before(LS[0], LS[1], at)):
                    sl_ = (N2[1] - N1[1]) / (N2[0] - N1[0])
                    line = lambda x: N1[1] + sl_ * (x - N1[0])  # noqa: E731
                    xs = np.arange(RS[0], t + 1)
                    if c[t] > line(t) + buf * at and np.all(c[RS[0]:t] <= line(xs[:-1]) + buf * at):
                        emit("inv_head_shoulders", t, 1, RS[1] - pad * at, line(t) + (line(HD[0]) - HD[1]), RS[0], line=line(t) + buf * at)

        # ------------------------------------------------ triangles and wedges (4 alternating pivots)
        if len(piv) >= 4:
            q = piv[-4:]
            kinds = "".join(x[2] for x in q)
            if kinds in ("HLHL", "LHLH"):
                H1, H2 = [x for x in q if x[2] == "H"]
                L1, L2 = [x for x in q if x[2] == "L"]
                first, last = q[0][0], q[-1][0]
                if t - first <= p["max_age"] and t - last <= p["max_wait"]:
                    sh = (H2[1] - H1[1]) / (H2[0] - H1[0])
                    sl_ = (L2[1] - L1[1]) / (L2[0] - L1[0])
                    upf = lambda x: H1[1] + sh * (x - H1[0])  # noqa: E731
                    lof = lambda x: L1[1] + sl_ * (x - L1[0])  # noqa: E731
                    xs = np.arange(last, t)
                    wid0 = upf(first) - lof(first)
                    # ascending triangle
                    if abs(H2[1] - H1[1]) <= p["flat_tol"] * at and L2[1] - L1[1] >= p["slope_min"] * at:
                        R = max(H1[1], H2[1])
                        hgt = R - L1[1]
                        if hgt >= p["min_h"] * at and c[t] > R + buf * at and np.all(c[last:t] <= R + buf * at):
                            emit("asc_triangle", t, 1, L2[1] - pad * at, R + hgt, last, line=R + buf * at)
                    # descending triangle
                    if abs(L2[1] - L1[1]) <= p["flat_tol"] * at and H1[1] - H2[1] >= p["slope_min"] * at:
                        S = min(L1[1], L2[1])
                        hgt = H1[1] - S
                        if hgt >= p["min_h"] * at and c[t] < S - buf * at and np.all(c[last:t] >= S - buf * at):
                            emit("desc_triangle", t, -1, H2[1] + pad * at, S - hgt, last, line=S - buf * at)
                    # symmetrical triangle (lower highs + higher lows)
                    if H1[1] - H2[1] >= p["slope_min"] * at and L2[1] - L1[1] >= p["slope_min"] * at:
                        if wid0 >= p["min_h"] * at and upf(t) > lof(t):
                            if c[t] > upf(t) + buf * at and np.all(c[last:t] <= upf(xs) + buf * at):
                                if (not p["sym_trend_only"]) or up_before(first, c[first], at):
                                    emit("sym_triangle", t, 1, L2[1] - pad * at, upf(t) + wid0, ("up", last), line=upf(t) + buf * at)
                            if c[t] < lof(t) - buf * at and np.all(c[last:t] >= lof(xs) - buf * at):
                                if (not p["sym_trend_only"]) or dn_before(first, c[first], at):
                                    emit("sym_triangle", t, -1, H2[1] + pad * at, lof(t) - wid0, ("dn", last), line=lof(t) - buf * at)
                    # rising wedge (bearish) / falling wedge (bullish)
                    if H2[1] > H1[1] + p["wedge_min"] * at and L2[1] > L1[1] + p["wedge_min"] * at and sl_ > sh > 0:
                        if wid0 >= p["min_h"] * at and upf(t) > lof(t):
                            if c[t] < lof(t) - buf * at and np.all(c[last:t] >= lof(xs) - buf * at):
                                emit("rising_wedge", t, -1, H2[1] + pad * at, lof(t) - wid0, last, line=lof(t) - buf * at)
                    if H2[1] < H1[1] - p["wedge_min"] * at and L2[1] < L1[1] - p["wedge_min"] * at and sh < sl_ < 0:
                        if wid0 >= p["min_h"] * at and upf(t) > lof(t):
                            if c[t] > upf(t) + buf * at and np.all(c[last:t] <= upf(xs) + buf * at):
                                emit("falling_wedge", t, 1, L2[1] - pad * at, upf(t) + wid0, last, line=upf(t) + buf * at)

        # ------------------------------------------------ flags (pole + tight pause), skill1: first close beyond the flag edge
        for m in p["flag_lens"]:
            fh, fl = fh_arr[m][t], fl_arr[m][t]
            if np.isnan(fh):
                continue
            bull_break = c[t] > fh + buf * at and c[t - 1] <= fh + buf * at
            bear_break = c[t] < fl - buf * at and c[t - 1] >= fl - buf * at
            if not (bull_break or bear_break):
                continue
            fs = t - m
            for pl in p["pole_lens"]:
                ps = fs - pl
                if ps < 0:
                    continue
                seg_h, seg_l = h[ps:fs], l[ps:fs]
                ib, ia = int(np.argmax(seg_h)), int(np.argmin(seg_l))
                pole = seg_h[ib] - seg_l[ia]
                if pole < p["pole_min"] * at or (fh - fl) > 0.5 * pole:
                    continue
                if bull_break and ia < ib and ps + ib >= fs - 3 and seg_h[ib] - fl <= 0.5 * pole and c[t - 1] <= c[fs]:
                    emit("bull_flag", t, 1, fl - pad * at, fh + p["flag_ratio"] * pole, ps + ib, pole=pole, line=fh + buf * at)
                if bear_break and ib < ia and ps + ia >= fs - 3 and fh - seg_l[ia] <= 0.5 * pole and c[t - 1] >= c[fs]:
                    emit("bear_flag", t, -1, fh + pad * at, fl - p["flag_ratio"] * pole, ps + ia, pole=pole, line=fl - buf * at)
    return out


def ht_bias(df: pd.DataFrame, rule: str = "1D", span: int = 20) -> np.ndarray:
    """Higher-timeframe trend bias per bar, causal (uses the PREVIOUS completed higher-TF bar)."""
    if rule == "1D":
        d = df.Close.resample("1D").last().dropna()
        e = d.ewm(span=span, adjust=False).mean()
        b = np.sign(d - e).shift(1)               # value on day D comes from the close of day D-1
        return b.reindex(df.index.floor("D")).fillna(0).to_numpy()
    w = df.Close.resample("W-SUN").last().dropna()
    e = w.ewm(span=span, adjust=False).mean()
    b = np.sign(w - e)                            # labelled by the Sunday that ends the week
    key = df.index.floor("D") - pd.Timedelta(days=1)   # only a week that ended BEFORE this day
    return b.reindex(key, method="ffill").fillna(0).to_numpy()
