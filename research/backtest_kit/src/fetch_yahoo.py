"""Fetch open Yahoo Finance index data with yfinance and save CSVs.

usage: python3 fetch_yahoo.py <out_dir>
"""
import sys
import time
import pandas as pd
import yfinance as yf

out = sys.argv[1]
jobs = [
    ("^NSEI", "1d", "2y", "nifty_1d"),
    ("^NSEBANK", "1d", "2y", "banknifty_1d"),
    ("^INDIAVIX", "1d", "2y", "indiavix_1d"),
    ("^NSEI", "1h", "730d", "nifty_1h"),
    ("^NSEBANK", "1h", "730d", "banknifty_1h"),
]
for sym, interval, period, name in jobs:
    for attempt in range(3):
        try:
            df = yf.Ticker(sym).history(period=period, interval=interval, auto_adjust=False)
            if len(df):
                df = df[["Open", "High", "Low", "Close", "Volume"]]
                df.index = pd.to_datetime(df.index)
                df.to_csv(f"{out}/{name}.csv")
                print(name, len(df), df.index[0], "->", df.index[-1])
                break
            print(name, "empty, attempt", attempt + 1)
        except Exception as e:  # noqa: BLE001
            print(name, "error:", type(e).__name__, str(e)[:120])
        time.sleep(3)
