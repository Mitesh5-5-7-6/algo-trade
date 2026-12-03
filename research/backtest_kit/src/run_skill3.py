"""Backtest of skill3 (algo strategy spec + backtest protocol) using its own worked example: the EMA(10)/EMA(30) 'golden cross'.

Spec as written (translated to the data that exists):  signal on candle close, order at NEXT open, stop 1.5 ATR, target 2R
(nominal 2R like the video's 20-pt stop / 40-60-pt target), at most 6 cycles per day, flat at the last bar of the day,
one position at a time.  Options cannot be tested (no historical option prices in any open source) so the underlying is traded.

Protocol items from skill3 section 3 that are executed here:
  costs gross/net (two cost levels) | IS/OOS | +/-30% sensitivity | quarterly walk-forward | Monte-Carlo shuffle of trade order
  acceptance gates (net expectancy > 0 in most OOS windows, PF >= 1.3 after costs, max DD vs reserve)
Also: fill-convention check (signal-close fill, target-first), random-entry test, 'red flag' streak plausibility check.
usage: python3 run_skill3.py
"""
import time

import numpy as np
import pandas as pd

from common import CUT, DATA, OUT, SETS, START, holm, p_one_sided, to_utc
from engine import Intent, atr, ema, load_csv, metrics, random_entry_pvalue, simulate
from patterns import ht_bias

DS = {
    "BTC_3m":       dict(file="btcusdt_3m.csv",   low=0.0005, ret=0.0012, ht=("1D", 20)),
    "BTC_1h":       dict(file="btcusdt_1h.csv",   low=0.0005, ret=0.0012, ht=("1D", 20)),
    "ETH_1h":       dict(file="ethusdt_1h.csv",   low=0.0005, ret=0.0012, ht=("1D", 20)),
    "NIFTY_1h":     dict(file="nifty_1h.csv",     low=0.0002, ret=0.0003, ht=("1D", 20)),
    "BANKNIFTY_1h": dict(file="banknifty_1h.csv", low=0.0002, ret=0.0003, ht=("1D", 20)),
    "NIFTY_5m":     dict(file="nifty_5m.csv",     low=0.0002, ret=0.0003, ht=("1D", 20), short=True),
    "BANKNIFTY_5m": dict(file="banknifty_5m.csv", low=0.0002, ret=0.0003, ht=("1D", 20), short=True),
}
BASE = dict(fast=10, slow=30, stop_atr=1.5, rr=2.0)


def cross_intents(df, fast=10, slow=30, stop_atr=1.5, rr=2.0, htb=None, stop_pts=None, tgt_pts=None):
    c = df.Close.to_numpy()
    a = atr(df).to_numpy()
    d = (ema(df.Close, fast) - ema(df.Close, slow)).to_numpy()
    day = df.index.normalize().asi8
    up = np.nonzero((d[:-1] <= 0) & (d[1:] > 0))[0] + 1
    dn = np.nonzero((d[:-1] >= 0) & (d[1:] < 0))[0] + 1
    out = []
    for t, side in sorted([(t, 1) for t in up] + [(t, -1) for t in dn]):
        if t < max(slow, 14) + 50 or t + 1 >= len(df) or day[t + 1] != day[t]:      # no new trade on a day's last bar
            continue
        if htb is not None and htb[t] != side:
            continue
        if stop_pts is not None:
            risk = stop_pts
            tg = tgt_pts
        else:
            risk = stop_atr * a[t]
            tg = rr * risk
        out.append(Intent(i=int(t), side=side, stop=float(c[t] - side * risk), target=float(c[t] + side * tg), tag="gc"))
    return out


def cap_cycles(tr, per_day=6):
    if not len(tr):
        return tr
    d = pd.DatetimeIndex(tr.entry_time).normalize()
    return tr[tr.groupby(d).cumcount() < per_day].reset_index(drop=True)


def with_cost(tr, c):
    t = tr.copy()
    t["cost_r"] = 2 * c / t.risk_pct
    t["net_r"] = t.gross_r - t.cost_r
    return t


def run(df, htb=None, ht=False, cap=6, entry_mode="next_open", intrabar="stop_first", **p):
    q = {**BASE, **p}
    ints = cross_intents(df, q["fast"], q["slow"], q["stop_atr"], q["rr"], htb if ht else None,
                         q.get("stop_pts"), q.get("tgt_pts"))
    tr = simulate(df, ints, 0.0, day_flat=True, entry_mode=entry_mode, intrabar=intrabar)
    return to_utc(cap_cycles(tr, cap)) if len(tr) else tr


def mrow(tr, c, **ident):
    if not len(tr):
        return dict(n=0, **ident)
    m = metrics(with_cost(tr, c), CUT)
    m.update(ident)
    return m


