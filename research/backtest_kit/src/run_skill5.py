"""skill5 (regime filter: ATM straddle vs VWAP, change in OI) - what CAN be tested with open data.

NOT testable here: straddle premium vs its VWAP, CE/PE legs, change in OI, PCR  -> need intraday option-chain history (price, volume, OI).
Tested instead (spot-only, causal) proxies of the same idea, exactly the way skill5 section 4 asks to validate a filter:
  P_vwap : price on the right side of the day's VWAP (true VWAP for BTC/ETH; equal-weight TWAP for Nifty/BankNifty, whose index volume is 0)
  P_exp  : intraday range so far / average range so far at the SAME bar of the day over the previous 20 days  (>=1.0 expanding, <0.7 compressed)
  TREND  = P_vwap agrees with the trade side AND P_exp >= 1.0 ;  SIDEWAYS = P_exp < 0.7
  P_vix  : percentile of the previous close of India VIX within its trailing 250 days (Nifty / BankNifty only)
T5-0  forward test of the call: after a SIDEWAYS / TREND call, what does the next hour do (precision vs base rate)?
T5-1  gating: golden cross, chart patterns, ORB with and without the filter, kept vs removed trades, IS / OOS.
usage: python3 run_skill5.py   (after run_skill1, run_skill2c, run_skill3)
"""
import numpy as np
import pandas as pd

from common import CUT, DATA, OUT, SETS, START, LONG
from engine import atr, load_csv

LOWCOST = {"NIFTY": 0.0002, "BANKNIFTY": 0.0002, "BTC": 0.0005, "ETH": 0.0005}
pd.set_option("display.width", 250); pd.set_option("display.max_columns", 40); pd.set_option("display.max_rows", 300)


def regime_arrays(df: pd.DataFrame, use_volume: bool):
    codes, _ = pd.factorize(df.index.normalize())
    kpos = pd.Series(codes).groupby(codes).cumcount().to_numpy()
    nd, K = codes.max() + 1, kpos.max() + 1
    h, l, c = df.High.to_numpy(), df.Low.to_numpy(), df.Close.to_numpy()
    Hm = np.full((nd, K), np.nan)
    Lm = np.full((nd, K), np.nan)
    Hm[codes, kpos], Lm[codes, kpos] = h, l
    rng = np.fmax.accumulate(Hm, axis=1) - np.fmin.accumulate(Lm, axis=1)           # range so far, per (day, bar-of-day)
    exp_ = pd.DataFrame(rng).shift(1).rolling(20, min_periods=10).mean().to_numpy()   # previous 20 days only
    exp_ratio = (rng / exp_)[codes, kpos]
    tp = (df.High + df.Low + df.Close) / 3
    w = df.Volume.where(df.Volume > 0, np.nan) if use_volume else pd.Series(1.0, index=df.index)
    w = w.fillna(1.0)
    key = pd.Series(codes, index=df.index)
    vwap = (tp * w).groupby(key).cumsum() / w.groupby(key).cumsum()
    return exp_ratio, vwap.to_numpy(), kpos


def welch(a, b):
    a, b = np.asarray(a, float), np.asarray(b, float)
    if len(a) < 5 or len(b) < 5:
        return np.nan
    se = np.sqrt(a.var(ddof=1) / len(a) + b.var(ddof=1) / len(b))
    return float((a.mean() - b.mean()) / se) if se > 0 else np.nan


