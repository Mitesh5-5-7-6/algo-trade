"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { describePreMarketCheck } from "@neelkanth/core";
import { api, ApiError } from "@/lib/api-client";
import { describeVerdict, pct } from "@/lib/odds";
import { qk } from "@/lib/query-keys";
import { formatSignedINR } from "@/lib/format";
import { LevelBar, useNow } from "@/components/level-bar";
import {
  age,
  bareSymbol,
  cardCheckpoints,
  cardTime,
  isTestSubject,
  describeBasis,
  describeExit,
  price,
  rupeeLevels,
  signed,
  thetaCoverPoints,
  type CardGreeks,
  type CardLive,
  type GreeksSnapshot,
  type LiveTradeCard,
} from "@/lib/trade-card";

const message = (error: unknown): string =>
  error instanceof ApiError || error instanceof Error
    ? error.message
    : "The request failed.";

/**
 * Signals — today's approved entries as trade cards (operator decision
 * 2026-11-18): what to buy, the buy price, the stop and the target, in
 * premium and in points. The same cards go to Telegram.
 */
export default function SignalsPage() {
  const cards = useQuery({
    queryKey: qk.tradeCards,
    queryFn: api.tradeCards,
    refetchInterval: 5_000,
  });
  // The Phase 14 test subjects trade the index ×1–3 to exercise the pipeline;
  // hidden by default (operator decision 2026-11-27), one click to show.
  const [showSubjects, setShowSubjects] = useState(false);
  const subjects = (cards.data ?? []).filter((c) =>
    isTestSubject(c.strategyId),
  );
  const shown = (cards.data ?? []).filter(
    (c) => showSubjects || !isTestSubject(c.strategyId),
  );

  return (
    <>
      <h1 className="page-title">Signals</h1>
      <p className="hint" style={{ marginBottom: 16 }}>
        Today&apos;s entries that passed the Risk Engine, newest first, and any
        older one still open. Each shows what paper trading did with it, live:
        the price it holds at, the P&amp;L, and how close it is to its stop or
        target. Refreshes every 5 seconds.
      </p>
      <PreMarketPanel />
      {cards.isError && <p className="login-error">{message(cards.error)}</p>}
      {cards.isPending && <p className="hint">Loading today&apos;s signals…</p>}
      {subjects.length > 0 && (
        <p className="hint" style={{ marginBottom: 12 }}>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              setShowSubjects((v) => !v);
            }}
          >
            {showSubjects
              ? `Hide the ${String(subjects.length)} test-subject signals`
              : `Show the ${String(subjects.length)} test-subject signals`}
          </button>{" "}
          The Phase 14 test subjects (ORB, EMA crossover) trade the index
          itself, a few units, to test the system.
        </p>
      )}
      {cards.data !== undefined && shown.length === 0 && (
        <section className="panel">
          <p className="hint">No approved entry yet today.</p>
        </section>
      )}
      <div className="trade-cards">
        {shown.map((card) => (
          <Card key={card.signalId} card={card} />
        ))}
      </div>
    </>
  );
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
/** Whole rupees, signed: "+₹2,232", "−₹2,879". */
const inr = (n: number): string => formatSignedINR(Math.round(n));

/**
 * The morning's pre-market check (PLAN.md 20.11): the operator's
 * pre-market-checklist skill, read from FYERS at 09:13 IST. The same lines
 * the Telegram message carries.
 */
