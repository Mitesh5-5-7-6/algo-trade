"""skill2 / part B: support-resistance zones, break and retest (skill2 section 3) and 'do not chase' claim.

Variants
  R0  skill spec: zone from clustered pivots (>=2 touches), close-beyond break, retest + rejection candle, target = next zone, RR>=2
  R1  R0 + higher-timeframe agreement
  R2  retest entry but fixed 2R target (isolates the 'next zone' target rule)
  R3  R2 + higher-timeframe agreement
  C0  CHASE the break close (what the skill says not to do), stop beyond the zone, fixed 2R target
  C1  C0 + higher-timeframe agreement
  S3  R2 with stronger zones (>=3 touches)
usage: python3 run_skill2b_sr.py
"""
import time

import numpy as np
import pandas as pd

from common import OUT, SETS, buy_hold, holm, load, row_from, to_utc
from engine import random_entry_pvalue, simulate
from levels import sr_retest
from patterns import ht_bias

HOURLY = ["NIFTY_1h", "BANKNIFTY_1h", "BTC_1h", "ETH_1h"]


def main():
    t0 = time.time()
    rows, pool = [], {}
    rnd = []
    for ds in list(SETS):
        cfg = SETS[ds]
        df = load(ds)
        htb = ht_bias(df, *cfg["ht"])
        base = {
            "R0_spec": sr_retest(df, k=4.0),
            "R2_fixed2R": sr_retest(df, k=4.0, fixed_rr=2.0),
            "C0_chase": sr_retest(df, k=4.0, chase=True, fixed_rr=2.0),
            "S3_touch3_2R": sr_retest(df, k=4.0, min_touch=3, fixed_rr=2.0),
        }
        var = dict(base)
        var["R1_spec_ht"] = [x for x in base["R0_spec"] if htb[x.i] == x.side]
        var["R3_fixed2R_ht"] = [x for x in base["R2_fixed2R"] if htb[x.i] == x.side]
        var["C1_chase_ht"] = [x for x in base["C0_chase"] if htb[x.i] == x.side]
        for vn, ints in var.items():
            tr = to_utc(simulate(df, ints, cfg["cost"])) if len(ints) else pd.DataFrame()
            tr = tr if len(tr) else pd.DataFrame()
            rows.append(row_from(tr, dataset=ds, family=cfg["fam"], variant=vn, tag="ALL"))
            if len(tr):
                for key in ((cfg["fam"], vn), ("ALL_1h" if cfg["tf"] == "1h" else "ALL_1d", vn)):
                    pool.setdefault(key, []).append(tr.assign(dataset=ds))
            gtr = simulate(df, ints, 0.0) if len(ints) else pd.DataFrame()
            if len(gtr):
                rows.append(row_from(to_utc(gtr), dataset=ds, family=cfg["fam"], variant=vn + "_gross", tag="ALL"))
        if ds in HOURLY:
            for vn in ("R0_spec", "R2_fixed2R", "C0_chase"):
                tr = simulate(df, var[vn], cfg["cost"])
                if len(tr) >= 5:
                    p, mu = random_entry_pvalue(df, tr, cfg["cost"], max_hold=48, K=200, seed=9)
                    rnd.append(dict(dataset=ds, variant=vn, n=len(tr), actual_net=tr.net_r.mean(), random_net=mu, p_random_ge_actual=p))
        print(f"{ds} done ({time.time()-t0:.0f}s)", flush=True)
    pd.DataFrame(rows).to_csv(f"{OUT}/skill2b_per_dataset.csv", index=False)
    pd.DataFrame(rnd).to_csv(f"{OUT}/skill2b_random_entry.csv", index=False)
    prow = []
    for (fam, vn), lst in pool.items():
        tr = pd.concat(lst, ignore_index=True)
        prow.append(row_from(tr, family=fam, variant=vn, tag="ALL"))
        for side, nm in ((1, "long"), (-1, "short")):
            sub = tr[tr.side == side]
            if len(sub):
                prow.append(row_from(sub, family=fam, variant=vn, tag=nm))
    pd.DataFrame(prow).to_csv(f"{OUT}/skill2b_pooled.csv", index=False)
    pd.concat([x for k, l in pool.items() if k[0] == "ALL_1h" for x in l]).to_csv(f"{OUT}/skill2b_trades_all_1h.csv", index=False)
    print(f"done in {time.time()-t0:.0f}s")


if __name__ == "__main__":
    main()
