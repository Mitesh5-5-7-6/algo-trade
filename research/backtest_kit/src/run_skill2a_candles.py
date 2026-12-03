"""skill2 / part A: do candlestick signals, and the context filters the skill demands, carry measurable edge?

Per pattern x context:
  * event study  : direction-adjusted move over the next 6 bars in ATR units, minus the average of the same quantity over ALL bars
  * barrier test : P(+1 ATR before -1 ATR within 12 bars) minus the same probability over ALL bars   (skill2: "how often did it
                   precede a move of at least x ATR within N bars?")
  * tradable test: stop beyond the pattern extreme (+0.1 ATR), target 2R, 12-bar time stop, next-open fill, costs, one position at a time
Signals closer than 6 bars to the previous kept signal are dropped so outcome windows never overlap.
usage: python3 run_skill2a_candles.py
"""
import time

import numpy as np
import pandas as pd

from candles import barrier_all, candle_signals, contexts, fwd_all, thin, trend_flags
from common import OUT, SETS, holm, load, p_one_sided, row_from, to_utc
from engine import Intent, atr, simulate
from levels import zigzag
from patterns import ht_bias

H_FWD, N_BAR = 6, 12
CTX = ["all", "trend", "level", "trend_level", "all_ht", "trend_level_ht"]
TRADE_CTX = ["all", "trend_level", "trend_level_ht"]
DUPLICATE_SHAPES = {"hanging_man", "shooting_star"}      # same bars as hammer / inv_hammer, direction decided by trend only


def stat(x: np.ndarray):
    x = x[~np.isnan(x)]
    n = len(x)
    if n < 5:
        return n, np.nan, np.nan
    m, sd = x.mean(), x.std(ddof=1)
    return n, float(m), float(m / (sd / np.sqrt(n))) if sd > 0 else np.nan


def candle_intents(df, info, mask, pad=0.1, rr=2.0, hold=12, tag=""):
    h, l, c = df.High.to_numpy(), df.Low.to_numpy(), df.Close.to_numpy()
    a = atr(df).to_numpy()
    d, side = info["d"], info["side"]
    out = []
    for t in np.nonzero(mask)[0]:
        if side > 0:
            stop = l[t - d:t + 1].min() - pad * a[t]
            risk = c[t] - stop
            tgt = c[t] + rr * risk
        else:
            stop = h[t - d:t + 1].max() + pad * a[t]
            risk = stop - c[t]
            tgt = c[t] - rr * risk
        if risk > 0:
            out.append(Intent(i=int(t), side=side, stop=float(stop), target=float(tgt), max_hold=hold, tag=tag))
    return out


