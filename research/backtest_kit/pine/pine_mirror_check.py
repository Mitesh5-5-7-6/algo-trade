"""Bar-by-bar mirror of the two Pine scripts. It checks the LOGIC of the Pine port when TradingView cannot be used.

How it works
  * Each function below follows the Pine source statement by statement (same state variables, same order of steps).
  * A tiny broker copies what TradingView's strategy engine does for these scripts:
      - an entry order is filled at the NEXT bar's open;
      - the stop / limit orders of strategy.exit are live from the entry bar on;
      - if the stop and the target are both inside one bar, "open closer to the high" means open->high->low->close,
        otherwise open->low->high->close (the broker emulator rule);
      - a gap through a stop or target fills at the open;
      - strategy.close_all(immediately = true) fills at the close of the current bar.
  * The trades are then compared with the vectorised Python backtest run with the same fill rule (intrabar = "tv_path").

This does NOT prove that the Pine code compiles in TradingView. It only shows that, if TradingView behaves as described
above, the Pine rules produce the same trades as the Python rules.

usage:  cd pine ; python3 pine_mirror_check.py            (all four 1h datasets, all four rules)
        python3 pine_mirror_check.py NIFTY_1h             (one dataset)
"""
import argparse
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "src"))
sys.path.insert(0, HERE)

import numpy as np
import pandas as pd

import ref_tv_path as ref
from common import DATA, START
from engine import load_csv


# ------------------------------------------------------------------------------------------------ broker
class Broker:
    def __init__(self, skip_at_fill=False, min_risk_atr=0.5):
        self.pos = 0
        self.pending = None
        self.cur = None
        self.closed = []
        self.skip_at_fill = skip_at_fill        # True = the vectorised Python rule: a trade whose real fill breaks the gap rules is never taken
        self.min_risk_atr = min_risk_atr

    def process_bar(self, i, o, h, l):
        """what the emulator does on bar i BEFORE the script sees the bar close"""
        if self.pending is not None:
            p, self.pending = self.pending, None
            if self.pos == 0 and self.skip_at_fill:
                ok = (p["stop"] < o < p["tgt"]) if p["side"] > 0 else (p["tgt"] < o < p["stop"])
                if not ok or abs(o - p["stop"]) < self.min_risk_atr * p["atr"]:
                    p = None
            if self.pos == 0 and p is not None:
                self.pos = p["side"]
                self.cur = dict(side=p["side"], ebar=i, entry=o, stop=p["stop"], tgt=p["tgt"], sbar=p["sbar"], atr=p["atr"])
        if self.pos != 0:
            self._exits(i, o, h, l)

    def _exit(self, i, px, why):
        self.cur.update(xbar=i, exit=px, why=why)
        self.closed.append(self.cur)
        self.pos, self.cur = 0, None

    def _exits(self, i, o, h, l):
        t = self.cur
        s, stop, tgt = t["side"], t["stop"], t["tgt"]
        if s > 0:                                   # gap through a level fills at the open
            if o <= stop:
                return self._exit(i, o, "stop")
            if o >= tgt:
                return self._exit(i, o, "target")
        else:
            if o >= stop:
                return self._exit(i, o, "stop")
            if o <= tgt:
                return self._exit(i, o, "target")
        pts = [o, h, l] if (h - o) < (o - l) else [o, l, h]          # the rest of the bar (to the close) cannot cross a new level
        for a, b in zip(pts[:-1], pts[1:]):
            lo_, hi_ = min(a, b), max(a, b)
            hits = sorted((abs(lv - a), nm, lv) for nm, lv in (("stop", stop), ("target", tgt)) if lo_ <= lv <= hi_)
            if hits:
                return self._exit(i, hits[0][2], hits[0][1])

    def close_all(self, i, c):                      # strategy.close_all(immediately = true)
        if self.pos != 0:
            self._exit(i, c, "time")

    def entry(self, side, stop, tgt, sbar, atr):    # strategy.entry + strategy.exit (stop and limit)
        self.pending = dict(side=side, stop=stop, tgt=tgt, sbar=sbar, atr=atr)


