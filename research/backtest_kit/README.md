# Backtest kit: 5 skills tested separately on 2 years of open data

Window: 2024-12-02 to 2026-12-02. First year = in-sample, last year = out-of-sample.
Educational use only. Not financial advice.

## What is in this folder

| Folder | Content |
| --- | --- |
| `src/` | Test code. `engine.py` is the core (fills, stops, costs, metrics). `patterns.py`, `levels.py`, `candles.py` are the signal detectors. One `run_skillN...py` script per skill. `run_all.sh` runs everything. |
| `data/` | Open data used: Yahoo Finance (Nifty, BankNifty, India VIX) and Binance public data (BTC, ETH). |
| `data_long/` | Daily history from 2007. Used only for the gap, VIX-proxy and drawdown tests. |
| `out/` | Result tables (csv), trade logs, `NOTES.md` and `logs/` of the final full run. |
| `pine/` | TradingView Pine Script v6 copies of the golden cross and support/resistance rules, the Python numbers to compare with, and the check scripts (see below). |

## Re-run

```
pip install pandas numpy requests yfinance backtesting
bash src/run_all.sh          # about 4 minutes
```

The scripts find `data/` and `out/` next to `src/`. Set `BT_ROOT=/other/folder` to use another place.

To download fresh data (new results will differ a little, because Yahoo only serves about 730 days of hourly and 60 days of 5-minute data):

```
python3 src/fetch_yahoo.py data
python3 src/fetch_binance.py data BTCUSDT 1h 2024-12-02
python3 src/fetch_long.py data_long
```

## Rules built into the engine

- Signal on bar close, fill at the next bar's open. Never at the signal bar.
- If stop and target are inside the same bar, the stop counts first (option `intrabar="tv_path"` uses TradingView's rule instead). A gap through the stop fills at the open.
- One position at a time. A trade is skipped if the stop is closer than 0.5 ATR.
- Costs per side (fraction of price): retail = 0.0003 index and 0.0012 crypto, low = 0.0002 and 0.0005, gross = 0. Costs are turned into R by dividing by the stop distance.

## Checks the code passed

- `verify_patterns.py`: synthetic examples, truncation test (no look-ahead), shuffled-price null.
- `null_study.py`: 200 drift-free shuffled copies of BTC 1h. Mean gross R = -0.0005.
- `xcheck_backtestingpy.py`: same trades and prices as the open-source `backtesting.py` library on BTC, ETH, Nifty and BankNifty hourly.

## Result files (columns: `exp_R_gross` before costs, `exp_R` after retail costs, `ci_lo`/`ci_hi` 95% interval, `be_cost_bp` break-even cost per side in basis points, `exp_is`/`exp_oos` first and last year)

| Files | Skill |
| --- | --- |
| `skill1_*.csv` | Chart patterns: pooled and per-market tables, multiple-testing audit, random-entry test, sensitivity, pattern counts on real vs random data |
| `skill2a_*.csv` | Candlesticks: event study, context effect, trade results, multiple-testing audit |
| `skill2b_*.csv` | Support/resistance break and retest |
| `skill2c_*.csv` | Gaps, opening-range breakout, VIX straddle proxy, scalping cost rule |
| `skill3_*.csv` | Golden cross: baseline, variants, +/-30% sensitivity, walk-forward, Monte Carlo, fill conventions (look-ahead), red-flag streak test |
| `skill4_*.csv` | Expectancy identity, compounding needs, drawdown reserve, guardrails, serial dependence, buyer/seller shape, capital per lot |
| `skill5_*.csv` | Regime proxies: forward test and gating of the other strategies |
| `*trades*.csv` | Trade logs behind the tables |

## Limits

Underlying prices, not option prices (no open option history). Crypto stands in for chart behaviour. Two years is one regime. The main report did not use TradingView's Strategy Tester. The Pine scripts in `pine/` were checked with a bar-by-bar Python copy, not compiled in TradingView. See the report for the full list.

## Pine Script copies (folder `pine/`)

| File | What it is |
| --- | --- |
| `golden_cross_ema10_30.pine` | Golden cross EMA 10/30, same rules as `run_skill3.py` (stop 1.5 ATR, target 2R, max 6 trades a day, flat at the day end). |
| `support_resistance_retest.pine` | Support/resistance break and retest (and the "fixed R" and "chase" variants), same rules as `levels.sr_retest`. |
| `python_reference_for_tradingview.csv` | The Python numbers to compare with the table on the TradingView chart (all rules, both fill rules). |
| `python_first_trades_tv_path.csv` | The first trades of two rules, to compare trade by trade with the log table of the Pine script. |
| `ref_tv_path.py` | Makes the two csv files. `python3 ref_tv_path.py --start 2025-06-01` gives numbers for a shorter chart. |
| `pine_mirror_check.py` | Bar-by-bar Python copy of the Pine logic plus a small broker like TradingView's; compares its trades with the Python backtest. Run it from the `pine/` folder. |

Use: open a normal candle chart (not Heikin Ashi) at 1h, open the Pine Editor, paste a file, press "Add to chart", read the table. Keep the dates of the Pine inputs equal to the dates used for the Python numbers. Educational use only.

