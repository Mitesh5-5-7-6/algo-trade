"""Backtest / verification of skill4 (risk, expectancy, guardrails) on the trade logs produced by the other runners.

A  expectancy identity E = W*R-(1-W), break-even win rate 1/(1+R), worked example 0.47 / 1.5
B  compounding guard: 2%/day -> monthly, 1.4^14; what monthly return did any of our streams actually produce at 1% risk/trade;
   expectancy per trade that a 40%/month claim would require
C  position sizing: capital needed for one lot at 0.5-1% risk (stop distances taken from the tested strategies)
D  drawdown reserve rule (1.5-2 x worst backtested DD): how often does the next half of a stream stay inside that reserve?
E  hard limits (daily loss cap, pause after 3 losses, weekly cap) applied to intraday trade streams + serial-dependence check
F  buyer vs seller risk shape from the VIX-priced 1-day ATM straddle (win rate, tails, points per day)
usage: python3 run_skill4.py   (run after run_skill1.py, run_skill2c_gaps_orb_vix.py, run_skill3.py)
"""
import numpy as np
import pandas as pd

from common import DATA, OUT, SETS, LONG
from engine import load_csv

pd.set_option("display.width", 250); pd.set_option("display.max_columns", 40); pd.set_option("display.max_rows", 300)


def dd_of(r):
    eq = np.concatenate([[0.0], np.cumsum(r)])
    return float((np.maximum.accumulate(eq) - eq).max())


def streams():
    out = {}
    t1 = pd.read_csv(f"{OUT}/skill1_trades_V0_all_patterns.csv")
    for ds, g in t1.groupby("dataset"):
        if ds.endswith("1h"):
            out[f"patterns V0 | {ds}"] = g
    t3 = pd.read_csv(f"{OUT}/skill3_trades_baseline_lowcost.csv")
    for ds, g in t3.groupby("dataset"):
        out[f"golden cross | {ds}"] = g
    to = pd.read_csv(f"{OUT}/skill2c_orb_trades.csv")
    for (ds, mode, ex), g in to.groupby(["dataset", "mode", "exit"]):
        if mode == "all" and ex == "2R":
            out[f"ORB60 all 2R | {ds}"] = g
    for k, g in out.items():
        g["entry_time"] = pd.to_datetime(g["entry_time"], utc=True)
    return {k: v.sort_values("entry_time").reset_index(drop=True) for k, v in out.items()}


