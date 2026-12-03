"""Python reference numbers to compare with the two Pine scripts on TradingView.

Runs the SAME rules as the Pine scripts on the saved data (2024-12-02 to 2026-12-02) under two fill conventions:
  stop_first : the convention used in the main report (if stop and target are inside one bar, the stop is assumed first)
  tv_path    : what TradingView's Strategy Tester assumes (open->high->low->close if the open is closer to the high,
               otherwise open->low->high->close)
usage: python3 ref_tv_path.py                                  (default window: 2024-12-02 <= entry < 2026-12-02, UTC)
       python3 ref_tv_path.py --start 2025-06-01 --end 2026-12-02    (match a shorter TradingView chart: use the same dates in the
                                                                      "Start date" and "End date" inputs of the Pine scripts)
writes python_reference_for_tradingview.csv and python_first_trades_tv_path.csv (into --out, default: this folder) and prints the table.
Entries are only allowed inside [start, end). A trade that is open at the end date is followed to its exit with the later bars,
like TradingView does.
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "src"))

import argparse

import numpy as np
import pandas as pd

import run_skill3 as r3
from common import DATA, START
from engine import atr, load_csv, simulate
from levels import sr_retest

SYMS = {
    "BTC_1h":       dict(file="btcusdt_1h.csv",   tv="BINANCE:BTCUSDT 1h", low=0.0005, ret=0.0012),
    "ETH_1h":       dict(file="ethusdt_1h.csv",   tv="BINANCE:ETHUSDT 1h", low=0.0005, ret=0.0012),
    "NIFTY_1h":     dict(file="nifty_1h.csv",     tv="NSE:NIFTY 1h",       low=0.0002, ret=0.0003),
    "BANKNIFTY_1h": dict(file="banknifty_1h.csv", tv="NSE:BANKNIFTY 1h",   low=0.0002, ret=0.0003),
}


def summarize(tr, low, ret):
    if tr is None or len(tr) == 0:
        return dict(n=0)
    g = tr.gross_r.to_numpy()
    k = (2.0 / tr.risk_pct).mean()                                  # cost in R per 1.00 of cost-per-side
    out = dict(n=len(tr), win_gross=float((g > 0).mean()), avg_R_gross=float(g.mean()),
               avg_R_low=float((g - 2 * low / tr.risk_pct).mean()), avg_R_retail=float((g - 2 * ret / tr.risk_pct).mean()),
               be_cost_bp=float(1e4 * g.mean() / k))
    net = g - 2 * ret / tr.risk_pct
    eq = np.concatenate([[0], np.cumsum(net)])
    out["maxdd_R_retail"] = float((np.maximum.accumulate(eq) - eq).max())
    w, l = net[net > 0].sum(), -net[net <= 0].sum()
    out["pf_retail"] = float(w / l) if l > 0 else np.nan
    return out


def golden(df, intrabar):
    ints = r3.cross_intents(df, 10, 30, 1.5, 2.0)
    tr = simulate(df, ints, 0.0, day_flat=True, intrabar=intrabar)
    return r3.cap_cycles(tr, 6)


def sr(df, intrabar, variant):
    kw = dict(k=4.0)
    if variant == "SR_next_zone":
        pass
    elif variant == "SR_fixed2R":
        kw["fixed_rr"] = 2.0
    elif variant == "SR_chase":
        kw.update(chase=True, fixed_rr=2.0)
    ints = sr_retest(df, **kw)
    return simulate(df, ints, 0.0, intrabar=intrabar) if len(ints) else pd.DataFrame()


def in_window(tr, end_ts, last_bar):
    """keep trades that ENTER before end_ts. A trade that is still open when the saved data ends is dropped (TradingView has
    later bars and would follow it to its real exit); the printed note tells you if that happened."""
    if tr is None or len(tr) == 0:
        return tr
    ent = pd.to_datetime(tr.entry_time, utc=True)
    tr = tr[ent < end_ts]
    forced = (tr.reason == "time") & (pd.to_datetime(tr.exit_time, utc=True) == last_bar) & (tr.bars < 48)
    if forced.any():
        print(f"   note: {int(forced.sum())} trade(s) still open when the saved data ends were dropped", flush=True)
    return tr[~forced].reset_index(drop=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--start", default=START)
    ap.add_argument("--end", default="2026-12-02")
    ap.add_argument("--out", default=HERE, help="folder for the two csv files")
    args = ap.parse_args()
    end_ts = pd.Timestamp(args.end, tz="UTC")
    rows, firsts = [], []
    for name, cfg in SYMS.items():
        df = load_csv(f"{DATA}/{cfg['file']}", start=args.start)
        last_bar = df.index[-1]
        for conv in ("stop_first", "tv_path"):
            jobs = {"GoldenCross": lambda d, c: golden(d, c)}
            for v in ("SR_next_zone", "SR_fixed2R", "SR_chase"):
                jobs[v] = (lambda vv: (lambda d, c: sr(d, c, vv)))(v)
            for rule, fn in jobs.items():
                tr = in_window(fn(df, conv), end_ts, last_bar)
                m = summarize(tr, cfg["low"], cfg["ret"])
                m.update(dataset=name, tradingview=cfg["tv"], rule=rule, convention=conv)
                rows.append(m)
                if conv == "tv_path" and rule in ("GoldenCross", "SR_next_zone") and len(tr):
                    t = tr.head(12).copy()
                    t.insert(0, "dataset", name); t.insert(1, "rule", rule)
                    firsts.append(t[["dataset", "rule", "entry_time", "side", "entry", "exit", "stop", "target", "reason", "gross_r"]])
        print(name, "done", flush=True)
    res = pd.DataFrame(rows)
    cols = ["dataset", "tradingview", "rule", "convention", "n", "win_gross", "avg_R_gross", "avg_R_low", "avg_R_retail",
            "pf_retail", "maxdd_R_retail", "be_cost_bp"]
    res = res[cols]
    res.to_csv(os.path.join(args.out, "python_reference_for_tradingview.csv"), index=False)
    pd.concat(firsts).to_csv(os.path.join(args.out, "python_first_trades_tv_path.csv"), index=False)
    pd.set_option("display.width", 250)
    pd.set_option("display.max_columns", 30)
    print(res.round(3).to_string(index=False))


if __name__ == "__main__":
    main()
