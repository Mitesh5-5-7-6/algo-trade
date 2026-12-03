"""Candlestick signals from skill2 section 2 (thresholds exactly as written there), plus context filters and outcome statistics.

Directional patterns (side is fixed by the pattern's name, the way a trader would use it):
  hammer(+) hanging_man(-) inv_hammer(+) shooting_star(-) bull_engulf(+) bear_engulf(-) bull_harami(+) bear_harami(-)
  morning_star(+) evening_star(-) bull_marubozu(+) bear_marubozu(-)       (doji is neutral and is only a building block)
Context filters (the skill says a candle is a trigger only at a level and in the right trend):
  trend  : reversal patterns need a 10-bar move of >= 1.5 ATR INTO the pattern against its direction; marubozu needs the same
           move in its own direction
  level  : the pattern extreme sits within 0.35 ATR of >= 2 already-confirmed ZigZag pivots from >= 4 ATR swings (an S/R cluster)
  ht     : the higher-timeframe bias (previous completed daily/weekly EMA) agrees with the signal side
Size filter [Eng]: signal bar range >= 0.7 ATR (nobody trades a 0.2-ATR hammer).
"""
from __future__ import annotations

import numpy as np
import pandas as pd
from numpy.lib.stride_tricks import sliding_window_view

from engine import atr
from levels import level_touches


def _sh(x: np.ndarray, d: int) -> np.ndarray:
    y = np.roll(x.astype(float), d)
    y[:d] = np.nan
    return y


def candle_signals(df: pd.DataFrame, size_min: float = 0.7):
    o, h, l, c = (df[x].to_numpy() for x in ("Open", "High", "Low", "Close"))
    a = atr(df).to_numpy()
    body, rng = np.abs(c - o), h - l
    upw, low_w = h - np.maximum(o, c), np.minimum(o, c) - l
    o1, c1, h1, l1 = _sh(o, 1), _sh(c, 1), _sh(h, 1), _sh(l, 1)
    o2, c2, h2, l2 = _sh(o, 2), _sh(c, 2), _sh(h, 2), _sh(l, 2)
    body1, rng1 = np.abs(c1 - o1), h1 - l1
    body2, rng2 = np.abs(c2 - o2), h2 - l2
    with np.errstate(invalid="ignore"):
        big = rng >= size_min * a
        hammer_shape = big & (low_w >= 2 * body) & (upw <= 0.1 * rng)
        inv_shape = big & (upw >= 2 * body) & (low_w <= 0.1 * rng)
        maru_bull = big & (c > o) & (body >= 0.9 * rng) & (upw <= 0.05 * rng) & (low_w <= 0.05 * rng)
        maru_bear = big & (c < o) & (body >= 0.9 * rng) & (upw <= 0.05 * rng) & (low_w <= 0.05 * rng)
        bull_eng = big & (c1 < o1) & (c > o) & (o <= c1) & (c >= o1) & (body1 >= 0.3 * a)
        bear_eng = big & (c1 > o1) & (c < o) & (o >= c1) & (c <= o1) & (body1 >= 0.3 * a)
        bull_har = (c1 < o1) & (c > o) & (o >= c1) & (c <= o1) & (body < body1) & (body1 >= 0.6 * a)
        bear_har = (c1 > o1) & (c < o) & (o <= c1) & (c >= o1) & (body < body1) & (body1 >= 0.6 * a)
        morning = ((c2 < o2) & (body2 >= 0.6 * rng2) & (rng2 >= size_min * a) & (rng1 > 0) & (body1 <= 0.3 * rng1)
                   & (np.maximum(o1, c1) <= c2 + 0.1 * a) & (c > o) & (body >= 0.5 * rng) & (c >= (o2 + c2) / 2))
        evening = ((c2 > o2) & (body2 >= 0.6 * rng2) & (rng2 >= size_min * a) & (rng1 > 0) & (body1 <= 0.3 * rng1)
                   & (np.minimum(o1, c1) >= c2 - 0.1 * a) & (c < o) & (body >= 0.5 * rng) & (c <= (o2 + c2) / 2))
    spec = {
        "hammer": (hammer_shape, 1, "down", 0), "hanging_man": (hammer_shape, -1, "up", 0),
        "inv_hammer": (inv_shape, 1, "down", 0), "shooting_star": (inv_shape, -1, "up", 0),
        "bull_engulf": (bull_eng, 1, "down", 1), "bear_engulf": (bear_eng, -1, "up", 1),
        "bull_harami": (bull_har, 1, "down", 1), "bear_harami": (bear_har, -1, "up", 1),
        "morning_star": (morning, 1, "down", 2), "evening_star": (evening, -1, "up", 2),
        "bull_marubozu": (maru_bull, 1, "up", 0), "bear_marubozu": (maru_bear, -1, "down", 0),
    }
    out = {}
    for name, (m, side, need, d) in spec.items():
        mm = np.nan_to_num(m.astype(float)).astype(bool)
        mm[:15] = False
        out[name] = dict(mask=mm, side=side, need=need, d=d)
    return out