function PreMarketPanel() {
  const check = useQuery({
    queryKey: qk.preMarket,
    queryFn: api.preMarket,
    refetchInterval: 60_000,
  });
  if (check.isError)
    return <p className="hint">Pre-market check: {message(check.error)}</p>;
  const data = check.data;
  if (data === undefined) return null;
  if (data === null)
    return (
      <section className="panel pre-market">
        <p className="panel-title">Pre-market check</p>
        <p className="hint">
          None kept yet: the first runs at 09:13 IST on a trading day.
        </p>
      </section>
    );
  const today =
    data.date === new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);
  const tone =
    data.overall.verdict === "ALIGNED_BULLISH"
      ? "pos"
      : data.overall.verdict === "ALIGNED_BEARISH"
        ? "neg"
        : "";
  const lines = describePreMarketCheck(data);
  const overall = lines.pop();
  return (
    <section className="panel pre-market">
      <p className="panel-title">
        Pre-market check · {data.date} {cardTime(data.at)} IST
        {!today && <span className="hint"> (not today's)</span>}
      </p>
      <ul className="odds-notes">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className={tone}>
        <strong>{overall}</strong>
      </p>
      {data.notes.length > 0 && (
        <p className="hint">Not read: {data.notes.join("; ")}.</p>
      )}
      <p className="hint">
        Signals, not predictions. The gap is the index future's{" "}
        {data.basis === "PRE_OPEN" ? "pre-open price" : "price at the open"}{" "}
        against its own previous close (FYERS has no GIFT Nifty); breadth is the
        index's heavyweights.
      </p>
    </section>
  );
}

function Card({ card }: { card: LiveTradeCard }) {
  const what =
    card.contract === null
      ? bareSymbol(card.underlying)
      : bareSymbol(card.contract);
  const checkpoints = cardCheckpoints(card);
  const rupees = rupeeLevels(card);
  return (
    <section className="panel trade-card">
      <div className="trade-card-head">
        <span className={card.direction === "BULLISH" ? "pos" : "neg"}>
          {card.action}
        </span>{" "}
        <strong className="mono">{what}</strong>
        <span className="hint">
          {" "}
          · {cardTime(card.ts)} · {card.strategyName}
        </span>
      </div>
      {card.live !== undefined && (
        <Live live={card.live} suggested={card.basis === "INDEX_SUGGESTED"} />
      )}
      <table className="data odds-table">
        <tbody>
          <tr>
            <td>{card.action === "BUY" ? "Buy price" : "Sell price"}</td>
            <td className="num mono">{price(card.entry)}</td>
          </tr>
          <tr>
            <td>Stop-loss</td>
            <td className="num mono">
              {price(card.stopLoss)}
              {card.stopPoints !== null &&
                ` (${price(card.stopPoints)}\u00a0pts)`}
            </td>
          </tr>
          <tr>
            <td>Target</td>
            <td className="num mono">
              {price(card.target)}
              {card.targetPoints !== null &&
                ` (${price(card.targetPoints)}\u00a0pts)`}
            </td>
          </tr>
          {checkpoints !== null && (
            <tr>
              <td>T1 · T2 · T3 (final)</td>
              <td className="num mono">
                {price(round2(checkpoints.t1))} ·{" "}
                {price(round2(checkpoints.t2))} ·{" "}
                {price(round2(checkpoints.t3))}
                {checkpoints.on !== card.contract && (
                  <div className="hint">
                    {bareSymbol(checkpoints.on)} levels
                  </div>
                )}
                {checkpoints.rebound && (
                  <div className="hint">
                    Rebound trade (near pivot support or resistance): the target
                    is T1
                  </div>
                )}
                {checkpoints.stopPastT1 ? (
                  <div className="pos">T2 reached: stop moved above T1</div>
                ) : (
                  checkpoints.stopAtEntry && (
                    <div className="pos">
                      T1 reached: stop moved above the buy price
                    </div>
                  )
                )}
              </td>
            </tr>
          )}
          {checkpoints?.sl1 != null && checkpoints.sl2 !== null && (
            <tr>
              <td>SL1 · SL2 · stop</td>
              <td className="num mono">
                {price(round2(checkpoints.sl1))} ·{" "}
                {price(round2(checkpoints.sl2))} ·{" "}
                {price(round2(checkpoints.stop ?? 0))}
              </td>
            </tr>
          )}
          {rupees !== null && (
            <tr>
              <td>
                In rupees
                <div className="hint">
                  {rupees.basis === "POSITION"
                    ? `your ${String(rupees.units)} units`
                    : `1 lot (${String(rupees.units)})`}
                </div>
              </td>
              <td className="num mono">
                T1 {inr(rupees.t1)} · T2 {inr(rupees.t2)} · T3 {inr(rupees.t3)}
                {rupees.stop !== null && (
                  <div className={rupees.stop < 0 ? "neg" : "pos"}>
                    {rupees.sl1 !== null && rupees.sl2 !== null
                      ? `SL1 ${inr(rupees.sl1)} · SL2 ${inr(rupees.sl2)} · stop ${inr(rupees.stop)}`
                      : `stop ${inr(rupees.stop)}`}
                  </div>
                )}
                <div className="hint">
                  before charges
                  {rupees.estimated &&
                    "; estimated from the index levels at an assumed delta"}
                </div>
              </td>
            </tr>
          )}
          <tr>
            <td>Reward : risk</td>
            <td className="num mono">
              {card.rewardRisk === null ? "—" : `${price(card.rewardRisk)} : 1`}
            </td>
          </tr>
          {card.lotSize !== null && (
            <tr>
              <td>Lot size</td>
              <td className="num mono">{card.lotSize}</td>
            </tr>
          )}
          {card.index !== null && (
            <tr>
              <td>{bareSymbol(card.underlying)} levels</td>
              <td className="num mono">
                {price(card.index.entry)} ·{" "}
                {`SL\u00a0${price(card.index.stopLoss)}`} ·{" "}
                {`target\u00a0${price(card.index.target)}`}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {card.greeks !== undefined && (
        <GreeksBlock card={card} greeks={card.greeks} />
      )}
      <Odds card={card} />
      {checkpoints !== null && (
        <p className="hint">
          One buy, one exit. At T1 and T2 the chance of reaching the next level
          is checked: below 40% everything is sold there; otherwise it holds and
          the stop moves a little above the level left behind (the buy price,
          then T1). At SL1 and SL2 the chance of a bounce is checked: below 40%
          it exits early, for a smaller loss.
        </p>
      )}
      <p className="hint">{card.reason}</p>
      <p className="hint">{describeBasis(card)}.</p>
      {card.note !== null && <p className="hint">{card.note}.</p>}
    </section>
  );
}

/**
 * The option's Greeks at the buy and now (PLAN.md 14.29, operator decision
 * 2026-11-30): the "now" column is worked out on every refresh from the
 * index's and the contract's latest prices, so it follows the market.
 */
function GreeksBlock({
  card,
  greeks,
}: {
  card: LiveTradeCard;
  greeks: CardGreeks;
}) {
  const { atBuy, now, move } = greeks;
  if (atBuy === null && now === null)
    return greeks.note === null ? null : (
      <p className="hint">Greeks: {greeks.note}.</p>
    );
  const index = bareSymbol(card.underlying).replace(/50-INDEX$|-INDEX$/, "");
  const rows: Array<[string, (g: GreeksSnapshot) => string]> = [
    [index, (g) => price(round2(g.spot))],
    ["Premium", (g) => price(round2(g.premium))],
    ["IV", (g) => `${g.iv.toFixed(1)}%`],
    ["Delta", (g) => g.delta.toFixed(2)],
    ["Gamma", (g) => g.gamma.toFixed(4)],
    ["Theta / day", (g) => signed(g.thetaPerDay, 1)],
    ["Vega", (g) => g.vega.toFixed(1)],
    ["Days to expiry", (g) => g.daysToExpiry.toFixed(1)],
  ];
  const latest = now ?? atBuy;
  const cover =
    latest === null ? null : thetaCoverPoints(latest.thetaPerDay, latest.delta);
  const way = card.direction === "BULLISH" ? "up" : "down";
  return (
    <>
      <table className="data odds-table greeks-table">
        <thead>
          <tr>
            <th>Greeks</th>
            <th className="num">
              At buy{atBuy !== null && ` ${cardTime(atBuy.at)}`}
            </th>
            <th className="num">Now</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, show]) => (
            <tr key={label}>
              <td>{label}</td>
              <td className="num mono">{atBuy === null ? "—" : show(atBuy)}</td>
              <td className="num mono">{now === null ? "—" : show(now)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {move !== null && (
        <p className="hint greeks-move">
          Since the buy the premium is{" "}
          <strong className={tone(move.total)}>{signed(move.total)}</strong>:{" "}
          {index} move{" "}
          <span className={tone(move.index)}>{signed(move.index)}</span>
          {" · "}time{" "}
          <span className={tone(move.time)}>{signed(move.time)}</span>
          {" · "}IV{" "}
          <span className={tone(move.volatility)}>
            {signed(move.volatility)}
          </span>
        </p>
      )}
      {latest !== null && (
        <p className="hint">
          Time decay: {signed(latest.thetaPerDay, 1)} a day
          {card.lotSize !== null &&
            ` (${formatSignedINR(latest.thetaPerDay * card.lotSize)} a lot)`}
          {cover !== null &&
            `; ${index} must move about ${String(Math.round(cover))} points ${way} a day just to cover it`}
          .
        </p>
      )}
      <p className="hint">
        Delta: premium change for a 1-point {index} move. Gamma: how fast delta
        changes. Theta: lost each day to time. Vega: change for a 1-point move
        in IV. IV is read back from the premium.
        {greeks.note !== null && ` ${capitalise(greeks.note)}.`}
      </p>
    </>
  );
}

const tone = (n: number): string => (n > 0 ? "pos" : n < 0 ? "neg" : "");
const capitalise = (s: string): string =>
  s.charAt(0).toUpperCase() + s.slice(1);

/** The Time Machine's odds for the card's plan, as the research service gave them. */
function Odds({ card }: { card: LiveTradeCard }) {
  const odds = card.odds;
  if (odds === undefined) return <p className="hint">Time Machine: asking…</p>;
  if (odds.status !== "OK")
    return (
      <p className="hint">
        Time Machine {odds.status === "NOT_RUN" ? "not run" : "unavailable"}:{" "}
        {odds.reason}.
      </p>
    );
  const tone = describeVerdict(odds.verdict ?? "").tone;
  return (
    <>
      <p className={`odds-verdict ${tone}`} style={{ marginTop: 8 }}>
        Time Machine: {describeVerdict(odds.verdict ?? "").label}
      </p>
      <table className="data odds-table">
        <tbody>
          <tr>
            <td>Target first / stop first / neither</td>
            <td className="num mono">
              {pct(odds.targetFirst)} / {pct(odds.stopFirst)} /{" "}
              {pct(odds.neither)}
            </td>
          </tr>
          <tr>
            <td>Break-even share</td>
            <td className="num mono">{pct(odds.breakEven)}</td>
          </tr>
          <tr>
            <td>Replays</td>
            <td className="num mono">
              {(odds.replays ?? 0).toLocaleString("en-IN")} of{" "}
              {odds.sessions ?? 0} sessions
            </td>
          </tr>
          {odds.history !== null && (
            <tr>
              <td>{odds.history.rule} over real history</td>
              <td className="num mono">
                {odds.history.fired} trades,{" "}
                {odds.history.averageR === null
                  ? "—"
                  : `${odds.history.averageR.toFixed(2)}R`}{" "}
                — {describeVerdict(odds.history.verdict).label}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {odds.plan?.estimated === true && (
        <p className="hint">
          Asked on the index: {odds.plan.side} {price(odds.plan.entry)}, SL{" "}
          {price(odds.plan.stop)}, target {price(odds.plan.target)} —{" "}
          {odds.reason}.
        </p>
      )}
    </>
  );
}

/** What paper trading did with this card, live (2026-11-20). */
function Live({ live, suggested }: { live: CardLive; suggested: boolean }) {
  const now = useNow();
  if (live.state === "NOT_FILLED")
    return (
      <div className="live-block">
        <span className="chip chip-muted">Not filled</span>
      </div>
    );
  if (live.state === "CLOSED") {
    const tone =
      live.exitReason === "TAKE_PROFIT"
        ? "chip-pos"
        : live.exitReason === "STOP_LOSS"
          ? "chip-neg"
          : "chip-muted";
    return (
      <div className="live-block">
        <span className={`chip ${tone}`}>{describeExit(live.exitReason)}</span>
        <span className="mono"> at {price(live.exitPrice)}</span>
        {live.netPnl !== null && (
          <span className={`mono live-pnl ${live.netPnl < 0 ? "neg" : "pos"}`}>
            {formatSignedINR(live.netPnl)}
          </span>
        )}
        {live.exitTime !== null && (
          <span className="hint"> · {cardTime(live.exitTime)}</span>
        )}
      </div>
    );
  }
  const pnl = live.unrealizedPnl;
  return (
    <div className="live-block">
      <div>
        <span className={`chip ${live.stale ? "chip-neg" : "chip-live"}`}>
          {live.stale ? "⚠ No live price" : "● Open"}
        </span>
        <span className="mono live-price"> {price(live.ltp)}</span>
        <span className={`price-age ${live.stale ? "neg" : "hint"}`}>
          {" "}
          {age(live.ltpAt, now)}
        </span>
        {pnl !== null && (
          <span
            className={`mono live-pnl ${pnl < 0 ? "neg" : pnl > 0 ? "pos" : ""}`}
          >
            {formatSignedINR(pnl)}
          </span>
        )}
      </div>
      <LevelBar
        stop={live.stopLoss}
        entry={live.avgEntryPrice}
        target={live.target}
        ltp={live.ltp}
      />
      <p className="hint">
        Holding {bareSymbol(live.symbol)} × {live.qty} at{" "}
        {price(live.avgEntryPrice)}.
        {suggested &&
          " Paper trading holds the index itself; the option above is the suggestion, and its premium stop and target are estimates — the position closes on the index levels."}
        {live.stale &&
          " No price has arrived for this contract for over two minutes, so its stop and target cannot be judged until one does."}
      </p>
    </div>
  );
}
