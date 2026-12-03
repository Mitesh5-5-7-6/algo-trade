# Running notes (numbers verified from CSVs in /home/claude/bt/out)

Window: 2024-12-02 .. 2026-12-02 (2y). IS = first year, OOS = last year (cut 2025-12-02).
Costs per side: index 0.03%, crypto 0.12% ("retail"). Gross = zero cost. be_cost_bp = cost/side at which net R = 0.
Engine verified: truncation test 0 mismatches; drift-free bar-bootstrap null mean gross R = -0.0005 (200 draws);
trade-by-trade identical to backtesting.py on BTC/ETH/Nifty/BankNifty 1h (233/237/58/67 trades).
Added rule: skip entry if fill leaves < 0.5 ATR to stop (gap-to-stop outliers blew R up to +37 in null).

## skill1 (chart patterns)  -> out/skill1_*.csv
- V0 CRYPTO_1h (BTC+ETH) ALL: n=547 win 42.2% payoff 1.18 gross +0.067R net -0.085R CI[-0.20,+0.03] IS -0.096 OOS -0.075
- V1 +HT: n=335 net -0.029; V2 RR>=2: n=290 net -0.181; V3 HT+RR2: n=157 net +0.022 CI[-0.26,+0.30] gross +0.225 (IS -0.008 OOS +0.059)
- INDIA_1h V0 n=143 net -0.042 (IS +0.206 OOS -0.236); per-pattern n tiny (4-39)
- 23 pooled cells n>=30: raw p<0.05 positive = 0 (chance expectation 1.2). Significantly NEGATIVE: rising_wedge crypto -0.40R CI[-0.62,-0.18]; bear_flag crypto -0.39R CI[-0.71,-0.02]
- Random-entry matched-geometry: BTC -0.173 vs -0.170 (p=.53); ETH +0.005 vs -0.107 (p=.14); Nifty -0.166 vs -0.052 (p=.64); BankNifty +0.075 vs -0.041 (p=.28)
- Flags target 0.8 vs 1.0 pole: crypto bull flag net -0.043 -> +0.038, bear -0.388 -> -0.440 => no real difference
- Trap (reverse failed breakout): crypto ALL net -0.304R CI[-0.43,-0.19], gross -0.022 => hypothesis not supported
- Sensitivity +/-30% (k, buf, tol): signs stable; k=1.4 worse. Pattern counts on drift-free random data ~ same as real (ratio ~1) except bull_flag Nifty/BankNifty 1.4-1.7x, bear_flag crypto 0.4-0.7x
- Daily timeframe 2y: n 3-21 per family -> uninformative

## skill2 (price action toolkit)
A candles (12 patterns x 6 contexts, event study 6 bars / barrier +-1ATR 12 bars, thinned): pooled ALL_1h excess fwd move all +0.051 ATR (t 2.18), all_ht +0.080 (t 2.68), trend_level +0.129 (t 1.85), trend_level_ht +0.206 (t 2.09, n=353). 81 cells: 11 nominal p<.05 vs 4.0 expected, 0 after Holm.
  Tradable (stop beyond pattern, 2R, 12 bars): ALL_1h all n=3760 gross +0.029 net -0.304 be-cost 0.9bp; trend_level_ht n=290 gross +0.075 net -0.251 be 2.5bp. Marubozu positive on Nifty only, absent on BTC/ETH/BankNifty-bear -> noise-level.
B S/R break-retest (zones k=4ATR pivots, >=2 touches): R0 spec ALL_1h n=705 gross +0.046 net -0.354; fixed 2R n=1552 gross +0.001 net -0.318; CHASE n=2499 gross +0.046 net -0.255 => chasing NOT worse than retest. HT filter: +0.06 gross at most. Random-entry p>=0.17 everywhere.
C1 gaps (Nifty 2007-2026 daily): same-day fill rate by gap size <0.25 ATR ~80-83%, 0.25-0.5 ~52-55%, 0.5-1 ~30-35%, >=1 ~9-17% (monotonic, big n) => "small gaps fill" TRUE. Large gaps (>=1 ATR) FADE intraday (down-gap excess -0.26 ATR t=-2.1 Nifty, -0.26 t=-1.9 BankNifty), no support for gap-and-go (volume untestable).
C2 ORB60 (hourly, Nifty/BankNifty): Nifty all gross +0.03..0.04R net -0.07; BankNifty gross -0.04 net -0.13 (CI excludes 0); gap-aligned/fade/HT filters no help.
C3 VIX proxy: 1-day ATM straddle priced from India VIX loses on average: 2008-2026 realised/implied 0.85, buyer P&L -0.15% of spot/day t=-12.6, buyer wins 32% of days; last 2y ratio 0.89 (-0.077%/day t=-3.2); premium thinner when VIX high (last 2y high-VIX terc ratio 0.95, t=-0.9). VIX predicts next-day |move| (corr 0.49 long, 0.38 2y).
C4 cost rule (skill1 V0 trades): target/round-trip-cost <3x net -0.23, 3-5x -0.30, 5-8x -0.25, 8-15x -0.135, >15x +0.006 => "3-5x" is far too lax here; need >~15x.

