"""Independent cross-check of engine.simulate against the open-source `backtesting.py` library.

Same signals (skill1 pattern intents), same data, zero cost, no time exit. We compare, trade by trade, the entry price,
exit price and exit reason. Differences that are expected and counted separately:
  * my engine skips an entry whose next open already lies outside the stop/target bracket (library would open and close it
    on the same bar at zero R).
usage: python3 xcheck_backtestingpy.py <data_dir> <csv_name>
"""
import sys
import warnings

import numpy as np
import pandas as pd
from backtesting import Backtest, Strategy

from engine import load_csv, simulate
from patterns import detect

warnings.filterwarnings("ignore")
data_dir, name = sys.argv[1], sys.argv[2]
df = load_csv(f"{data_dir}/{name}", start="2024-12-02")
ints = detect(df, hold=None)
for it in ints:
    it.max_hold = None
ints = sorted(ints, key=lambda x: x.i)
first = {}
for it in ints:
    first.setdefault(it.i, it)          # same tie rule as engine: first intent at a bar wins

mine = simulate(df, ints, cost_side=0.0, min_risk_atr=0.0)
mine = mine[mine.reason != "time"].reset_index(drop=True)


class Replay(Strategy):
    def init(self):
        pass

    def next(self):
        i = len(self.data) - 1
        it = first.get(i)
        if it is None or self.position or self.orders:
            return
        if it.side > 0:
            self.buy(size=1, sl=it.stop, tp=it.target)
        else:
            self.sell(size=1, sl=it.stop, tp=it.target)


bt = Backtest(df[["Open", "High", "Low", "Close", "Volume"]].tz_localize(None) if df.index.tz else df[["Open", "High", "Low", "Close", "Volume"]],
              Replay, cash=1e9, commission=0.0, margin=1.0, trade_on_close=False, hedging=False, exclusive_orders=False)
st = bt.run()
lib = st["_trades"].copy()
print("library trades:", len(lib), " my trades (stop/target exits only):", len(mine))

idx = df.index.tz_localize(None) if df.index.tz else df.index
mine = mine.copy()
mine["entry_key"] = pd.to_datetime(mine.entry_time).dt.tz_localize(None) if getattr(mine.entry_time.dt, "tz", None) else pd.to_datetime(mine.entry_time)
lib["entry_key"] = pd.to_datetime(lib.EntryTime)
m = mine.merge(lib, on="entry_key", how="left", suffixes=("", "_lib"))
matched = m[m.EntryPrice.notna()]
print("matched on entry time:", len(matched), "of", len(mine))
de = (matched.entry - matched.EntryPrice).abs() / matched.entry
dx = (matched.exit - matched.ExitPrice).abs() / matched.exit
print("max rel entry diff: %.2e   max rel exit diff: %.2e" % (de.max(), dx.max()))
bad = matched[(dx > 1e-9) | (de > 1e-9)]
print("trades with any price difference:", len(bad))
if len(bad):
    print(bad[["entry_key", "side", "entry", "EntryPrice", "exit", "ExitPrice", "reason", "stop", "target"]].head(12).to_string())
exit_ok = (matched.exit_time.astype(str).str[:19] == matched.ExitTime.astype(str).str[:19]).mean()
print("exit-time agreement: %.1f%%" % (100 * exit_ok))
unm = mine[~mine.entry_key.isin(lib.entry_key)]
print("my trades the library did not take:", len(unm))
extra = lib[~lib.entry_key.isin(mine.entry_key)]
print("library trades I did not take (entry already outside bracket, zero-R, or time-exit):", len(extra))
