"""Backtest of skill1 (chart-pattern rules) on the last two years of open data.

Variants (each tests one claim of the skill):
  V0  baseline spec: close beyond the line -> next open fill, stop/target from geometry, 72-bar time stop
  V1  + higher-timeframe agreement (daily EMA20 for hourly bars, weekly EMA10 for daily bars)
  V2  + minimum planned RR >= 2
  V3  V1 and V2 together
  V4  flag target = 0.8 x pole (video) instead of 1.0 x pole (PDF); compare on flags only
  V5  "trap" hypothesis: trade AGAINST a breakout that closes back inside within 6 bars (stop beyond the failed extreme, 2R target)
Also: per-pattern table, in-sample / out-of-sample, costs, bootstrap CI, random-entry test, +/-30% parameter sensitivity,
pattern counts on random (drift-free) data.
usage: python3 run_skill1.py
"""
import sys
import time

import numpy as np
import pandas as pd

from common import CUT, OUT, SETS, buy_hold, holm, load, row_from, to_utc
from engine import Intent, atr, bar_bootstrap, random_entry_pvalue, simulate
from patterns import DEFAULT, detect, ht_bias

TAGS = ["double_top", "double_bottom", "head_shoulders", "inv_head_shoulders", "asc_triangle", "desc_triangle",
        "sym_triangle", "rising_wedge", "falling_wedge", "bull_flag", "bear_flag"]


def filt(ints, ht=None, minrr=None):
    out = []
    for it in ints:
        if ht is not None and ht[it.i] != it.side:
            continue
        if minrr is not None and it.meta["rr"] < minrr:
            continue
        out.append(it)
    return out


def trap_intents(df, ints, N=6, rr=2.0, hold=24, pad=0.1):
    """Failed-breakout reversal. After a breakout signal at bar t, if within N bars a CLOSE is back beyond the trigger level
    (inside the pattern), enter against the breakout at the next open. Stop beyond the failed extreme, target rr x risk."""
    o, h, l, c = (df[x].to_numpy() for x in ("Open", "High", "Low", "Close"))
    a = atr(df).to_numpy()
    n = len(df)
    out = []
    for it in ints:
        t, s, lvl = it.i, it.side, it.meta.get("line")
        if lvl is None:
            continue
        for u in range(t + 1, min(t + N, n - 2) + 1):
            back = (c[u] < lvl) if s > 0 else (c[u] > lvl)
            if not back:
                continue
            if s > 0:
                stop = h[t:u + 1].max() + pad * a[u]
                risk = stop - c[u]
                tgt = c[u] - rr * risk
                ok = tgt < c[u] < stop
            else:
                stop = l[t:u + 1].min() - pad * a[u]
                risk = c[u] - stop
                tgt = c[u] + rr * risk
                ok = stop < c[u] < tgt
            if ok and risk > 0:
                out.append(Intent(i=u, side=-s, stop=float(stop), target=float(tgt), max_hold=hold,
                                  tag="trap_" + it.tag, meta=dict(rr=rr)))
            break
    return out


def run_variant(df, ints, cost, tags):
    """per-tag independent simulation + pooled one-position-at-a-time run ('ALL')."""
    res = {}
    for tg in tags:
        sub = [x for x in ints if x.tag == tg]
        tr = simulate(df, sub, cost)
        res[tg] = to_utc(tr) if len(tr) else tr
    allt = simulate(df, ints, cost)
    res["ALL"] = to_utc(allt) if len(allt) else allt
    return res