def main():
    S = streams()
    # ---------------------------------------------------------------- A
    rows = []
    for name, g in S.items():
        for basis in ("gross_r", "net_r"):
            r = g[basis].to_numpy()
            w = r[r > 0]
            l = r[r <= 0]
            if len(w) == 0 or len(l) == 0:
                continue
            W = len(w) / len(r)
            avgw, avgl = w.mean(), abs(l.mean())
            R = avgw / avgl
            e_formula = W * R - (1 - W)              # in units of the average loss
            e_actual = r.mean() / avgl
            rows.append(dict(stream=name, basis=basis, n=len(r), W=W, R_realised=R, E_formula=e_formula, E_actual=e_actual,
                             abs_diff=abs(e_formula - e_actual), breakeven_W=1 / (1 + R), W_minus_BE=W - 1 / (1 + R)))
    A = pd.DataFrame(rows)
    A.to_csv(f"{OUT}/skill4_expectancy_identity.csv", index=False)
    print("=== A. expectancy identity: max |formula - actual| over", len(A), "streams =", f"{A.abs_diff.max():.2e}")
    print("worked example: 0.47*1.5-0.53 =", round(0.47 * 1.5 - 0.53, 4), "| at R=1.0:", round(0.47 * 1.0 - 0.53, 4))
    print(A[A.basis == "gross_r"][["stream", "n", "W", "R_realised", "breakeven_W", "W_minus_BE", "E_formula"]].round(3).to_string(index=False))

    # ---------------------------------------------------------------- B
    print("\n=== B. compounding")
    print("2%/day over 20 days ->", f"{(1.02 ** 20 - 1) * 100:.1f}% per month ;  1.4^14 =", round(1.4 ** 14, 1))
    brows = []
    for name, g in S.items():
        for basis in ("gross_r", "net_r"):
            gg = g.copy()
            gg["month"] = gg.entry_time.dt.tz_localize(None).dt.to_period("M")
            for rf in (0.01,):
                eq = 1.0
                mret = []
                for _, m in gg.groupby("month"):
                    start = eq
                    for x in m[basis].to_numpy():
                        eq *= max(1 + rf * x, 1e-9)
                    mret.append(eq / start - 1)
                mret = np.array(mret)
                brows.append(dict(stream=name, basis=basis, months=len(mret), trades_per_month=len(gg) / max(len(mret), 1),
                                  best_month=mret.max(), worst_month=mret.min(), median_month=np.median(mret),
                                  pos_months=float((mret > 0).mean()), final_equity=eq))
    B = pd.DataFrame(brows)
    B.to_csv(f"{OUT}/skill4_monthly_returns_1pct_risk.csv", index=False)
    print("best single month produced by ANY stream at 1% risk per trade:", f"{B.best_month.max()*100:.1f}%",
          "| best month among NET streams:", f"{B[B.basis=='net_r'].best_month.max()*100:.1f}%")
    need = []
    for tpm in (20, 60, 180):
        for rf in (0.005, 0.01, 0.02):
            need.append(dict(trades_per_month=tpm, risk_per_trade=f"{rf*100:g}%", expectancy_R_needed_for_40pct_month=0.40 / (tpm * rf),
                             for_10pct_month=0.10 / (tpm * rf)))
    N = pd.DataFrame(need)
    N.to_csv(f"{OUT}/skill4_required_expectancy.csv", index=False)
    print(N.round(3).to_string(index=False))
    print("best gross expectancy seen in all our streams (R/trade):", f"{A[A.basis=='gross_r'].eval('E_actual').max():.3f}",
          "(per avg-loss unit)")

    # ---------------------------------------------------------------- C
    print("\n=== C. capital needed for ONE lot (stop_points x lot_size / risk_fraction); lot sizes are illustrative, check the exchange")
    prow = []
    for ds, lot in (("NIFTY_1h", 75), ("BANKNIFTY_1h", 30)):
        for name, g in S.items():
            if name.endswith("| " + ds) and ("golden" in name or "patterns" in name or "ORB" in name):
                px = pd.read_csv(f"{DATA}/{SETS[ds]['file']}", index_col=0, parse_dates=True).Close.median()
                stop_pts = (g.risk_pct.median() * px)
                for rf in (0.005, 0.01):
                    prow.append(dict(stream=name, median_stop_points=stop_pts, lot_size_illustrative=lot, risk_per_lot_rupees=stop_pts * lot,
                                     risk_fraction=rf, capital_for_1_lot=stop_pts * lot / rf))
    C = pd.DataFrame(prow)
    C.to_csv(f"{OUT}/skill4_capital_per_lot.csv", index=False)
    print(C.assign(risk_fraction=C.risk_fraction.round(4)).round({"median_stop_points": 0, "risk_per_lot_rupees": 0, "capital_for_1_lot": 0}).to_string(index=False))

    # ---------------------------------------------------------------- D
    print("\n=== D. drawdown reserve rule: does 1.5x / 2x the worst DD of the first half cover the second half?")
    drows = []
    rng = np.random.default_rng(1)
    for name, g in S.items():
        for basis in ("gross_r", "net_r"):
            r = g[basis].to_numpy()
            if len(r) < 80:
                continue
            h = len(r) // 2
            d1, d2 = dd_of(r[:h]), dd_of(r[h:2 * h])
            full = dd_of(r)
            mc = np.array([dd_of(rng.permutation(r)) for _ in range(300)])
            drows.append(dict(stream=name, basis=basis, n=len(r), dd_first_half=d1, dd_second_half=d2, ratio_2nd_over_1st=d2 / d1 if d1 > 0 else np.nan,
                              hist_dd=full, mc_p95=float(np.percentile(mc, 95)), mc_p95_over_hist=float(np.percentile(mc, 95)) / full if full > 0 else np.nan))
    D = pd.DataFrame(drows)
    D.to_csv(f"{OUT}/skill4_dd_reserve.csv", index=False)
    print(f"streams tested: {len(D)}  | median 2nd/1st half DD ratio: {D.ratio_2nd_over_1st.median():.2f}  | share where 2nd-half DD <= 1.5x first-half DD: "
          f"{(D.ratio_2nd_over_1st <= 1.5).mean()*100:.0f}%  | <= 2x: {(D.ratio_2nd_over_1st <= 2.0).mean()*100:.0f}%  | <= 1x: {(D.ratio_2nd_over_1st <= 1.0).mean()*100:.0f}%")
    print(f"MC p95 DD / historical DD: median {D.mc_p95_over_hist.median():.2f}, 10th pct {D.mc_p95_over_hist.quantile(.1):.2f}, 90th pct {D.mc_p95_over_hist.quantile(.9):.2f}")

    # ---------------------------------------------------------------- E
    print("\n=== E. hard limits on intraday streams")

    def guard(g, basis, daily_cap=None, pause_after=None, weekly_cap=None, max_day=None):
        tz = "Asia/Kolkata" if "NIFTY" in g.dataset.iloc[0] else "UTC"
        t = g.entry_time.dt.tz_convert(tz)
        day = t.dt.normalize().to_numpy()
        week = t.dt.tz_localize(None).dt.to_period("W").to_numpy()
        keep = np.zeros(len(g), bool)
        cur_day = cur_week = None
        dr = wr = 0.0
        cl = nd = 0
        r = g[basis].to_numpy()
        for i in range(len(g)):
            if day[i] != cur_day:
                cur_day, dr, cl, nd = day[i], 0.0, 0, 0
            if week[i] != cur_week:
                cur_week, wr = week[i], 0.0
            ok = True
            if daily_cap is not None and dr <= -daily_cap:
                ok = False
            if pause_after is not None and cl >= pause_after:
                ok = False
            if weekly_cap is not None and wr <= -weekly_cap:
                ok = False
            if max_day is not None and nd >= max_day:
                ok = False
            if ok:
                keep[i] = True
                dr += r[i]
                wr += r[i]
                nd += 1
                cl = cl + 1 if r[i] <= 0 else 0
        return keep, day

    erows = []
    cases = {"none": {}, "daily cap -3R": dict(daily_cap=3), "pause after 3 losses": dict(pause_after=3),
             "weekly cap -8R": dict(weekly_cap=8), "max 3 trades/day": dict(max_day=3),
             "all combined (-3R day, pause 3, -8R week)": dict(daily_cap=3, pause_after=3, weekly_cap=8)}
    for name in ("golden cross | BTC_3m", "golden cross | NIFTY_5m", "golden cross | BANKNIFTY_5m", "golden cross | BTC_1h", "patterns V0 | BTC_1h"):
        g = S[name]
        for basis in ("gross_r", "net_r"):
            for lab, kw in cases.items():
                keep, day = guard(g, basis, **kw)
                r = g[basis].to_numpy()[keep]
                d = pd.Series(g[basis].to_numpy()[keep]).groupby(day[keep]).sum()
                erows.append(dict(stream=name, basis=basis, rule=lab, trades_kept=int(keep.sum()), share_kept=float(keep.mean()), total_R=float(r.sum()),
                                  exp_R=float(r.mean()) if len(r) else np.nan, max_dd_R=dd_of(r), worst_day_R=float(d.min()), ret_over_dd=float(r.sum() / dd_of(r)) if dd_of(r) > 0 else np.nan))
    E = pd.DataFrame(erows)
    E.to_csv(f"{OUT}/skill4_guardrails.csv", index=False)
    print(E[(E.stream.isin(["golden cross | BTC_3m", "golden cross | NIFTY_5m"]))].round(3).to_string(index=False))
    # serial dependence: does a loss streak predict the next outcome?
    srows = []
    for name in ("golden cross | BTC_3m", "golden cross | BTC_1h", "golden cross | ETH_1h", "patterns V0 | BTC_1h", "patterns V0 | ETH_1h"):
        r = (S[name].gross_r.to_numpy() > 0).astype(int)
        base = r.mean()
        for k in (1, 2, 3):
            idx = [i for i in range(k, len(r)) if r[i - k:i].sum() == 0]
            srows.append(dict(stream=name, after_k_losses=k, n=len(idx), p_win_after=float(r[idx].mean()), p_win_unconditional=float(base),
                              z=float((r[idx].mean() - base) / np.sqrt(base * (1 - base) / max(len(idx), 1)))))
    pd.DataFrame(srows).to_csv(f"{OUT}/skill4_serial_dependence.csv", index=False)
    print("\nserial dependence (win probability after k straight losses):")
    print(pd.DataFrame(srows).round(3).to_string(index=False))

    # ---------------------------------------------------------------- F
    print("\n=== F. buyer vs seller shape: 1-day ATM straddle priced from India VIX (proxy, no costs, no hedges)")
    n = load_csv(f"{LONG}/nifty_1d_long.csv")
    v = load_csv(f"{LONG}/indiavix_1d_long.csv")
    d = pd.DataFrame({"c": n.Close}).join(v.Close.rename("vix"), how="inner").dropna()
    d["ret"] = d.c / d.c.shift(1) - 1
    d["prem"] = 0.798 * d.vix.shift(1) / 100 / np.sqrt(252)
    d["seller"] = d.prem - d.ret.abs()
    d = d.dropna()
    last_px = float(n.Close.iloc[-1])
    frows = []
    for lab, g in (("2008-2026", d), ("last 2y", d[d.index >= pd.Timestamp("2024-12-02", tz=d.index.tz)])):
        s = g.seller.to_numpy()
        wins, losses = s[s > 0], s[s <= 0]
        eq = np.concatenate([[0], np.cumsum(s)])
        frows.append(dict(sample=lab, days=len(s), seller_win_rate=float((s > 0).mean()), avg_win_pct=float(wins.mean() * 100), avg_loss_pct=float(losses.mean() * 100),
                          worst_day_pct=float(s.min() * 100), worst_day_in_avg_wins=float(abs(s.min()) / wins.mean()), p1_day_pct=float(np.percentile(s, 1) * 100),
                          mean_pct_per_day=float(s.mean() * 100), mean_points_per_day_at_last_close=float(s.mean() * last_px),
                          max_dd_pct_of_spot=float((np.maximum.accumulate(eq) - eq).max() * 100),
                          buyer_win_rate=float((s < 0).mean())))
    F = pd.DataFrame(frows)
    F.to_csv(f"{OUT}/skill4_buyer_seller_shape.csv", index=False)
    print(F.round(3).T.to_string())
    print("last Nifty close used for points conversion:", round(last_px, 1))


if __name__ == "__main__":
    main()
