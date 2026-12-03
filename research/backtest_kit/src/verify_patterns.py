"""Checks for skill1 detectors: synthetic fixtures, truncation (no look-ahead), structure-free null."""
import sys
import time
import numpy as np
import pandas as pd
from engine import load_csv, simulate, bar_bootstrap
from patterns import detect

DATA = sys.argv[1]


def path_df(waypoints, noise=0.15, seed=0):
    """Piece-wise linear close path -> OHLC with small wicks."""
    rng = np.random.default_rng(seed)
    closes = [waypoints[0][1]]
    for nbars, target in waypoints[1:]:
        start = closes[-1]
        closes.extend(list(start + (target - start) * np.arange(1, nbars + 1) / nbars))
    c = np.array(closes) + rng.normal(0, noise, len(closes))
    o = np.concatenate([[c[0]], c[:-1]])
    h = np.maximum(o, c) + 0.2
    l = np.minimum(o, c) - 0.2
    idx = pd.date_range("2025-01-01", periods=len(c), freq="h", tz="UTC")
    return pd.DataFrame({"Open": o, "High": h, "Low": l, "Close": c, "Volume": 1.0}, index=idx)


def tags(df, **kw):
    return sorted({(x.tag, x.side) for x in detect(df, **kw)})


print("== synthetic fixtures ==")
base = [(1, 100), (60, 100), (40, 140)]            # flat, then uptrend (prior trend for reversals)
dt = path_df(base + [(15, 125), (15, 140), (25, 112)])
print("double top  (expect double_top short):", tags(dt))
wick = path_df(base + [(15, 125), (15, 140), (12, 128)])
# one bar that pokes below the neckline with a wick but closes back above it, then the market recovers
wick.iloc[-1, wick.columns.get_loc("Low")] = 120
wick = pd.concat([wick, path_df([(1, wick.Close.iloc[-1]), (20, 142)]).iloc[1:].set_axis(
    pd.date_range(wick.index[-1] + pd.Timedelta(hours=1), periods=20, freq="h", tz="UTC"))])
print("wick-only break (expect NO double_top):", tags(wick))
flag = path_df([(1, 100), (60, 100), (10, 135), (6, 131), (8, 150)])
print("bull flag   (expect bull_flag long):", tags(flag))
asc = path_df([(1, 100), (60, 100), (28, 128), (8, 120), (8, 128), (8, 124), (15, 142)])
print("asc triangle(expect asc_triangle long):", tags(asc))

print("\n== truncation test (no look-ahead) on BTC 1h ==")
df = load_csv(f"{DATA}/btcusdt_1h.csv").iloc[:7000]
t0 = time.time()
full = detect(df)
print(f"full run: {len(full)} intents in {time.time()-t0:.1f}s")
key = lambda x: (x.tag, x.i, x.side, round(x.stop, 6), round(x.target, 6))  # noqa: E731
bad = 0
for cut in (2500, 4000, 5500):
    sub = {key(x) for x in detect(df.iloc[:cut]) }
    ref = {key(x) for x in full if x.i < cut}
    diff = sub ^ ref
    bad += len(diff)
    print(f"cut {cut}: truncated={len(sub)} full<cut={len(ref)} mismatches={len(diff)}")
print("NO LOOK-AHEAD" if bad == 0 else f"LOOK-AHEAD SUSPECT: {bad} mismatches")

print("\n== structure-free null (drift-free bar bootstrap, zero cost) on BTC 1h, 40 draws ==")
rng = np.random.default_rng(7)
rows = []
for d in range(40):
    nd = bar_bootstrap(df, rng)
    ints = detect(nd)
    for tag in sorted({x.tag for x in ints}):
        tr = simulate(nd, [x for x in ints if x.tag == tag], cost_side=0.0)
        if len(tr):
            rows.append(dict(tag=tag, n=len(tr), gross_r=tr.gross_r.mean()))
r = pd.DataFrame(rows)
g = r.groupby("tag").apply(lambda x: pd.Series(dict(draws=len(x), trades=x.n.sum(),
                                                       mean_gross_R=np.average(x.gross_r, weights=x.n))))
print(g.round(3).to_string())
print("overall weighted mean gross R on null:", round(float(np.average(r.gross_r, weights=r.n)), 4), "(should be ~0)")