def mc_dd(r, reps=3000, seed=0):
    rng = np.random.default_rng(seed)
    n = len(r)
    dds = []
    chunk = max(1, int(3_000_000 // max(n, 1)))
    done = 0
    while done < reps:
        m = min(chunk, reps - done)
        x = rng.permuted(np.tile(r, (m, 1)), axis=1).cumsum(axis=1)
        peak = np.maximum.accumulate(np.concatenate([np.zeros((m, 1)), x], axis=1), axis=1)
        dds.append((peak[:, 1:] - x).max(axis=1))
        done += m
    d = np.concatenate(dds)
    return float(np.percentile(d, 5)), float(np.percentile(d, 50)), float(np.percentile(d, 95))


def main():
    t0 = time.time()
    base_rows, sens_rows, var_rows, wf_rows, mc_rows, conv_rows, rnd_rows, trades_out = [], [], [], [], [], [], [], []
    data = {}
    for name, cfg in DS.items():
        df = load_csv(f"{DATA}/{cfg['file']}", start=START if not cfg.get("short") else None)
        data[name] = df
        htb = ht_bias(df, *cfg["ht"])
        tr = run(df)
        print(f"{name}: bars={len(df)} trades={len(tr)} ({time.time()-t0:.0f}s)", flush=True)
        for lab, c in (("gross", 0.0), ("low", cfg["low"]), ("retail", cfg["ret"])):
            base_rows.append(mrow(tr, c, dataset=name, cost=lab, cost_side=c))
        if len(tr):
            trades_out.append(with_cost(tr, cfg["low"]).assign(dataset=name))
            g = tr.gross_r
            wins, losses = g[g > 0], g[g <= 0]
            base_rows[-1]["realised_RR_gross"] = float(wins.mean() / abs(losses.mean())) if len(wins) and len(losses) else np.nan
        # ---- variants
        for vn, kw in (("rr3", dict(rr=3.0)), ("ht_filter", dict(ht=True)), ("stop2.5atr", dict(stop_atr=2.5)), ("no_cap", dict(cap=10 ** 6))):
            t2 = run(df, htb=htb, **kw)
            for lab, c in (("gross", 0.0), ("low", cfg["low"]), ("retail", cfg["ret"])):
                var_rows.append(mrow(t2, c, dataset=name, variant=vn, cost=lab))
        # ---- +/-30% sensitivity, one parameter at a time
        grid = [("base", {})] + [(f"fast={v}", dict(fast=v)) for v in (7, 13)] + [(f"slow={v}", dict(slow=v)) for v in (21, 39)] \
            + [(f"stop={v}", dict(stop_atr=v)) for v in (1.05, 1.95)] + [(f"rr={v}", dict(rr=v)) for v in (1.4, 2.6)]
        for lab_p, kw in grid:
            t2 = run(df, **kw)
            if len(t2):
                sens_rows.append(dict(dataset=name, setting=lab_p, n=len(t2), win=float((t2.gross_r > 0).mean()),
                                      gross=float(t2.gross_r.mean()), net_low=float(with_cost(t2, cfg["low"]).net_r.mean()),
                                      net_retail=float(with_cost(t2, cfg["ret"]).net_r.mean())))
        # ---- fill conventions: how much does a naive backtest flatter the result?
        for lab_c, kw in (("correct: next-open, stop-first", {}), ("LOOK-AHEAD: fill at signal-bar OPEN", dict(entry_mode="signal_open")),
                          ("naive: signal-close fill", dict(entry_mode="signal_close")),
                          ("naive: target-first", dict(intrabar="target_first")),
                          ("naive both", dict(entry_mode="signal_close", intrabar="target_first"))):
            t2 = run(df, **kw)
            if len(t2):
                conv_rows.append(dict(dataset=name, convention=lab_c, n=len(t2), gross=float(t2.gross_r.mean()),
                                      net_low=float(with_cost(t2, cfg["low"]).net_r.mean()), win=float((t2.gross_r > 0).mean())))
        if not len(tr):
            continue
        # ---- walk-forward: calendar quarters
        q = pd.PeriodIndex(tr.entry_time.dt.tz_localize(None), freq="Q")
        for lab, c in (("low", cfg["low"]), ("retail", cfg["ret"])):
            tt = with_cost(tr, c)
            for per, g in tt.groupby(q):
                wf_rows.append(dict(dataset=name, cost=lab, quarter=str(per), n=len(g), net_R=float(g.net_r.mean()), gross_R=float(g.gross_r.mean())))
        # ---- Monte-Carlo shuffle of trade order (net, low cost)
        r = with_cost(tr, cfg["low"]).net_r.to_numpy()
        lo, mid, hi = mc_dd(r)
        eq = np.cumsum(r)
        hist_dd = float((np.maximum.accumulate(np.concatenate([[0], eq])) - np.concatenate([[0], eq])).max())
        mc_rows.append(dict(dataset=name, n=len(r), total_R=float(r.sum()), hist_maxdd_R=hist_dd, mc_dd_p5=lo, mc_dd_p50=mid, mc_dd_p95=hi))
        # ---- random-entry matched-geometry test (net, low cost)
        if len(tr) >= 30:
            K = 40 if name == "BTC_3m" else 150
            p, mu = random_entry_pvalue(df, with_cost(tr, cfg["low"]).assign(entry_time=tr.entry_time), cfg["low"], day_flat=True, K=K, seed=5)
            rnd_rows.append(dict(dataset=name, n=len(tr), actual_net_low=float(with_cost(tr, cfg["low"]).net_r.mean()), random_net_low=mu, p_random_ge_actual=p, K=K))
    pd.DataFrame(base_rows).to_csv(f"{OUT}/skill3_baseline.csv", index=False)
    pd.DataFrame(var_rows).to_csv(f"{OUT}/skill3_variants.csv", index=False)
    pd.DataFrame(sens_rows).to_csv(f"{OUT}/skill3_sensitivity.csv", index=False)
    pd.DataFrame(wf_rows).to_csv(f"{OUT}/skill3_walkforward.csv", index=False)
    pd.DataFrame(mc_rows).to_csv(f"{OUT}/skill3_montecarlo.csv", index=False)
    pd.DataFrame(conv_rows).to_csv(f"{OUT}/skill3_conventions.csv", index=False)
    pd.DataFrame(rnd_rows).to_csv(f"{OUT}/skill3_random_entry.csv", index=False)
    pd.concat(trades_out).to_csv(f"{OUT}/skill3_trades_baseline_lowcost.csv", index=False)

    # ---- Nifty 5m, spec in index points: option stop 20 / target 40-60 premium pts ~ underlying 27 / 53-80 pts at delta 0.75
    pts_rows = []
    for name in ("NIFTY_5m", "BANKNIFTY_5m"):
        df = data[name]
        scale = 1.0 if name == "NIFTY_5m" else 2.2            # BankNifty moves ~2.2x Nifty points
        for tgt in (53, 80):
            tr = run(df, stop_pts=27 * scale, tgt_pts=tgt * scale)
            for lab, c in (("gross", 0.0), ("retail", DS[name]["ret"])):
                m = mrow(tr, c, dataset=name, spec=f"stop {27*scale:.0f}pt / target {tgt*scale:.0f}pt", cost=lab)
                pts_rows.append(m)
    pd.DataFrame(pts_rows).to_csv(f"{OUT}/skill3_points_spec_5m.csv", index=False)

    def longest(x):
        best = cur = 0
        for v in x:
            cur = cur + 1 if v else 0
            best = max(best, cur)
        return best

    # ---- red-flag plausibility: longest winning-session streak on BTC 3m (low cost) vs permutation and vs the video's '26 sessions'
    tr = pd.read_csv(f"{OUT}/skill3_trades_baseline_lowcost.csv")
    flags = []
    for dsn in ("BTC_3m", "NIFTY_1h"):
      for basis in ("gross_r", "net_r"):
        t_ = tr[tr.dataset == dsn].copy()
        t_["day"] = pd.to_datetime(t_.entry_time, utc=True).dt.date
        win = (t_.groupby("day")[basis].sum() > 0).to_numpy()
        rng = np.random.default_rng(0)
        perm = [longest(rng.permutation(win)) for _ in range(2000)]
        p_win = float(win.mean())
        flags.append(dict(dataset=dsn, basis=basis, sessions=len(win), winning_session_share=p_win, longest_win_streak_observed=longest(win),
                          perm_streak_p95=float(np.percentile(perm, 95)), perm_streak_max=int(np.max(perm)),
                          prob_at_least_one_26_streak=float(min(1.0, len(win) * (1 - p_win) * p_win ** 26 + p_win ** 26))))
    pd.DataFrame(flags).to_csv(f"{OUT}/skill3_redflag_streak.csv", index=False)

    pd.set_option("display.width", 250); pd.set_option("display.max_columns", 40); pd.set_option("display.max_rows", 300)
    cols = ["n", "win_rate", "avg_win_R", "avg_loss_R", "payoff", "exp_R_gross", "exp_R", "pf", "maxdd_R", "max_lose_streak", "ci_lo", "ci_hi", "avg_cost_R", "avg_risk_pct", "be_cost_bp", "exp_is", "exp_oos"]
    b = pd.DataFrame(base_rows)
    print("\n=== BASELINE spec (EMA10/30, 1.5 ATR stop, 2R target, 6/day, day-flat)")
    print(b.set_index(["dataset", "cost"])[cols].round(3).to_string())
    print("\n=== realised RR before costs vs nominal 2.0")
    print(b[b.cost == "retail"][["dataset", "realised_RR_gross"]].round(3).to_string(index=False) if "realised_RR_gross" in b else "n/a")
    print(f"done in {time.time()-t0:.0f}s")


if __name__ == "__main__":
    main()
