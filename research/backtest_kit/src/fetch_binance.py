"""Fetch open Binance public market-data klines (data-api.binance.vision mirror).

usage: python3 fetch_binance.py <out_dir> <symbol> <interval> <start_yyyy-mm-dd>
"""
import sys
import time
import requests
import pandas as pd

out_dir, symbol, interval, start = sys.argv[1:5]
url = "https://data-api.binance.vision/api/v3/klines"
t = int(pd.Timestamp(start, tz="UTC").timestamp() * 1000)
now = int(time.time() * 1000)
rows = []
while t < now:
    for attempt in range(5):
        r = requests.get(url, params={"symbol": symbol, "interval": interval, "startTime": t, "limit": 1000}, timeout=20)
        if r.status_code == 200:
            break
        time.sleep(2 * (attempt + 1))
    r.raise_for_status()
    batch = r.json()
    if not batch:
        break
    rows.extend(batch)
    t = batch[-1][0] + 1
    if len(batch) < 1000:
        break
df = pd.DataFrame(rows, columns=["open_time", "Open", "High", "Low", "Close", "Volume", "close_time", "qv", "n", "tb", "tq", "ig"])
df["Date"] = pd.to_datetime(df["open_time"], unit="ms", utc=True)
df = df.set_index("Date")[["Open", "High", "Low", "Close", "Volume"]].astype(float)
df = df[~df.index.duplicated()]
name = f"{symbol.lower()}_{interval}.csv"
df.to_csv(f"{out_dir}/{name}")
print(name, len(df), df.index[0], "->", df.index[-1])