## skill3 (golden cross EMA10/30 spec + protocol) -> out/skill3_*.csv
Spec: signal on close, next-open fill, stop 1.5 ATR, target 2R nominal, <=6 trades/day, flat at last bar of day. Underlying traded (no option data exists).
Series: BTC 3m (2y, 4380 trades), BTC/ETH/Nifty/BankNifty 1h (2y), Nifty/BankNifty 5m (last 60 days only; 3m not available from Yahoo).
- Gross exp R: BTC_3m +0.037 CI[-0.005,+0.077]; BTC_1h +0.030; ETH_1h +0.018; NIFTY_1h +0.140 (n=91, CI[-0.011,+0.296]); BANKNIFTY_1h +0.029; NIFTY_5m -0.074 (n=106); BANKNIFTY_5m -0.128
- Net low cost (index 2bp, crypto 5bp/side): BTC_3m -0.899; BTC_1h -0.097; ETH_1h -0.066; NIFTY_1h +0.057; BANKNIFTY_1h -0.041; 5m sets -0.34. Retail (3bp / 12bp): BTC_3m -2.21; BTC_1h -0.276; NIFTY_1h +0.015.
- Break-even cost/side: BTC_3m 0.2bp, BTC_1h 1.2bp, ETH_1h 1.1bp, NIFTY_1h 3.4bp, BANKNIFTY_1h 0.8bp
- Realised RR before cost vs nominal 2.0: BTC_1h 1.46, ETH 1.51, Nifty_1h 1.28, BankNifty_1h 1.00 (day-flat/time exits) -> matches skill's "2-3R nominal realises ~1.5R"; 3m/5m ~1.8-2.0
- Video claim (47% win, 1.5x payoff => +0.175R) NOT reproduced: win x payoff gives ~+0.03..0.14R gross
- +/-30% sensitivity (fast 7/13, slow 21/39, stop 1.05/1.95, rr 1.4/2.6): gross exp stays in [-0.01,+0.06] crypto, [-0.00,+0.22] Nifty 1h; no profitable island, none clearly negative either
- Walk-forward (quarters, gross): positive 5-6 of 9 (BTC_3m 6/9, BTC_1h 5/9, ETH 3/9, NIFTY_1h 6/8); net low-cost positive: BTC_3m 0/9, BTC_1h 2/9, ETH 3/9, NIFTY_1h 5/8
- Random-entry p (net low): BTC_3m 1.00, BTC_1h .33, ETH .41, NIFTY_1h .053 (n=91; 7 tests), BANKNIFTY_1h .39
- HT filter: Nifty_1h gross +0.127 (n=30), crypto ~0; rr3: no change; stop 2.5 ATR: slightly less negative net (lower cost R)
- Points spec on Nifty 5m (stop 27pt/tgt 53pt = option 20/40 at delta .75): gross +0.225R CI[-0.04,+0.49] n=112, retail -0.308 CI[-0.57,-0.04]; tgt 80: gross +0.064
- Fill conventions (gross exp R) correct vs LOOK-AHEAD (fill at signal-bar open): BTC_1h .030 -> .384; ETH .018 -> .293; NIFTY_1h .140 -> .587 (win 56% -> 71%); BANKNIFTY_1h .029 -> .293; BTC_3m .037 -> .394. Signal-close fill and target-first: ~0 difference for this slow signal.
- Red-flag check: BTC_3m gross winning-session share 51.6%, longest streak 10 sessions (perm p95 13); chance of a 26-session streak ~1e-5.

## skill4 (risk / expectancy / guardrails) -> out/skill4_*.csv
A identity E=W*R-(1-W) holds exactly on 26 stream-bases (max diff 3e-16); video example 0.47x1.5-0.53=+0.175, at R=1.0 -> -0.06 (checked). Win rate minus break-even win rate (gross): golden cross BTC_3m +1.2pp, BTC_1h +1.5pp, ETH_1h +0.9pp, NIFTY_1h +12.1pp (n=91), BANKNIFTY_5m -4.6pp, NIFTY_5m -2.7pp.
B 2%/day -> 48.6%/month (verified); 1.4^14 = 111.1 (verified). Expectancy per trade needed for 40%/month: 0.22R at 180 trades/mo & 1% risk (6x the best BTC_3m gross 0.037R), 0.67R at 60 trades/mo, 2.0R at 20 trades/mo.
  Best single month at 1% risk across all streams: 49.1% = BTC_3m GROSS (zero cost, 175 trades/mo; median month +4.3%; after cost -0.9R/trade) -> lucky months occur at zero edge. Best month among NET streams 17.8%.