def main():
    t0 = time.time()
    rows, pool_f, pool_b, trade_pool = [], {}, {}, {}
    for ds, cfg in SETS.items():
        df = load(ds)
        sig = candle_signals(df)
        piv = zigzag(df, 4.0)
        htb = ht_bias(df, *cfg["ht"])
        tdn, tup = trend_flags(df)
        bf = {s: fwd_all(df, s, H_FWD) for s in (1, -1)}
        bb = {s: barrier_all(df, s, 1.0, N_BAR) for s in (1, -1)}
        mf = {s: np.nanmean(bf[s]) for s in bf}
        mb = {s: np.nanmean(bb[s]) for s in bb}
        for name, info in sig.items():
            ctx = contexts(df, info, piv, htb, tdn, tup)
            side = info["side"]
            for cn in CTX:
                if cn in ("all", "level") and name in DUPLICATE_SHAPES:
                    continue
                idx = thin(np.nonzero(ctx[cn])[0], H_FWD)
                f = bf[side][idx]
                b = bb[side][idx]
                nf, mean_f, t_f = stat(f - mf[side])
                nb, mean_b, t_b = stat(b - mb[side])
                rows.append(dict(dataset=ds, family=cfg["fam"], pattern=name, context=cn, n=len(idx), n_fwd=nf,
                                 fwd_atr=float(np.nanmean(f)) if nf else np.nan, base_fwd_atr=float(mf[side]),
                                 excess_fwd_atr=mean_f, t_fwd=t_f, n_bar=nb, hit=float(np.nanmean(b)) if nb else np.nan,
                                 base_hit=float(mb[side]), excess_hit=mean_b, t_hit=t_b))
                for fam in (cfg["fam"], "ALL_1h" if cfg["tf"] == "1h" else "ALL_1d"):
                    pool_f.setdefault((fam, name, cn), []).append((f - mf[side])[~np.isnan(f)])
                    pool_b.setdefault((fam, name, cn), []).append((b - mb[side])[~np.isnan(b)])
        # tradable version
        for cn in TRADE_CTX:
            allints = []
            for name, info in sig.items():
                if cn == "all" and name in DUPLICATE_SHAPES:
                    continue
                ints = candle_intents(df, info, ctx_cache := contexts(df, info, piv, htb, tdn, tup)[cn], tag=f"{name}|{cn}")
                allints += ints
                tr = simulate(df, ints, cfg["cost"])
                if len(tr):
                    trade_pool.setdefault((cfg["fam"], name, cn), []).append(to_utc(tr).assign(dataset=ds))
                    trade_pool.setdefault(("ALL_1h" if cfg["tf"] == "1h" else "ALL_1d", name, cn), []).append(to_utc(tr).assign(dataset=ds))
            tr = simulate(df, allints, cfg["cost"])
            if len(tr):
                trade_pool.setdefault((cfg["fam"], "ALL", cn), []).append(to_utc(tr).assign(dataset=ds))
                trade_pool.setdefault(("ALL_1h" if cfg["tf"] == "1h" else "ALL_1d", "ALL", cn), []).append(to_utc(tr).assign(dataset=ds))
        print(f"{ds}: done ({time.time()-t0:.0f}s)", flush=True)
    pd.DataFrame(rows).to_csv(f"{OUT}/skill2a_event_per_dataset.csv", index=False)

    # pooled event-study / barrier rows
    prow = []
    for key, lst in pool_f.items():
        fam, name, cn = key
        x = np.concatenate(lst) if lst else np.array([])
        y = np.concatenate(pool_b[key]) if pool_b[key] else np.array([])
        nf, mf_, tf_ = stat(x)
        nb, mb_, tb_ = stat(y)
        prow.append(dict(family=fam, pattern=name, context=cn, n_fwd=nf, excess_fwd_atr=mf_, t_fwd=tf_, p_fwd=p_one_sided(tf_),
                         n_bar=nb, excess_hit=mb_, t_hit=tb_, p_hit=p_one_sided(tb_)))
    pooled = pd.DataFrame(prow)
    pooled.to_csv(f"{OUT}/skill2a_event_pooled.csv", index=False)

    # pooled over all patterns by context (the question: does context add anything?)
    crow = []
    for fam in ("CRYPTO_1h", "INDIA_1h", "ALL_1h", "CRYPTO_1d", "INDIA_1d", "ALL_1d"):
        for cn in CTX:
            xs, ys = [], []
            for (f2, name, c2), lst in pool_f.items():
                if f2 == fam and c2 == cn:
                    xs += lst
                    ys += pool_b[(f2, name, c2)]
            x = np.concatenate(xs) if xs else np.array([])
            y = np.concatenate(ys) if ys else np.array([])
            nf, mf_, tf_ = stat(x)
            nb, mb_, tb_ = stat(y)
            crow.append(dict(family=fam, context=cn, n_fwd=nf, excess_fwd_atr=mf_, t_fwd=tf_, n_bar=nb, excess_hit=mb_, t_hit=tb_))
    pd.DataFrame(crow).to_csv(f"{OUT}/skill2a_context_effect.csv", index=False)

    # multiple-testing audit on the pooled hourly families
    aud = pooled[(pooled.family.isin(["CRYPTO_1h", "INDIA_1h"])) & (pooled.n_fwd >= 30)].copy()
    aud["p_holm"] = holm(aud.p_fwd.fillna(1).tolist())
    aud.to_csv(f"{OUT}/skill2a_multiple_testing.csv", index=False)
    print(f"\ncells tested (hourly families, n>=30): {len(aud)}; raw p<0.05 (positive excess move): {(aud.p_fwd < 0.05).sum()}; "
          f"after Holm: {(aud.p_holm < 0.05).sum()}; expected by chance: {0.05 * len(aud):.1f}")

    # tradable pooled rows
    trow = []
    for (fam, name, cn), lst in trade_pool.items():
        tr = pd.concat(lst, ignore_index=True)
        trow.append(row_from(tr, family=fam, pattern=name, context=cn))
    pd.DataFrame(trow).to_csv(f"{OUT}/skill2a_trade_pooled.csv", index=False)
    print(f"done in {time.time()-t0:.0f}s")


if __name__ == "__main__":
    main()