def main():
    # ------------------------------------------------------------------ per-dataset regime arrays
    data, reg = {}, {}
    files = {"NIFTY_1h": "nifty_1h.csv", "BANKNIFTY_1h": "banknifty_1h.csv", "BTC_1h": "btcusdt_1h.csv", "ETH_1h": "ethusdt_1h.csv",
             "BTC_3m": "btcusdt_3m.csv"}
    for ds, f in files.items():
        df = load_csv(f"{DATA}/{f}", start=START)
        use_vol = ds.startswith(("BTC", "ETH"))
        er, vw, kp = regime_arrays(df, use_vol)
        data[ds] = df
        idx_utc = df.index.tz_convert("UTC") if df.index.tz is not None else df.index.tz_localize("UTC")
        reg[ds] = dict(exp=er, vwap=vw, k=kp, idx=idx_utc, close=df.Close.to_numpy())

    # ------------------------------------------------------------------ T5-0 forward behaviour of the call (hourly sets)
    frows = []
    for ds in ("NIFTY_1h", "BANKNIFTY_1h", "BTC_1h", "ETH_1h"):
        df, r = data[ds], reg[ds]
        a = atr(df).to_numpy()
        o, h, l, c = (df[x].to_numpy() for x in ("Open", "High", "Low", "Close"))
        n = len(df)
        t = np.arange(2, n - 1)
        same_day = (r["k"][t + 1] == r["k"][t] + 1)                       # next bar belongs to the same day
        t = t[same_day & ~np.isnan(r["exp"][t]) & ~np.isnan(a[t])]
        nxt_rng = (h[t + 1] - l[t + 1]) / a[t]
        nxt_move = np.abs(c[t + 1] - o[t + 1]) / a[t]
        trend = (r["exp"][t] >= 1.0)
        side_vwap = np.sign(c[t] - r["vwap"][t])
        side_move = np.sign(c[t + 1] - o[t + 1])
        side_prev = np.sign(c[t] - o[t])
        sideways = r["exp"][t] < 0.7
        quiet = nxt_rng <= 0.8
        for lab, m, outcome, outlab in (("SIDEWAYS call (exp<0.7)", sideways, quiet, "next-hour range <= 0.8 ATR"),
                                        ("TREND call (exp>=1.0)", trend, nxt_move >= 0.8, "next-hour body >= 0.8 ATR")):
            base = outcome.mean()
            prec = outcome[m].mean()
            rec = (m & outcome).sum() / max(outcome.sum(), 1)
            frows.append(dict(dataset=ds, call=lab, outcome=outlab, calls=int(m.sum()), base_rate=float(base), precision=float(prec),
                              lift=float(prec - base), recall=float(rec)))
        # direction: after a TREND call, does the next hour continue in the direction of price vs VWAP?
        m = trend & (side_vwap != 0)
        cont = (side_move[m] == side_vwap[m])
        frows.append(dict(dataset=ds, call="TREND call: next-hour direction = side of VWAP", outcome="direction continues", calls=int(m.sum()),
                          base_rate=float((side_move == side_vwap)[side_vwap != 0].mean()), precision=float(cont.mean()),
                          lift=float(cont.mean() - (side_move == side_vwap)[side_vwap != 0].mean()), recall=np.nan))
    F = pd.DataFrame(frows)
    F.to_csv(f"{OUT}/skill5_forward_test.csv", index=False)
    print("=== T5-0 forward behaviour of the proxy regime call")
    print(F.round(3).to_string(index=False))

    # ------------------------------------------------------------------ T5-1 gating of existing trade logs
    vix = load_csv(f"{LONG}/indiavix_1d_long.csv").Close
    vix.index = pd.to_datetime(vix.index).tz_localize(None).normalize()
    vp = vix.rolling(250, min_periods=120).apply(lambda x: (x[-1] >= x).mean(), raw=True).shift(1)    # percentile of PREVIOUS close, causal

    logs = {}
    t1 = pd.read_csv(f"{OUT}/skill1_trades_V0_all_patterns.csv")
    for ds, g in t1.groupby("dataset"):
        if ds in files:
            logs[("patterns V0", ds)] = g
    t3 = pd.read_csv(f"{OUT}/skill3_trades_baseline_lowcost.csv")
    for ds, g in t3.groupby("dataset"):
        if ds in files:
            logs[("golden cross", ds)] = g
    to = pd.read_csv(f"{OUT}/skill2c_orb_trades.csv")
    for (ds, mode, ex), g in to.groupby(["dataset", "mode", "exit"]):
        if mode == "all" and ex == "2R":
            logs[("ORB60 2R", ds)] = g

    recs = []
    for (strat, ds), g in logs.items():
        r = reg[ds]
        g = g.copy()
        et = pd.to_datetime(g.entry_time, utc=True)
        pos = r["idx"].get_indexer(et) - 1                       # signal bar = bar before the entry bar
        ok = pos >= 0
        g = g[ok].copy()
        pos = pos[ok]
        g["exp"] = r["exp"][pos]
        side_vwap = np.sign(r["close"][pos] - r["vwap"][pos])
        g["vwap_ok"] = (side_vwap == g.side.to_numpy())
        if ds in ("NIFTY_1h", "BANKNIFTY_1h"):
            day = et[ok].dt.tz_convert("Asia/Kolkata").dt.tz_localize(None).dt.normalize()
            g["vix_pct"] = vp.reindex(day).to_numpy()
        else:
            g["vix_pct"] = np.nan
        base = ds.split("_")[0]
        g["net_low"] = g.gross_r - 2 * LOWCOST[base] / g.risk_pct
        g["strategy"], g["dataset"] = strat, ds
        g["family"] = "INDIA" if base in ("NIFTY", "BANKNIFTY") else "CRYPTO"
        recs.append(g[["strategy", "dataset", "family", "entry_time", "side", "gross_r", "net_low", "risk_pct", "exp", "vwap_ok", "vix_pct"]])
    T = pd.concat(recs, ignore_index=True)
    T["entry_time"] = pd.to_datetime(T.entry_time, utc=True)
    T = T[~T.exp.isna()]
    T.to_csv(f"{OUT}/skill5_trades_with_regime.csv", index=False)

    gates = {
        "G0 none": lambda d: np.ones(len(d), bool),
        "G1 price on trade side of VWAP": lambda d: d.vwap_ok.to_numpy(),
        "G2 range expanding (exp>=1.0)": lambda d: (d.exp >= 1.0).to_numpy(),
        "G3 TREND = G1 and G2": lambda d: (d.vwap_ok & (d.exp >= 1.0)).to_numpy(),
        "G4 SIDEWAYS (exp<0.7)": lambda d: (d.exp < 0.7).to_numpy(),
        "G5 VIX pct >= 0.67": lambda d: (d.vix_pct >= 0.67).to_numpy(),
        "G6 VIX pct <= 0.33": lambda d: (d.vix_pct <= 0.33).to_numpy(),
    }
    grows = []
    groups = [(s, f) for s in ("golden cross", "patterns V0", "ORB60 2R") for f in ("CRYPTO", "INDIA")]
    for strat, fam in groups:
        d = T[(T.strategy == strat) & (T.family == fam)]
        if strat == "ORB60 2R" and fam == "CRYPTO":
            continue
        for gname, fn in gates.items():
            if gname.startswith(("G5", "G6")) and fam == "CRYPTO":
                continue
            m = fn(d)
            kept, rem = d[m], d[~m]
            if len(kept) < 5:
                continue
            is_ = kept[kept.entry_time < CUT]
            os_ = kept[kept.entry_time >= CUT]
            grows.append(dict(strategy=strat, family=fam, gate=gname, n_all=len(d), n_kept=len(kept), share_kept=len(kept) / len(d),
                              gross_kept=float(kept.gross_r.mean()), gross_removed=float(rem.gross_r.mean()) if len(rem) else np.nan,
                              net_low_kept=float(kept.net_low.mean()), net_low_all=float(d.net_low.mean()),
                              t_kept_vs_removed=welch(kept.gross_r, rem.gross_r) if len(rem) else np.nan,
                              gross_is=float(is_.gross_r.mean()) if len(is_) else np.nan, n_is=len(is_),
                              gross_oos=float(os_.gross_r.mean()) if len(os_) else np.nan, n_oos=len(os_)))
    G = pd.DataFrame(grows)
    G.to_csv(f"{OUT}/skill5_gating.csv", index=False)
    print("\n=== T5-1 gating (gross expectancy R of KEPT trades; t = kept vs removed; net_low = after 2bp index / 5bp crypto per side)")
    print(G.round(3).to_string(index=False))
    sig = G[(G.gate != "G0 none") & (G.t_kept_vs_removed.abs() > 1.96)]
    print(f"\ncells tested (excluding G0): {int((G.gate != 'G0 none').sum())}; |t|>1.96: {len(sig)}; expected by chance ~{0.05*int((G.gate != 'G0 none').sum()):.1f}")
    print(sig[["strategy", "family", "gate", "n_kept", "gross_kept", "gross_removed", "t_kept_vs_removed", "gross_is", "gross_oos"]].round(3).to_string(index=False))


if __name__ == "__main__":
    main()