C Capital for 1 lot at 1% risk (lot sizes illustrative 75 Nifty / 30 BankNifty): golden cross Nifty 1h stop 119pt -> Rs 8,906 risk/lot -> Rs 8.9 lakh (17.8 lakh at 0.5%); patterns Nifty 231pt -> 17.3 lakh; golden cross BankNifty 318pt -> 9.5 lakh; ORB Nifty 147pt -> 11.0 lakh. Spec scalp stop ~27pt -> ~2 lakh.
D Drawdown reserve rule (22 stream-bases, halves): median 2nd/1st-half DD ratio 1.15; 2nd-half DD <= 1.5x first-half in 82%, <= 2x in 86%, <= 1x in 41%. Shuffle-MC p95 DD / historical DD median 1.44 (p10 1.10, p90 2.22). => 1.5-2x reasonable rule of thumb, ~14% of streams still exceed 2x.
E Guardrails on BTC_3m gross: none +160R DD 56.7R worst day -6R ret/DD 2.83; daily cap -3R +197R DD 47.7R ret/DD 4.14; all combined +211R DD 46.0R ret/DD 4.59 (extra R is ~1 SE of noise: skipped 601 trades = -37R). Net-of-cost BTC_3m stays -0.60..-0.76R/trade with every guard: guards cannot fix negative expectancy. Serial dependence after 1-3 straight losses: none significant (|z|<=1.4) so pause-after-N is neutral for expectancy, works as a risk cap only.
F Seller of 1-day ATM straddle (VIX priced, no costs/hedges): win rate 67.9% (2008-26) / 66.5% (2y); avg win +0.53% vs avg loss -0.66% of spot; worst day -15.2% = 28.5x avg win (2y: -2.7% = 7.5x); mean +0.151%/day = 38.7 pts/day at Nifty 25,670 (2y 0.077% = 19.8 pts/day) -> "40-65 pts/day" at/above measured before-cost average; "not 200" confirmed. Buyer wins ~32%.

## skill5 (regime filter straddle-VWAP / OI) -> out/skill5_*.csv
NOT testable with open data: straddle premium vs VWAP, CE/PE legs, change in OI, PCR (need intraday option chain history). Only spot/VIX proxies tested.
Proxies (causal): price vs day VWAP (true VWAP crypto; TWAP for Nifty since index volume=0), intraday range-so-far / avg range-so-far at same bar of day over prior 20 days (exp), VIX percentile (prev close, trailing 250d).
T5-0 forward test (hourly): SIDEWAYS call (exp<0.7) -> next-hour range <= 0.8 ATR: Nifty 69.9% vs base 57.6% (+12.3pp), BankNifty +7.0pp, BTC +6.3pp, ETH +5.2pp (real but modest lift = volatility clustering). TREND call (exp>=1.0): next-hour body >= 0.8 ATR lift only +0.4..+1.9pp; next-hour direction = side of VWAP: lift +0.3..+1.0pp (~50% = coin flip).
T5-1 gating (26 cells excl. G0): |t|>1.96 in 1 cell (chance ~1.3). Golden cross crypto gross +0.035 -> TREND-gated +0.009 (removed +0.044, t -0.85); India +0.078 -> +0.055 (removed +0.105). Patterns crypto TREND-gated gross +0.138 (n=244, removed +0.016, t=1.05; IS +0.133, OOS +0.143 consistent but not significant; net@5bp +0.089). ORB no help. VIX terciles no consistent effect.
Sellers' edge by VIX tercile (skill2 C3): proportional edge largest when VIX is LOW (realised/implied 0.80 low, 0.84 mid, 0.88 high; 2y: 0.78/0.91/0.95); absolute edge in % of spot larger at high VIX (0.18% vs 0.13%) but tails larger.

## Pine Script copies (pine/ folder)  -> golden_cross_ema10_30.pine, support_resistance_retest.pine
- Rounding fix in levels.sr_retest: the "RR >= min_rr" test now has a 1e-9 tolerance (a fixed 2.0R target could fail the test by float noise). Effect: fixed-2R pooled n 1553 -> 1552, net -0.319 -> -0.318. Old result files are not in the kit. No number quoted in the report changed.
- engine.simulate got intrabar="tv_path" (TradingView's rule for a bar that hits both stop and target). Default behaviour unchanged.
- Python numbers for TradingView: pine/python_reference_for_tradingview.csv (window: entries from 2024-12-02 00:00 UTC to before 2026-12-02 00:00 UTC, trades still open at the end are followed to their exit). They differ a little from the report (for example BTC 1h golden cross 539 vs 540 trades) because of the window end and the fill rule.
- TradingView was NOT used to compile the scripts (it asks for a login). Instead pine/pine_mirror_check.py replays the Pine logic bar by bar with a small broker that copies TradingView's order handling, and compares with the vectorised Python backtest: identical trades (same entry time, side, entry and exit price) on BTC, ETH, Nifty and BankNifty 1h for golden cross and for the three S/R variants. That check found and fixed one bug (a stale hold counter closed a new trade on its entry bar). It cannot prove that TradingView accepts the syntax or that its fills match the assumed rules.

