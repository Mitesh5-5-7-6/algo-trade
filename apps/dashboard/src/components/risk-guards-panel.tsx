"use client";

import { useQuery } from "@tanstack/react-query";
import type { Expectancy } from "@neelkanth/core";
import { api } from "@/lib/api-client";
import { qk } from "@/lib/query-keys";
import { formatINR, formatPct, formatSignedINR } from "@/lib/format";
import { edgeVerdict, guardTone, type GuardState } from "@/lib/risk-guards";

const TONE_COLOR = {
  bad: "var(--red)",
  warn: "var(--amber)",
  ok: "var(--text-primary)",
  good: "var(--green)",
  muted: "var(--text-muted)",
} as const;

function guardValue(g: GuardState): string {
  return g.id === "lossStreak"
    ? `${String(g.value)} of ${String(g.limit)}`
    : `${formatINR(g.value)} of ${formatINR(g.limit)}`;
}

function ExpectancyRow(props: {
  name: string;
  e: Expectancy;
  strong?: boolean;
}) {
  const { e } = props;
  const verdict = edgeVerdict(e);
  const r = (x: number | null, digits = 2) =>
    x === null ? "—" : x.toFixed(digits);
  return (
    <tr>
      <td
        style={{
          color: "var(--text-primary)",
          fontWeight: props.strong === true ? 700 : 600,
        }}
      >
        {props.name}
      </td>
      <td className="num">{e.trades}</td>
      <td className="num">{formatPct(e.winRate)}</td>
      <td className="num pos">{formatINR(e.avgWin)}</td>
      <td className="num neg">{formatINR(e.avgLoss)}</td>
      <td className="num">{r(e.payoff)}</td>
      <td
        className={`num ${e.expectancyR !== null && e.expectancyR < 0 ? "neg" : ""}`}
      >
        {r(e.expectancyR)}
      </td>
      <td className={`num ${e.perTrade < 0 ? "neg" : "pos"}`}>
        {formatSignedINR(e.perTrade)}
      </td>
      <td className="num">
        {e.breakEvenWinRate === null ? "—" : formatPct(e.breakEvenWinRate)}
      </td>
      <td className="num">
        {e.currentLosingStreak} / {e.longestLosingStreak}
      </td>
      <td className="num neg">{formatINR(e.maxDrawdown)}</td>
      <td style={{ color: TONE_COLOR[verdict.tone] }}>{verdict.text}</td>
    </tr>
  );
}

/**
 * Skill 4's guards and expectancy (PLAN.md 14.42): where today's and this
 * week's losses stand against the limits that stop new entries, the most the
 * next entry may lose at its stop, and whether each strategy's record could
 * pay at all. Exits are never blocked by any of it.
 */
export function RiskGuardsPanel(props: { strategyNames: Map<string, string> }) {
  const report = useQuery({
    queryKey: qk.riskGuards,
    queryFn: () => api.riskGuards(),
    refetchInterval: 60_000,
  });

  if (report.data === undefined)
    return (
      <div className="panel" style={{ marginBottom: 16 }}>
        <p className="panel-title">Loss guards</p>
        <p className="panel-subtitle">
          {report.isError ? "Could not load the loss guards." : "Loading…"}
        </p>
      </div>
    );

  const r = report.data;
  const tripped = r.guards.filter((g) => g.tripped);
  return (
    <>
      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-heading">
          <div>
            <p className="panel-title">Loss guards</p>
            <p className="panel-subtitle">
              {tripped.length === 0
                ? "New entries allowed. Exits are never blocked."
                : `New entries stopped: ${tripped.map((g) => g.effect).join("; ")}. Exits are never blocked.`}
            </p>
          </div>
        </div>
        <div className="cards" style={{ marginBottom: 8 }}>
          {r.guards.map((g) => (
            <div key={g.id}>
              <p className="panel-subtitle">{g.label}</p>
              <span
                className="kpi-value mono"
                style={{ color: TONE_COLOR[guardTone(g)] }}
              >
                {guardValue(g)}
              </span>
              <p className="panel-subtitle">
                {g.tripped ? "tripped — " : "at the limit: "}
                {g.effect}
              </p>
            </div>
          ))}
        </div>
        <p className="panel-subtitle">
          The next entry may lose at most{" "}
          <strong className="mono">{formatINR(r.riskPerTrade.heldTo)}</strong>{" "}
          at its stop: F&O risk per trade is set to{" "}
          {formatPct(r.riskPerTrade.fnoPct / 100)} of {formatINR(r.capital)} (
          {formatINR(r.riskPerTrade.fnoBudget)}), held to the{" "}
          {formatINR(r.lossRoom)} the day&apos;s and week&apos;s limits have
          left.
        </p>
      </div>

      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-heading">
          <div>
            <p className="panel-title">Expectancy · last {r.windowDays} days</p>
            <p className="panel-subtitle">
              E = win rate × R − loss rate, in R a trade; R = average win ÷
              average loss; break-even win rate = 1 ÷ (1 + R). After charges.
            </p>
          </div>
        </div>
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>Strategy</th>
                <th className="num">Trades</th>
                <th className="num">Win rate</th>
                <th className="num">Avg win</th>
                <th className="num">Avg loss</th>
                <th className="num">R</th>
                <th className="num">E (R)</th>
                <th className="num">Per trade</th>
                <th className="num">Break-even</th>
                <th className="num">Losing run now / worst</th>
                <th className="num">Worst drawdown</th>
                <th>Verdict</th>
              </tr>
            </thead>
            <tbody>
              {r.strategies.length === 0 ? (
                <tr>
                  <td className="empty-table" colSpan={12}>
                    No closed trades in the last {r.windowDays} days.
                  </td>
                </tr>
              ) : (
                <>
                  {r.strategies.map((s) => (
                    <ExpectancyRow
                      key={s.strategyId}
                      name={
                        props.strategyNames.get(s.strategyId) ?? s.strategyId
                      }
                      e={s}
                    />
                  ))}
                  <ExpectancyRow name="All strategies" e={r.overall} strong />
                </>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
