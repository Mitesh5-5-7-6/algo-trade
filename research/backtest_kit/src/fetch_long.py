"""Long daily history for the supplementary (longer-than-2-years) checks. usage: python3 fetch_long.py <out_dir>"""
import sys, time
import pandas as pd
import yfinance as yf

out = sys.argv[1]
for sym, name in (("^NSEI", "nifty_1d_long"), ("^NSEBANK", "banknifty_1d_long"), ("^INDIAVIX", "indiavix_1d_long")):
    for attempt in range(3):
        try:
            d = yf.download(sym, start="2007-09-01", interval="1d", auto_adjust=False, progress=False, threads=False)
            if d is not None and len(d):
                if isinstance(d.columns, pd.MultiIndex):
                    d.columns = d.columns.get_level_values(0)
                d = d[["Open", "High", "Low", "Close", "Volume"]].dropna(subset=["Open", "High", "Low", "Close"])
                d.to_csv(f"{out}/{name}.csv")
                print(name, len(d), d.index[0], d.index[-1])
                break
        except Exception as e:
            print("retry", sym, e)
            time.sleep(3)