def match_plans(B, plans, min_risk_atr=0.5):
    """the stats loop of the Pine scripts: match each closed trade to its plan by entry bar - 1, apply the gap rules"""
    out, skipped, ptr = [], 0, 0
    for t in B.closed:
        eb = t["ebar"]
        while ptr < len(plans) and plans[ptr]["sbar"] < eb - 1:
            ptr += 1
        if not (ptr < len(plans) and plans[ptr]["sbar"] == eb - 1):
            continue
        p = plans[ptr]
        ep, xp, long_ = t["entry"], t["exit"], t["side"] > 0
        risk = abs(ep - p["stop"])
        ok = (p["stop"] < ep < p["tgt"]) if long_ else (p["tgt"] < ep < p["stop"])
        if ok and risk >= min_risk_atr * p["atr"]:
            out.append(dict(ebar=eb, xbar=t["xbar"], side=t["side"], entry=ep, exit=xp, why=t["why"],
                            g=(1.0 if long_ else -1.0) * (xp - ep) / risk, risk_pct=risk / ep))
        else:
            skipped += 1
    return out, skipped


# ------------------------------------------------------------------------------------------------ golden cross
def gc_mirror(df, end_ts=None, skip_at_fill=False, fastLen=10, slowLen=30, atrLen=14, stopAtr=1.5, rrTarget=2.0, maxPerDay=6, minRiskAtr=0.5):
    o, h, l, c = (df[x].to_numpy() for x in ("Open", "High", "Low", "Close"))
    n = len(df)
    day = df.index.normalize().asi8
    day_last = np.r_[day[1:] != day[:-1], False]        # Pine: session.islastbar or the day changes with the next bar
    day_first = np.r_[True, day[1:] != day[:-1]]        # Pine: timeframe.change("D")
    n_win = n if end_ts is None else int(df.index.searchsorted(end_ts, side="left"))   # Pine: inWin = time < endT
    B = Broker(skip_at_fill)
    plans = []
    atrV = prevC = eF = eS = None
    tradesToday = 0
    for i in range(n):
        B.process_bar(i, o[i], h[i], l[i])
        if i >= n_win:                               # outside the window nothing but the day-end exit is active
            if day_last[i] and B.pos != 0:
                B.close_all(i, c[i])
            continue
        wIdx = i
        trV = h[i] - l[i] if prevC is None else max(h[i] - l[i], abs(h[i] - prevC), abs(l[i] - prevC))
        atrV = trV if atrV is None else atrV + (trV - atrV) / atrLen
        prevC = c[i]
        pF, pS = eF, eS
        eF = c[i] if eF is None else eF + (c[i] - eF) * 2.0 / (fastLen + 1)
        eS = c[i] if eS is None else eS + (c[i] - eS) * 2.0 / (slowLen + 1)
        crossUp = pF is not None and eF > eS and pF <= pS          # ta.crossover(eF, eS)
        crossDn = pF is not None and eF < eS and pF >= pS          # ta.crossunder(eF, eS)
        atrReady = wIdx >= atrLen - 1
        warm = wIdx >= max(slowLen, atrLen) + 50
        dayEnd = bool(day_last[i])
        if day_first[i]:
            tradesToday = 0
        stopDist = stopAtr * atrV
        flat = B.pos == 0
        canOpen = atrReady and warm and flat and (not dayEnd) and tradesToday < maxPerDay and stopDist >= minRiskAtr * atrV
        goLong, goShort = canOpen and crossUp, canOpen and crossDn
        if goLong or goShort:
            sgn = 1.0 if goLong else -1.0
            stopPx, tgtPx = c[i] - sgn * stopDist, c[i] + sgn * rrTarget * stopDist
            B.entry(int(sgn), stopPx, tgtPx, i, atrV)
            tradesToday += 1
            plans.append(dict(sbar=i, stop=stopPx, tgt=tgtPx, atr=atrV))
        if dayEnd and B.pos != 0:
            B.close_all(i, c[i])
    return match_plans(B, plans, minRiskAtr), B


