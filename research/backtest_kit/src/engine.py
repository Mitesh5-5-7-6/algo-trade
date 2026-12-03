"""Small, auditable backtest engine.

Conventions (match the skills):
  * signal is evaluated on a bar CLOSE (bar index i)
  * the order fills at the OPEN of the next bar (i + 1)
  * stop and target are checked intrabar; if both are inside one bar the STOP is assumed first
  * a stop that is gapped through fills at the bar open (worse than the stop)
  * one position at a time
  * costs are charged per side as a fraction of price, and converted to R
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd


@dataclass
class Intent:
    i: int                  # signal bar index (bar close)
    side: int               # +1 long, -1 short
    stop: float
    target: float
    max_hold: int | None = None
    tag: str = ""
    meta: dict = field(default_factory=dict)


# ----------------------------------------------------------------------------- data
def load_csv(path: str, start: str | None = None) -> pd.DataFrame:
    df = pd.read_csv(path, index_col=0, parse_dates=True)
    df = df[~df.index.duplicated()].sort_index()
    df = df.dropna(subset=["Open", "High", "Low", "Close"])
    df = df[(df.High >= df.Low) & (df.Open > 0)]
    if start:
        df = df[df.index >= pd.Timestamp(start, tz=df.index.tz)]
    return df


def atr(df: pd.DataFrame, n: int = 14) -> pd.Series:
    pc = df.Close.shift(1)
    tr = pd.concat([df.High - df.Low, (df.High - pc).abs(), (df.Low - pc).abs()], axis=1).max(axis=1)
    return tr.ewm(alpha=1 / n, adjust=False, min_periods=n).mean()


def ema(s: pd.Series, n: int) -> pd.Series:
    return s.ewm(span=n, adjust=False).mean()


# ----------------------------------------------------------------------------- execution
def simulate(df: pd.DataFrame, intents: list[Intent], cost_side: float = 0.0, day_flat: bool = False,
             min_risk_atr: float = 0.5, entry_mode: str = "next_open", intrabar: str = "stop_first") -> pd.DataFrame:
    """min_risk_atr: skip an entry whose real fill (next open) leaves less than this many ATR(14) (value at the
    signal bar) between entry and stop. Reason: when a gap lands the fill almost on the stop, R explodes (and costs in R
    explode with it); no real account would take that trade. Causal: fill price and ATR are both known at entry.

    entry_mode : "next_open" (the correct, tradable convention); "signal_close" (optimistic: fills at the close of the
                 signal bar, a price you cannot get after seeing that close); "signal_open" (look-ahead error: fills at the
                 OPEN of the signal bar). The last two exist only to measure how big the lie is.
    intrabar   : "stop_first" (pessimistic and safe when stop and target sit inside one bar), "target_first" (optimistic) or
                 "tv_path" (what TradingView's Strategy Tester assumes, decided by the bar's open/high/low)."""
    o = df.Open.to_numpy()
    h = df.High.to_numpy()
    l = df.Low.to_numpy()
    c = df.Close.to_numpy()
    n = len(df)
    idx = df.index
    if day_flat:
        day = idx.normalize().asi8
        day_last = np.r_[np.nonzero(day[1:] != day[:-1])[0], n - 1]      # last bar index of every day
    a = atr(df).to_numpy() if min_risk_atr else None
    rows = []
    next_free = 0
    for it in sorted(intents, key=lambda x: x.i):
        j = it.i + 1
        if j >= n or j < next_free:
            continue
        if entry_mode == "next_open":
            entry = o[j]
        elif entry_mode == "signal_close":
            entry = c[it.i]
        else:                       # "signal_open": look-ahead error, fills at the open of the bar whose CLOSE created the signal
            entry = o[it.i]
        side = it.side
        stop, tgt = it.stop, it.target
        if side > 0 and not (stop < entry < tgt):
            continue
        if side < 0 and not (tgt < entry < stop):
            continue
        risk = abs(entry - stop)
        if risk <= 0:
            continue
        if min_risk_atr:
            av = a[it.i]
            if np.isnan(av) or risk < min_risk_atr * av:
                continue
        end = n - 1
        if it.max_hold:
            end = min(end, j + it.max_hold - 1)
        if day_flat:
            end = min(end, int(day_last[np.searchsorted(day_last, j)]))
        lo, hi, op = l[j:end + 1], h[j:end + 1], o[j:end + 1]
        if side > 0:
            s_hit, t_hit = lo <= stop, hi >= tgt
        else:
            s_hit, t_hit = hi >= stop, lo <= tgt
        big = 10 ** 9
        si = int(np.argmax(s_hit)) if s_hit.any() else big
        ti = int(np.argmax(t_hit)) if t_hit.any() else big
        if intrabar == "tv_path":
            # TradingView broker-emulator rule: if the open is closer to the high than to the low the bar is assumed to run
            # open->high->low->close, otherwise open->low->high->close. Only matters when stop and target sit in the same bar.
            if si == ti and si < big:
                high_first = (hi[si] - op[si]) < (op[si] - lo[si])
                stop_wins = (not high_first) if side > 0 else high_first      # long: stop is below, short: stop is above
            else:
                stop_wins = si < ti
        else:
            stop_wins = (si <= ti) if intrabar == "stop_first" else (si < ti)
        if si < big and stop_wins:
            k = j + si
            px = min(stop, op[si]) if side > 0 else max(stop, op[si])
            reason = "stop"
        elif ti < big:
            k = j + ti
            px = max(tgt, op[ti]) if side > 0 else min(tgt, op[ti])
            reason = "target"
        else:
            k = end
            px = c[end]
            reason = "time"
        gross_r = side * (px - entry) / risk
        cost_r = 2 * cost_side * entry / risk
        rows.append(dict(
            entry_time=idx[j], exit_time=idx[k], side=side, entry=entry, exit=px, stop=stop, target=tgt,
            risk_pct=risk / entry, rr_plan=abs(tgt - entry) / risk, reason=reason, bars=k - j + 1,
            gross_r=gross_r, cost_r=cost_r, net_r=gross_r - cost_r,
            pct=side * (px - entry) / entry - 2 * cost_side, tag=it.tag))
        next_free = k + 1
    return pd.DataFrame(rows)


# ----------------------------------------------------------------------------- metrics
def _boot_ci(r: np.ndarray, reps: int = 2000, seed: int = 0) -> tuple[float, float]:
    rng = np.random.default_rng(seed)
    n = len(r)
    means = []
    chunk = max(1, int(2_000_000 // max(n, 1)))
    done = 0
    while done < reps:
        m = min(chunk, reps - done)
        means.append(rng.choice(r, size=(m, n)).mean(axis=1))
        done += m
    means = np.concatenate(means)
    return float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5))


def metrics(tr: pd.DataFrame, cut: pd.Timestamp | None = None) -> dict:
    if tr is None or len(tr) == 0:
        return dict(n=0)
    r = tr.net_r.to_numpy()
    n = len(r)
    wins, losses = r[r > 0], r[r <= 0]
    eq = np.cumsum(r)
    dd = float((np.maximum.accumulate(np.concatenate([[0], eq])) - np.concatenate([[0], eq])).max())
    streak = best = 0
    for x in r:
        streak = streak + 1 if x <= 0 else 0
        best = max(best, streak)
    sd = r.std(ddof=1) if n > 2 else np.nan
    out = dict(
        n=n,
        win_rate=float((r > 0).mean()),
        avg_win_R=float(wins.mean()) if len(wins) else 0.0,
        avg_loss_R=float(losses.mean()) if len(losses) else 0.0,
        payoff=float(wins.mean() / abs(losses.mean())) if len(wins) and len(losses) and losses.mean() != 0 else np.nan,
        exp_R=float(r.mean()),
        exp_R_gross=float(tr.gross_r.mean()),
        pf=float(wins.sum() / abs(losses.sum())) if losses.sum() != 0 else np.inf,
        total_R=float(r.sum()),
        maxdd_R=dd,
        max_lose_streak=int(best),
        t_stat=float(r.mean() / (sd / np.sqrt(n))) if n > 2 and sd > 0 else np.nan,
        avg_cost_R=float(tr.cost_r.mean()),
        avg_bars=float(tr.bars.mean()),
        avg_risk_pct=float(tr.risk_pct.mean() * 100),
        # cost per side (basis points) at which the mean net R would be exactly 0; negative = no edge even at zero cost
        be_cost_bp=float(1e4 * tr.gross_r.mean() / (2.0 / tr.risk_pct).mean()),
    )
    lo, hi = _boot_ci(r) if n >= 5 else (np.nan, np.nan)
    out["ci_lo"], out["ci_hi"] = lo, hi
    if cut is not None:
        a = tr[tr.entry_time < cut].net_r
        b = tr[tr.entry_time >= cut].net_r
        out["n_is"], out["exp_is"] = int(len(a)), float(a.mean()) if len(a) else np.nan
        out["n_oos"], out["exp_oos"] = int(len(b)), float(b.mean()) if len(b) else np.nan
    return out


# ----------------------------------------------------------------------------- baselines
def random_entry_pvalue(df, trades, cost_side=0.0, day_flat=False, max_hold=None, K=300, seed=1):
    """Same number of trades, same stop distance (in %) and planned RR, same long/short mix, but random bars."""
    if trades is None or len(trades) < 5:
        return np.nan, np.nan
    rng = np.random.default_rng(seed)
    n = len(trades)
    o = df.Open.to_numpy()
    valid = np.arange(30, len(df) - 2)
    risk_pct = trades.risk_pct.to_numpy()
    rr = trades.rr_plan.to_numpy()
    side = trades.side.to_numpy()
    means = []
    for _ in range(K):
        pick = rng.choice(valid, n, replace=False if n < len(valid) else True)
        g = rng.integers(0, n, n)
        intents = []
        for m in range(n):
            p = o[pick[m] + 1]
            s, rp, r_ = side[g[m]], risk_pct[g[m]], rr[g[m]]
            intents.append(Intent(i=int(pick[m]), side=int(s), stop=p * (1 - s * rp), target=p * (1 + s * rp * r_), max_hold=max_hold))
        t = simulate(df, intents, cost_side, day_flat)
        if len(t):
            means.append(t.net_r.mean())
    means = np.array(means)
    actual = trades.net_r.mean()
    return float((np.sum(means >= actual) + 1) / (len(means) + 1)), float(np.mean(means))


def bar_bootstrap(df: pd.DataFrame, rng: np.random.Generator, demean: bool = True) -> pd.DataFrame:
    """Structure-free null: resample whole bars (gap, o->h, o->l, o->c) with replacement, rebuild a price path.

    demean=True removes the sample drift, so the null is a (near) martingale: any strategy that uses only
    information available at the signal bar must earn ~0 gross R on it. A clearly positive result means look-ahead.
    """
    o, h, l, c = (df[x].to_numpy() for x in ("Open", "High", "Low", "Close"))
    n = len(df)
    gap = o[1:] / c[:-1] - 1
    hr, lr, cr = h[1:] / o[1:], l[1:] / o[1:], c[1:] / o[1:]
    m = rng.integers(0, n - 1, n)
    g, hh, ll, cc = gap[m], hr[m], lr[m], cr[m]
    if demean:
        mu = np.mean(np.log((1 + g) * cc))
        f = np.exp(-mu)
        hh, ll, cc = hh * f, ll * f, cc * f
    close = c[0] * np.cumprod((1 + g) * cc)
    prev = np.concatenate([[c[0]], close[:-1]])
    op = prev * (1 + g)
    out = pd.DataFrame({"Open": op, "High": op * hh, "Low": op * ll, "Close": close, "Volume": 0.0}, index=df.index)
    out["High"] = out[["High", "Open", "Close"]].max(axis=1)
    out["Low"] = out[["Low", "Open", "Close"]].min(axis=1)
    return out


def fmt(m: dict) -> str:
    if not m or m.get("n", 0) == 0:
        return "n=0"
    return (f"n={m['n']:>4} win={m['win_rate']*100:5.1f}% payoff={m['payoff']:.2f} expR={m['exp_R']:+.3f} "
            f"(gross {m['exp_R_gross']:+.3f}) PF={m['pf']:.2f} totR={m['total_R']:+.1f} DD={m['maxdd_R']:.1f}R "
            f"CI[{m['ci_lo']:+.2f},{m['ci_hi']:+.2f}]")