def trend_flags(df: pd.DataFrame, L: int = 10, m: float = 1.5):
    """tdn[s] / tup[s]: the bars BEFORE bar s moved down / up by >= m ATR over L bars (uses only bars <= s-1)."""
    c = df.Close.to_numpy()
    a = atr(df).to_numpy()
    cm1, cmL, am1 = np.roll(c, 1), np.roll(c, L + 1), np.roll(a, 1)
    with np.errstate(invalid="ignore"):
        tdn = cm1 <= cmL - m * am1
        tup = cm1 >= cmL + m * am1
    tdn[:L + 2] = False
    tup[:L + 2] = False
    return tdn, tup


def contexts(df: pd.DataFrame, info: dict, piv, htb: np.ndarray, tdn, tup, tol: float = 0.35):
    """boolean arrays per context name for one pattern."""
    mask, side, need, d = info["mask"], info["side"], info["need"], info["d"]
    h, l = df.High.to_numpy(), df.Low.to_numpy()
    a = atr(df).to_numpy()
    base_t = np.roll(tdn if need == "down" else tup, d)
    base_t[:d] = False
    idx = np.nonzero(mask)[0]
    lvl = np.zeros(len(df), bool)
    for t in idx:
        ext = l[t - d:t + 1].min() if side > 0 else h[t - d:t + 1].max()
        lvl[t] = level_touches(piv, t, ext, tol * a[t]) >= 2
    ht = (htb == side)
    return {
        "all": mask,
        "trend": mask & base_t,
        "level": mask & lvl,
        "trend_level": mask & base_t & lvl,
        "all_ht": mask & ht,
        "trend_level_ht": mask & base_t & lvl & ht,
    }


def thin(idx: np.ndarray, gap: int) -> np.ndarray:
    """greedy: keep a signal only if it is >= gap bars after the previously kept one (no overlapping outcome windows)."""
    keep, last = [], -10 ** 9
    for t in idx:
        if t - last >= gap:
            keep.append(t)
            last = t
    return np.array(keep, dtype=int)


def fwd_all(df: pd.DataFrame, side: int, H: int = 6) -> np.ndarray:
    """direction-adjusted forward move in ATR units for EVERY bar: side*(close[t+H]-open[t+1])/ATR[t]  (nan where unavailable)."""
    o, c = df.Open.to_numpy(), df.Close.to_numpy()
    a = atr(df).to_numpy()
    n = len(df)
    out = np.full(n, np.nan)
    t = np.arange(0, n - H)
    out[t] = side * (c[t + H] - o[t + 1]) / a[t]
    return out


def barrier_all(df: pd.DataFrame, side: int, x: float = 1.0, N: int = 12) -> np.ndarray:
    """1 = favourable barrier (+x ATR) hit first, 0 = adverse barrier first (ties count as adverse), nan = neither within N bars."""
    o, h, l = df.Open.to_numpy(), df.High.to_numpy(), df.Low.to_numpy()
    a = atr(df).to_numpy()
    n = len(df)
    out = np.full(n, np.nan)
    T = np.arange(0, n - N)
    j = T + 1
    ent = o[j]
    up, dn = ent + x * a[T], ent - x * a[T]
    Hh = sliding_window_view(h, N)[j]
    Ll = sliding_window_view(l, N)[j]
    if side > 0:
        fav, adv = Hh >= up[:, None], Ll <= dn[:, None]
    else:
        fav, adv = Ll <= dn[:, None], Hh >= up[:, None]
    ff = np.where(fav.any(1), fav.argmax(1), N + 1)
    fa = np.where(adv.any(1), adv.argmax(1), N + 1)
    res = np.full(len(T), np.nan)
    res[(ff < fa)] = 1.0
    res[(fa <= ff) & (fa <= N)] = 0.0
    out[T] = res
    return out