def main():
    t0 = time.time()
    rows, trades_v0 = [], []
    fam_trades = {}     # (family, variant, tag) -> list of trade frames
    cache = {}
    for name, cfg in SETS.items():
        df = load(name)
        cache[name] = df
        v0 = detect(df)
        v4 = detect(df, flag_ratio=0.8)
        htb = ht_bias(df, *cfg["ht"])
        variants = {
            "V0_base": (v0, TAGS),
            "V1_ht": (filt(v0, ht=htb), TAGS),
            "V2_rr2": (filt(v0, minrr=2.0), TAGS),
            "V3_ht_rr2": (filt(v0, ht=htb, minrr=2.0), TAGS),
            "V4_flag0.8": ([x for x in v4 if x.tag in ("bull_flag", "bear_flag")], ["bull_flag", "bear_flag"]),
            "V5_trap": (trap_intents(df, v0), ["trap_" + t for t in TAGS]),
        }
        print(f"{name}: bars={len(df)} intents V0={len(v0)}  ({time.time()-t0:.0f}s)", flush=True)
        for vn, (ints, tags) in variants.items():
            res = run_variant(df, ints, cfg["cost"], tags)
            for tg, tr in res.items():
                rows.append(row_from(tr, dataset=name, family=cfg["fam"], variant=vn, tag=tg, cost_side=cfg["cost"]))
                if len(tr):
                    fam_trades.setdefault((cfg["fam"], vn, tg), []).append(tr.assign(dataset=name))
                    if vn == "V0_base" and tg == "ALL":
                        trades_v0.append(tr.assign(dataset=name, variant=vn))
            # gross (zero-cost) pooled run, useful to see what the cost does
            g = simulate(df, ints, 0.0)
            if len(g):
                rows.append(row_from(to_utc(g), dataset=name, family=cfg["fam"], variant=vn + "_gross", tag="ALL", cost_side=0.0))
    per_ds = pd.DataFrame(rows)
    per_ds.to_csv(f"{OUT}/skill1_per_dataset.csv", index=False)

    # ---- pooled by family (R-multiples are comparable across instruments) with Holm-corrected p for V0
    prow = []
    for (fam, vn, tg), lst in fam_trades.items():
        tr = pd.concat(lst, ignore_index=True)
        prow.append(row_from(tr, family=fam, variant=vn, tag=tg))
    pooled = pd.DataFrame(prow)
    # pool all hourly datasets and all daily datasets too
    for tfk, fams in (("ALL_1h", ("INDIA_1h", "CRYPTO_1h")), ("ALL_1d", ("INDIA_1d", "CRYPTO_1d"))):
        for (fam, vn, tg), lst in list(fam_trades.items()):
            pass
        keys = {(vn, tg) for (fam, vn, tg) in fam_trades if fam in fams}
        for vn, tg in keys:
            lst = [x for (fam, v2, t2), l in fam_trades.items() if fam in fams and v2 == vn and t2 == tg for x in l]
            tr = pd.concat(lst, ignore_index=True)
            prow.append(row_from(tr, family=tfk, variant=vn, tag=tg))
    pooled = pd.DataFrame(prow)
    pooled.to_csv(f"{OUT}/skill1_pooled.csv", index=False)

    # multiple-testing view for the baseline: every (family, tag) cell with n >= 30
    v0 = pooled[(pooled.variant == "V0_base") & (pooled.tag != "ALL") & (pooled.n >= 30)].copy()
    v0["p_holm"] = holm(v0.p_pos.fillna(1.0).tolist())
    v0.to_csv(f"{OUT}/skill1_v0_multiple_testing.csv", index=False)
    print("\nV0 cells n>=30:", len(v0), " raw p<0.05 (positive net expectancy):", int((v0.p_pos < 0.05).sum()),
          " after Holm:", int((v0.p_holm < 0.05).sum()), " expected by chance at 5%:", round(0.05 * len(v0), 1))

    pd.concat(trades_v0, ignore_index=True).to_csv(f"{OUT}/skill1_trades_V0_all_patterns.csv", index=False)

    # ---- random-entry matched-geometry test for V0 pooled run on the hourly sets
    rp = []
    for name in ("BTC_1h", "ETH_1h", "NIFTY_1h", "BANKNIFTY_1h"):
        df, cfg = cache[name], SETS[name]
        ints = detect(df)
        tr = simulate(df, ints, cfg["cost"])
        p, mu = random_entry_pvalue(df, tr, cfg["cost"], max_hold=DEFAULT["hold"], K=300, seed=3)
        rp.append(dict(dataset=name, n=len(tr), actual_net_exp_R=tr.net_r.mean(), random_net_exp_R=mu, p_random_ge_actual=p,
                       buy_hold=buy_hold(df)))
        print(f"random-entry {name}: n={len(tr)} actual={tr.net_r.mean():+.3f}R random={mu:+.3f}R p={p:.3f}", flush=True)
    pd.DataFrame(rp).to_csv(f"{OUT}/skill1_random_entry.csv", index=False)

    # ---- sensitivity: +/-30% on k, buf, tol (V0, pooled ALL, per dataset)
    srows = []
    grid = [("base", {})] + [(f"k={DEFAULT['k']*m:.2f}", dict(k=DEFAULT["k"] * m)) for m in (0.7, 1.3)] \
        + [(f"buf={DEFAULT['buf']*m:.3f}", dict(buf=DEFAULT["buf"] * m)) for m in (0.7, 1.3)] \
        + [(f"tol={DEFAULT['tol']*m:.2f}", dict(tol=DEFAULT["tol"] * m)) for m in (0.7, 1.3)]
    for name in ("BTC_1h", "ETH_1h", "NIFTY_1h", "BANKNIFTY_1h"):
        df, cfg = cache[name], SETS[name]
        for lab, kw in grid:
            ints = detect(df, **kw)
            tr = simulate(df, ints, cfg["cost"])
            tg = simulate(df, ints, 0.0)
            srows.append(dict(dataset=name, setting=lab, signals=len(ints), trades=len(tr),
                              net_exp_R=tr.net_r.mean() if len(tr) else np.nan, gross_exp_R=tg.gross_r.mean() if len(tg) else np.nan,
                              win=float((tr.net_r > 0).mean()) if len(tr) else np.nan))
    pd.DataFrame(srows).to_csv(f"{OUT}/skill1_sensitivity.csv", index=False)

    # ---- pattern counts per 1000 bars: real vs drift-free random data
    crow = []
    rng = np.random.default_rng(5)
    for name in ("BTC_1h", "ETH_1h", "NIFTY_1h", "BANKNIFTY_1h"):
        df = cache[name]
        real = pd.Series([x.tag for x in detect(df)]).value_counts() / len(df) * 1000
        acc = []
        for _ in range(30):
            acc.append(pd.Series([x.tag for x in detect(bar_bootstrap(df, rng))]).value_counts() / len(df) * 1000)
        rnd = pd.concat(acc, axis=1).fillna(0).mean(axis=1)
        for tg in TAGS:
            crow.append(dict(dataset=name, tag=tg, real_per_1000=float(real.get(tg, 0)), random_per_1000=float(rnd.get(tg, 0))))
    pd.DataFrame(crow).to_csv(f"{OUT}/skill1_counts_real_vs_random.csv", index=False)
    print(f"done in {time.time()-t0:.0f}s")


if __name__ == "__main__":
    main()
