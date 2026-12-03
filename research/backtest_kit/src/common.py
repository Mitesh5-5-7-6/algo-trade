"""Shared dataset registry and small helpers for the five skill backtests."""
from __future__ import annotations

import math
import os

import numpy as np
import pandas as pd

from engine import load_csv, metrics

ROOT = os.environ.get("BT_ROOT", os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATA = os.path.join(ROOT, "data")
OUT = os.path.join(ROOT, "out")
LONG = os.path.join(ROOT, "data_long")
START = "2024-12-02"          # last two years
CUT = pd.Timestamp("2025-12-02", tz="UTC")   # in-sample = first year, out-of-sample = last year
os.makedirs(OUT, exist_ok=True)

# cost per side as a fraction of price (fee + slippage). index: futures-like, crypto: retail spot-like
IDX_COST, CRY_COST = 0.0003, 0.0012

SETS = {
    "NIFTY_1h":     dict(file="nifty_1h.csv",     cost=IDX_COST, tf="1h", fam="INDIA_1h",  ht=("1D", 20)),
    "BANKNIFTY_1h": dict(file="banknifty_1h.csv", cost=IDX_COST, tf="1h", fam="INDIA_1h",  ht=("1D", 20)),
    "BTC_1h":       dict(file="btcusdt_1h.csv",   cost=CRY_COST, tf="1h", fam="CRYPTO_1h", ht=("1D", 20)),
    "ETH_1h":       dict(file="ethusdt_1h.csv",   cost=CRY_COST, tf="1h", fam="CRYPTO_1h", ht=("1D", 20)),
    "NIFTY_1d":     dict(file="nifty_1d.csv",     cost=IDX_COST, tf="1d", fam="INDIA_1d",  ht=("W", 10)),
    "BANKNIFTY_1d": dict(file="banknifty_1d.csv", cost=IDX_COST, tf="1d", fam="INDIA_1d",  ht=("W", 10)),
    "BTC_1d":       dict(file="btcusdt_1d.csv",   cost=CRY_COST, tf="1d", fam="CRYPTO_1d", ht=("W", 10)),
    "ETH_1d":       dict(file="ethusdt_1d.csv",   cost=CRY_COST, tf="1d", fam="CRYPTO_1d", ht=("W", 10)),
}


def load(name: str, start: str = START) -> pd.DataFrame:
    return load_csv(f"{DATA}/{SETS[name]['file']}", start=start)


def to_utc(tr: pd.DataFrame) -> pd.DataFrame:
    tr = tr.copy()
    for c in ("entry_time", "exit_time"):
        tr[c] = pd.to_datetime(tr[c], utc=True)
    return tr


def p_one_sided(t: float) -> float:
    """P(T >= t) under a normal approximation (n is large enough in the pooled cells; for small n treat as indicative)."""
    if t is None or (isinstance(t, float) and math.isnan(t)):
        return float("nan")
    return 0.5 * math.erfc(t / math.sqrt(2))


def holm(pvals: list[float]) -> list[float]:
    """Holm-Bonferroni adjusted p-values (family-wise error control)."""
    m = len(pvals)
    order = np.argsort(pvals)
    adj = np.empty(m)
    run = 0.0
    for rank, i in enumerate(order):
        run = max(run, (m - rank) * pvals[i])
        adj[i] = min(1.0, run)
    return adj.tolist()


def row_from(tr: pd.DataFrame, **ident) -> dict:
    m = metrics(tr, CUT) if len(tr) else dict(n=0)
    m.update(ident)
    if m.get("n", 0) > 2:
        m["p_pos"] = p_one_sided(m["t_stat"])
    return m


def buy_hold(df: pd.DataFrame) -> float:
    return float(df.Close.iloc[-1] / df.Open.iloc[0] - 1)
