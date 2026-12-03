"""skill2 / part C: gaps, opening-range break, VIX vs realised moves (options-layer proxy), scalping cost rule.

C1 gaps       : gap measured in daily-ATR multiples; same-day fill rate and 'gap-and-go vs fade' (close vs open in gap direction)
C2 ORB        : first hourly bar = opening range (09:15-10:15 IST); first close beyond it later the same day -> next-open entry,
                stop at the opposite side of the range, exits 1R / 2R / hold to the day's last bar; filters: gap aligned / gap fade / HT agree
C3 VIX proxy  : 1-day ATM straddle bought at the previous close, priced from India VIX (0.798 x sigma x sqrt(1/252)), pays |close-to-close move|
                (no option data exists in the open sources, so this tests the 'big move helps buyers' logic, not any specific option rule)
C4 cost rule  : 'average win >= 3-5 x round-trip cost': net expectancy bucketed by planned target / round-trip cost
usage: python3 run_skill2c_gaps_orb_vix.py
"""
import numpy as np
import pandas as pd

from common import DATA, OUT, SETS, load, p_one_sided, row_from, to_utc, LONG
from engine import Intent, atr, load_csv, simulate
from patterns import ht_bias



def tstat(x):
    x = np.asarray(x, float)
    x = x[~np.isnan(x)]
    if len(x) < 5 or x.std(ddof=1) == 0:
        return np.nan
    return float(x.mean() / (x.std(ddof=1) / np.sqrt(len(x))))


# --------------------------------------------------------------------------- C1
def gap_study(df: pd.DataFrame, label: str):
    o, h, l, c = (df[x].to_numpy() for x in ("Open", "High", "Low", "Close"))
    a = atr(df).to_numpy()
    pc, pa = np.roll(c, 1), np.roll(a, 1)
    ok = np.arange(len(df)) > 20
    g = (o - pc) / pa
    sgn = np.sign(g)
    rows = []
    for side in (1, -1):
        base = np.nanmean((side * (c - o) / pa)[ok])          # unconditional same-day drift in this direction
        for lo, hi in ((0.0, 0.25), (0.25, 0.5), (0.5, 1.0), (1.0, 99)):
            m = ok & (sgn == side) & (np.abs(g) >= lo) & (np.abs(g) < hi)
            n = int(m.sum())
            if n == 0:
                continue
            fill = (l[m] <= pc[m]) if side > 0 else (h[m] >= pc[m])
            go = side * (c[m] - o[m]) / pa[m]
            rows.append(dict(sample=label, gap_dir="up" if side > 0 else "down", gap_atr=f"{lo:g}-{hi:g}" if hi < 99 else f">={lo:g}", n=n,
                             fill_rate=float(fill.mean()), go_mean_atr=float(go.mean()), base_atr=float(base),
                             excess_atr=float(go.mean() - base), t=tstat(go - base), go_share=float((go > 0).mean())))
    return rows


# --------------------------------------------------------------------------- C2
def orb_intents(df, mode, rr, htb, dgap):
    """one trade per day at most.  rr=None -> hold to the last bar of the day (target placed 10R away, day_flat exits it)."""
    o, h, l, c = (df[x].to_numpy() for x in ("Open", "High", "Low", "Close"))
    day = df.index.normalize()
    codes, uniq = pd.factorize(day)
    out = []
    for d in range(len(uniq)):
        ix = np.nonzero(codes == d)[0]
        if len(ix) < 4:
            continue
        f, last = ix[0], ix[-1]
        or_hi, or_lo = h[f], l[f]
        g = dgap[f]                     # today's open vs yesterday's close, in daily ATR (known at the open)
        for b in range(f + 1, last):    # signal bar must leave a next bar inside the same day
            side = 1 if c[b] > or_hi else (-1 if c[b] < or_lo else 0)
            if side == 0:
                continue
            ok = True
            if mode == "gap_aligned":
                ok = abs(g) >= 0.25 and np.sign(g) == side
            elif mode == "gap_fade":
                ok = abs(g) >= 0.25 and np.sign(g) == -side
            elif mode == "ht":
                ok = htb[b] == side
            if ok:
                stop = or_lo if side > 0 else or_hi
                risk = abs(c[b] - stop)
                if risk > 0:
                    k = rr if rr else 10.0
                    out.append(Intent(i=int(b), side=side, stop=float(stop), target=float(c[b] + side * k * risk), tag=f"{mode}|{rr or 'close'}"))
            break                       # first break only, taken or not
    return out