# ------------------------------------------------------------------------------------------------ support / resistance
def sr_mirror(df, end_ts=None, skip_at_fill=False, entryMode="Retest", tgtMode="Next zone", fixedRR=2.0, minRR=2.0, atrLen=14, zzK=4.0, zoneW=0.4,
              minTouch=2, brkBuf=0.25, retTol=0.25, retWin=12, stopBuf=0.25, chaseBuf=0.5, maxHold=48, lookback=1500,
              minRiskAtr=0.5):
    o, h, l, c = (df[x].to_numpy() for x in ("Open", "High", "Low", "Close"))
    n = len(df)
    n_win = n if end_ts is None else int(df.index.searchsorted(end_ts, side="left"))   # Pine: inWin = time < endT
    B = Broker(skip_at_fill)
    plans = []
    atrV = prevC = None
    zTrend = 0
    hiI = hiP = loI = loP = candI = candP = None
    pivCount = 0
    zLv, zTc, zVs, zLa = [], [], [], []
    evLv, evDir, evExp = [], [], []
    chase = entryMode == "Chase the break"
    for i in range(n):
        B.process_bar(i, o[i], h[i], l[i])
        if i >= n_win:                               # outside the window only the max-hold exit is active
            if B.pos != 0 and i - B.cur["ebar"] + 1 >= maxHold:
                B.close_all(i, c[i])
            continue
        wIdx = i
        trV = h[i] - l[i] if prevC is None else max(h[i] - l[i], abs(h[i] - prevC), abs(l[i] - prevC))
        atrV = trV if atrV is None else atrV + (trV - atrV) / atrLen
        prevC = c[i]
        atrReady = wIdx >= atrLen - 1
        # 1) causal ZigZag
        pivNew, pivPrice = False, None
        if atrReady:
            thr = zzK * atrV
            if zTrend == 0:
                if hiI is None:
                    hiI, hiP, loI, loP = wIdx, h[i], wIdx, l[i]
                else:
                    if h[i] > hiP:
                        hiI, hiP = wIdx, h[i]
                    if l[i] < loP:
                        loI, loP = wIdx, l[i]
                if hiP - loP >= thr:
                    pivNew = True
                    if loI < hiI:
                        pivPrice, zTrend, candI, candP = loP, 1, hiI, hiP
                    else:
                        pivPrice, zTrend, candI, candP = hiP, -1, loI, loP
            elif zTrend == 1:
                if h[i] > candP:
                    candI, candP = wIdx, h[i]
                elif candP - l[i] >= thr:
                    pivNew, pivPrice, zTrend, candI, candP = True, candP, -1, wIdx, l[i]
            else:
                if l[i] < candP:
                    candI, candP = wIdx, l[i]
                elif h[i] - candP >= thr:
                    pivNew, pivPrice, zTrend, candI, candP = True, candP, 1, wIdx, h[i]
        # 2) zones from pivots
        if pivNew:
            pivCount += 1
            wZone = zoneW * atrV
            placed = False
            for j in range(len(zLv)):
                if not placed and abs(zLv[j] - pivPrice) <= wZone:
                    tcj = zTc[j]
                    zLv[j] = (zLv[j] * tcj + pivPrice) / (tcj + 1)
                    zTc[j] = tcj + 1
                    zLa[j] = wIdx
                    if tcj + 1 == minTouch and zVs[j] > wIdx:
                        zVs[j] = wIdx
                    placed = True
            if not placed:
                zLv.append(pivPrice); zTc.append(1); zLa.append(wIdx); zVs.append(wIdx if minTouch <= 1 else 1000000000)
        # 3) max-hold exit
        closingNow = False
        if B.pos != 0 and i - B.cur["ebar"] + 1 >= maxHold:      # bars held, the entry bar counts as bar 1
            B.close_all(i, c[i])
            closingNow = True
        # 4) retest events and breaks -> trade idea
        iSide, iStop, iTgt = 0, None, None
        nZ = len(zLv)
        if atrReady and wIdx >= 1 and nZ > 0:
            vOkL = [zVs[j] < wIdx and (wIdx - zLa[j]) < lookback for j in range(nZ)]
            nEv = len(evLv)
            wr = 0
            for e in range(nEv):
                Lz, dEv, exE = evLv[e], evDir[e], evExp[e]
                keepE = True
                if wIdx > exE:
                    keepE = False
                elif dEv > 0:
                    if c[i] < Lz - brkBuf * atrV:
                        keepE = False
                    else:
                        rng = h[i] - l[i]
                        touched = l[i] <= Lz + retTol * atrV
                        reject = c[i] > o[i] and c[i] > Lz and rng > 0 and (c[i] - l[i]) >= 0.6 * rng
                        if touched and reject:
                            keepE = False
                            if iSide == 0:
                                stp = min(l[i], Lz) - stopBuf * atrV
                                rsk = c[i] - stp
                                tg = None
                                if tgtMode == "Fixed R":
                                    tg = c[i] + fixedRR * rsk
                                else:
                                    for j in range(nZ):
                                        if vOkL[j] and zLv[j] > c[i] + 0.5 * atrV:
                                            tg = zLv[j] if tg is None else min(tg, zLv[j])
                                if rsk > 0 and tg is not None and tg > c[i] and (tg - c[i]) / rsk >= minRR - 1e-9:
                                    iSide, iStop, iTgt = 1, stp, tg
                else:
                    if c[i] > Lz + brkBuf * atrV:
                        keepE = False
                    else:
                        rng = h[i] - l[i]
                        touched = h[i] >= Lz - retTol * atrV
                        reject = c[i] < o[i] and c[i] < Lz and rng > 0 and (h[i] - c[i]) >= 0.6 * rng
                        if touched and reject:
                            keepE = False
                            if iSide == 0:
                                stp = max(h[i], Lz) + stopBuf * atrV
                                rsk = stp - c[i]
                                tg = None
                                if tgtMode == "Fixed R":
                                    tg = c[i] - fixedRR * rsk
                                else:
                                    for j in range(nZ):
                                        if vOkL[j] and zLv[j] < c[i] - 0.5 * atrV:
                                            tg = zLv[j] if tg is None else max(tg, zLv[j])
                                if rsk > 0 and tg is not None and tg < c[i] and (c[i] - tg) / rsk >= minRR - 1e-9:
                                    iSide, iStop, iTgt = -1, stp, tg
                if keepE:
                    evLv[wr], evDir[wr], evExp[wr] = Lz, dEv, exE
                    wr += 1
            del evLv[wr:], evDir[wr:], evExp[wr:]
            # new breaks
            cPrev = c[i - 1]
            for j in range(nZ):
                Lj = zLv[j]
                if vOkL[j] and cPrev <= Lj + brkBuf * atrV and c[i] > Lj + brkBuf * atrV:
                    if chase:
                        if iSide == 0:
                            stp = Lj - chaseBuf * atrV
                            rsk = c[i] - stp
                            if rsk > 0:
                                iSide, iStop, iTgt = 1, stp, c[i] + fixedRR * rsk
                        break
                    else:
                        evLv.append(Lj); evDir.append(1); evExp.append(wIdx + retWin)
            for j in range(nZ):
                Lj = zLv[j]
                if vOkL[j] and cPrev >= Lj - brkBuf * atrV and c[i] < Lj - brkBuf * atrV:
                    if chase:
                        if iSide == 0:
                            stp = Lj + chaseBuf * atrV
                            rsk = stp - c[i]
                            if rsk > 0:
                                iSide, iStop, iTgt = -1, stp, c[i] - fixedRR * rsk
                        break
                    else:
                        evLv.append(Lj); evDir.append(-1); evExp.append(wIdx + retWin)
        # 5) orders
        if iSide != 0 and (B.pos == 0 or closingNow):
            B.entry(iSide, iStop, iTgt, i, atrV)
            plans.append(dict(sbar=i, stop=iStop, tgt=iTgt, atr=atrV))
    return match_plans(B, plans, minRiskAtr), B


