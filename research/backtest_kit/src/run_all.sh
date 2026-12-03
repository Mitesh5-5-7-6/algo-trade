#!/usr/bin/env bash
# Re-runs everything in order. usage: bash run_all.sh   (needs data from fetch_yahoo.py / fetch_binance.py / fetch_long.py)
set -e
cd "$(dirname "$0")"
mkdir -p ../out/logs
python3 verify_patterns.py ../data                       > ../out/logs/verify_patterns.log 2>&1
python3 null_study.py ../data btcusdt_1h.csv 200         > ../out/logs/null_study_btc.log 2>&1
for f in btcusdt_1h ethusdt_1h nifty_1h banknifty_1h; do python3 xcheck_backtestingpy.py ../data ${f}.csv > ../out/logs/xcheck_${f}.log 2>&1; done
python3 run_skill1.py                                    > ../out/logs/skill1.log 2>&1
python3 run_skill2a_candles.py                           > ../out/logs/skill2a.log 2>&1
python3 run_skill2b_sr.py                                > ../out/logs/skill2b.log 2>&1
python3 run_skill2c_gaps_orb_vix.py                      > ../out/logs/skill2c.log 2>&1
python3 run_skill3.py                                    > ../out/logs/skill3.log 2>&1
python3 run_skill4.py                                    > ../out/logs/skill4.log 2>&1
python3 run_skill5.py                                    > ../out/logs/skill5.log 2>&1
echo ALL DONE