def daily_gap_series(df):
    d = df.resample("1D").agg({"Open": "first", "High": "max", "Low": "min", "Close": "last"}).dropna()
    a = atr(d).shift(1)
    g = (d.Open - d.Close.shift(1)) / a
    return g.reindex(df.index.normalize()).to_numpy()


# --------------------------------------------------------------------------- C3
def vix_proxy(nifty: pd.DataFrame, vix: pd.DataFrame, label: str):
    n = nifty.copy()
    n.index = pd.to_datetime(n.index).tz_localize(None).normalize() if n.index.tz is not None else pd.to_datetime(n.index).normalize()
    v = vix.copy()
    v.index = pd.to_datetime(v.index).tz_localize(None).normalize() if v.index.tz is not None else pd.to_datetime(v.index).normalize()
    d = pd.DataFrame({"c": n.Close, "o": n.Open, "h": n.High, "l": n.Low}).join(v.Close.rename("vix"), how="inner").dropna()
    d["ret"] = d.c / d.c.shift(1) - 1
    d["absret"] = d.ret.abs()
    d["sig_imp"] = d.vix.shift(1) / 100 / np.sqrt(252)            # implied 1-day sigma from the PREVIOUS close
    d["prem"] = 0.798 * d.sig_imp                                   # ATM straddle ~ 0.798 sigma sqrt(T)
    d["straddle_pnl"] = d.absret - d.prem                           # long straddle P&L as a fraction of spot (no theta path / IV change)
    d["atrp"] = (atr(nifty.assign(Close=nifty.Close)).reindex(nifty.index)).values if False else np.nan
    d = d.dropna(subset=["ret", "sig_imp"])
    rows = []
    d["tercile"] = pd.qcut(d.vix.shift(1), 3, labels=["low VIX", "mid VIX", "high VIX"])
    for name, g in [("all days", d)] + [(str(k), v_) for k, v_ in d.groupby("tercile", observed=True)]:
        z = g.straddle_pnl.to_numpy()
        rows.append(dict(sample=label, bucket=name, n=len(g), mean_vix=float(g.vix.shift(1).mean()), mean_abs_ret_pct=float(g.absret.mean() * 100),
                         mean_implied_abs_pct=float(g.prem.mean() * 100), realised_over_implied=float(g.absret.mean() / g.prem.mean()),
                         var_ratio=float((g.ret ** 2).mean() / (g.sig_imp ** 2).mean()), straddle_pnl_pct=float(g.straddle_pnl.mean() * 100),
                         t_straddle=tstat(z), share_buyer_wins=float((g.straddle_pnl > 0).mean())))
    # does VIX predict the size of the next move?
    x = d.sig_imp.to_numpy()
    y = d.absret.to_numpy()
    cc = np.corrcoef(x, y)[0, 1]
    slope = np.polyfit(x, y, 1)[0]
    rows.append(dict(sample=label, bucket="VIX->|move| corr / slope", n=len(d), mean_vix=np.nan, mean_abs_ret_pct=cc, mean_implied_abs_pct=slope))
    return rows