# ------------------------------------------------------------------------------------------------ compare
def to_frame(tr_list, idx):
    d = pd.DataFrame(tr_list)
    if not len(d):
        return pd.DataFrame(columns=["entry_time", "side", "entry", "exit", "why", "g", "risk_pct"])
    d["entry_time"] = idx[d.ebar.to_numpy()]
    return d


def compare(py, mir):
    """py: trades of the vectorised Python backtest, mir: trades of the Pine mirror (both with entry_time, side, entry, exit)"""
    a = {(pd.Timestamp(t), int(s)): (e, x) for t, s, e, x in zip(py.entry_time, py.side, py.entry, py.exit)} if len(py) else {}
    b = {(pd.Timestamp(t), int(s)): (e, x) for t, s, e, x in zip(mir.entry_time, mir.side, mir.entry, mir.exit)} if len(mir) else {}
    both = set(a) & set(b)
    same = sum(1 for k in both if abs(a[k][0] - b[k][0]) < 1e-6 * a[k][0] and abs(a[k][1] - b[k][1]) < 1e-6 * a[k][1])
    return dict(n_py=len(a), n_pine=len(b), same_trade=same, same_entry_other_exit=len(both) - same,
                only_py=len(set(a) - set(b)), only_pine=len(set(b) - set(a)))


