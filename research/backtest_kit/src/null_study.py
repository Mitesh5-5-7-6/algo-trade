"""Engine/detector bias check: gross R on drift-free structure-free data should be ~0 for every pattern.

usage: python3 null_study.py <data_dir> <csv_name> <draws>
"""
import sys
import numpy as np
import pandas as pd
from engine import load_csv, simulate, bar_bootstrap
from patterns import detect

data, name, draws = sys.argv[1], sys.argv[2], int(sys.argv[3])
df = load_csv(f"{data}/{name}", start="2024-12-02")
rng = np.random.default_rng(11)
rows = []
for d in range(draws):
    nd = bar_bootstrap(df, rng)
    ints = detect(nd)
    for tag in sorted({x.tag for x in ints}):
        tr = simulate(nd, [x for x in ints if x.tag == tag], 0.0)
        if len(tr):
            rows.append(dict(draw=d, tag=tag, n=len(tr), gross=tr.gross_r.sum(), sd=tr.gross_r.std(ddof=0), longs=(tr.side > 0).mean(),
                             stops=(tr.reason == "stop").mean(), tgts=(tr.reason == "target").mean()))
r = pd.DataFrame(rows)
out = []
for tag, g in r.groupby("tag"):
    n = g.n.sum()
    mean = g.gross.sum() / n
    per_draw = g.gross / g.n
    se = per_draw.std(ddof=1) / np.sqrt(len(g)) if len(g) > 2 else np.nan
    out.append(dict(tag=tag, trades=int(n), mean_gross_R=round(mean, 3), se_over_draws=round(se, 3), z=round(mean / se, 2),
                    stop_share=round(g.stops.mean(), 2), target_share=round(g.tgts.mean(), 2)))
o = pd.DataFrame(out)
print(name, "draws:", draws)
print(o.to_string(index=False))
tot = r.gross.sum() / r.n.sum()
print("overall mean gross R:", round(float(tot), 4))