def main():
    # ---------- C1 gaps
    g_rows = []
    for nm, f in (("NIFTY", "nifty_1d_long.csv"), ("BANKNIFTY", "banknifty_1d_long.csv")):
        dfl = load_csv(f"{LONG}/{f}")
        dfl = dfl[(dfl.Open > 0) & (dfl.High >= dfl.Low)]
        g_rows += gap_study(dfl, f"{nm} 2007-2026 daily")
        g_rows += gap_study(load_csv(f"{LONG}/{f}", start="2024-12-02"), f"{nm} last 2y daily")
    gap = pd.DataFrame(g_rows)
    gap.to_csv(f"{OUT}/skill2c_gaps.csv", index=False)

    # ---------- C2 ORB on hourly index data
    o_rows, trades = [], []
    for ds in ("NIFTY_1h", "BANKNIFTY_1h"):
        cfg = SETS[ds]
        df = load(ds)
        htb = ht_bias(df, *cfg["ht"])
        dg = daily_gap_series(df)
        for mode in ("all", "gap_aligned", "gap_fade", "ht"):
            for rr in (1.0, 2.0, None):
                ints = orb_intents(df, mode, rr, htb, dg)
                tr = simulate(df, ints, cfg["cost"], day_flat=True, min_risk_atr=0.0)
                tr = to_utc(tr) if len(tr) else tr
                o_rows.append(row_from(tr, dataset=ds, mode=mode, exit=("close" if rr is None else f"{rr:g}R")))
                if len(tr):
                    trades.append(tr.assign(dataset=ds, mode=mode, exit=("close" if rr is None else f"{rr:g}R")))
    orb = pd.DataFrame(o_rows)
    orb.to_csv(f"{OUT}/skill2c_orb.csv", index=False)
    pd.concat(trades).to_csv(f"{OUT}/skill2c_orb_trades.csv", index=False)

    # ---------- C3 VIX proxy
    v_rows = []
    nl = load_csv(f"{LONG}/nifty_1d_long.csv")
    vl = load_csv(f"{LONG}/indiavix_1d_long.csv")
    v_rows += vix_proxy(nl, vl, "2008-2026")
    nl2 = load_csv(f"{LONG}/nifty_1d_long.csv", start="2024-12-02")
    v_rows += vix_proxy(nl2, load_csv(f"{LONG}/indiavix_1d_long.csv", start="2024-11-01"), "last 2y")
    vix = pd.DataFrame(v_rows)
    vix.to_csv(f"{OUT}/skill2c_vix_proxy.csv", index=False)

    # ---------- C4 cost rule: bucket trades by planned target / round-trip cost
    t = pd.read_csv(f"{OUT}/skill1_trades_V0_all_patterns.csv")
    t["cost_side"] = t.dataset.map({k: v["cost"] for k, v in SETS.items()})
    t["tgt_to_cost"] = (t.risk_pct * t.rr_plan) / (2 * t.cost_side)
    t["bucket"] = pd.cut(t.tgt_to_cost, [0, 3, 5, 8, 15, 1e9], labels=["<3x", "3-5x", "5-8x", "8-15x", ">15x"])
    cr = t.groupby("bucket", observed=True).agg(n=("net_r", "size"), gross_R=("gross_r", "mean"), cost_R=("cost_r", "mean"), net_R=("net_r", "mean"),
                                                 win=("net_r", lambda x: float((x > 0).mean()))).reset_index()
    cr.to_csv(f"{OUT}/skill2c_cost_rule.csv", index=False)

    pd.set_option("display.width", 250); pd.set_option("display.max_columns", 30); pd.set_option("display.max_rows", 200)
    print("=== C1 gaps (fill rate = same-day full fill; excess_atr = same-day move in gap direction minus unconditional)")
    print(gap.round(3).to_string(index=False))
    print("\n=== C2 ORB (net of 3 bp/side)")
    print(orb[["dataset", "mode", "exit", "n", "win_rate", "payoff", "exp_R_gross", "exp_R", "ci_lo", "ci_hi", "exp_is", "exp_oos", "be_cost_bp"]].round(3).to_string(index=False))
    print("\n=== C3 VIX proxy")
    print(vix.round(4).to_string(index=False))
    print("\n=== C4 target / round-trip-cost buckets (skill1 V0 trades, all datasets)")
    print(cr.round(3).to_string(index=False))


if __name__ == "__main__":
    main()