def metrics_from(g, risk_pct, low, ret):
    g, rp = np.asarray(g, float), np.asarray(risk_pct, float)
    if not len(g):
        return dict(n=0)
    return dict(n=len(g), avg_R_gross=g.mean(), avg_R_low=(g - 2 * low / rp).mean(), avg_R_retail=(g - 2 * ret / rp).mean())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dataset", nargs="?", default=None)
    ap.add_argument("--start", default=START)
    ap.add_argument("--end", default="2026-12-02")
    args = ap.parse_args()
    end_ts = pd.Timestamp(args.end, tz="UTC")
    rows = []
    for name, cfg in ref.SYMS.items():
        if args.dataset and name != args.dataset:
            continue
        df = load_csv(f"{DATA}/{cfg['file']}", start=args.start)
        idx, last = df.index, df.index[-1]
        jobs = {
            "GoldenCross": (lambda d, **k: gc_mirror(d, **k), lambda d: ref.golden(d, "tv_path")),
            "SR_next_zone": (lambda d, **k: sr_mirror(d, **k), lambda d: ref.sr(d, "tv_path", "SR_next_zone")),
            "SR_fixed2R": (lambda d, **k: sr_mirror(d, tgtMode="Fixed R", fixedRR=2.0, **k), lambda d: ref.sr(d, "tv_path", "SR_fixed2R")),
            "SR_chase": (lambda d, **k: sr_mirror(d, entryMode="Chase the break", fixedRR=2.0, **k), lambda d: ref.sr(d, "tv_path", "SR_chase")),
        }
        for rule, (fm, fp) in jobs.items():
            py = ref.in_window(fp(df), end_ts, last)
            pm = ref.summarize(py, cfg["low"], cfg["ret"]) if len(py) else dict(n=0)
            for mode, skip in (("Pine as written", False), ("Pine + Python skip-at-fill", True)):
                (kept, skipped), B = fm(df, end_ts=end_ts, skip_at_fill=skip)
                mir = to_frame(kept, idx)
                mm = metrics_from(mir.g if len(mir) else [], mir.risk_pct if len(mir) else [], cfg["low"], cfg["ret"])
                rows.append(dict(dataset=name, rule=rule, mode=mode, **compare(py, mir), taken_but_excluded=skipped,
                                 open_at_end=int(B.pos != 0), avgR_py=pm.get("avg_R_gross"), avgR_pine=mm.get("avg_R_gross"),
                                 retail_py=pm.get("avg_R_retail"), retail_pine=mm.get("avg_R_retail")))
            print(name, rule, "done", flush=True)
    res = pd.DataFrame(rows)
    res.to_csv(os.path.join(HERE, "pine_mirror_vs_python.csv"), index=False)
    pd.set_option("display.width", 260)
    pd.set_option("display.max_columns", 30)
    print(res.round(3).to_string(index=False))


if __name__ == "__main__":
    main()
