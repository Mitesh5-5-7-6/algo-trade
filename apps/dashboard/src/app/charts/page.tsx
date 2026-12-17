"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Socket } from "socket.io-client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LiveChart, type TradeLevel } from "@/components/live-chart";
import { PredictionPanel } from "@/components/prediction-panel";
import { StraddlePanel } from "@/components/straddle-panel";
import { api, ApiError } from "@/lib/api-client";
import {
  CHART_GROUPS,
  familyLabel,
  optionToChart,
  verdictsFor,
} from "@/lib/chart";
import { useDashboardData } from "@/lib/live";
import { qk } from "@/lib/query-keys";
import { createSocket } from "@/lib/socket";
import {
  bareSymbol,
  cardCheckpoints,
  type LiveTradeCard,
} from "@/lib/trade-card";

const NIFTY = "NSE:NIFTY50-INDEX";
const BANKNIFTY = "NSE:NIFTYBANK-INDEX";

const message = (error: unknown): string =>
  error instanceof ApiError || error instanceof Error
    ? error.message
    : "The request failed.";

/**
 * Charts (PLAN.md 14.36, operator request 2026-12-01): NIFTY, BANK NIFTY and
 * the option bought, live. The levels, lines, areas and patterns are the ones
 * tested in 14.35 — each group switched on shows what that test found.
 */
export default function ChartsPage() {
  const [on, setOn] = useState<ReadonlySet<string>>(
    () => new Set(CHART_GROUPS.filter((g) => g.on).map((g) => g.id)),
  );
  const [socket, setSocket] = useState<Socket | null>(null);
  const { snapshot } = useDashboardData();
  const cards = useQuery({
    queryKey: qk.tradeCards,
    queryFn: api.tradeCards,
    refetchInterval: 30_000,
  });
  const option = optionToChart(
    snapshot.positions.map((p) => ({ symbol: p.symbol, openedAt: p.openedAt })),
    cards.data ?? [],
  );
  const symbols = useMemo(
    () => [NIFTY, BANKNIFTY, ...(option === null ? [] : [option])],
    [option],
  );

  // One socket for the page's three symbols: ticks and closed bars.
  useEffect(() => {
    const s = createSocket();
    setSocket(s);
    return () => {
      s.close();
    };
  }, []);
  useEffect(() => {
    if (socket === null) return;
    const subscribe = () => {
      socket.emit("subscribe", { symbols });
    };
    if (socket.connected) subscribe();
    socket.on("connect", subscribe);
    return () => {
      socket.off("connect", subscribe);
      socket.emit("unsubscribe", { symbols });
    };
  }, [socket, symbols]);

  const toggle = (id: string) => {
    setOn((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const card = (cards.data ?? [])
    .filter((c) => c.contract === option)
    .sort((a, b) => b.ts - a.ts)[0];

  return (
    <>
      <h1 className="page-title">Charts</h1>
      <p className="hint" style={{ marginBottom: 12 }}>
        5-minute candles, live. The lines, areas and patterns are the ones
        professional traders draw, each tested on 14 months of NIFTY and BANK
        NIFTY history (PLAN.md 14.35): none made price turn more often than
        made-up levels do, and none made money buying options after costs. They
        are drawn for context, not as signals.
      </p>
      <div className="chart-toggles">
        {CHART_GROUPS.map((g) => (
          <button
            key={g.id}
            type="button"
            className={`chip ${on.has(g.id) ? "chip-live" : "chip-muted"}`}
            style={on.has(g.id) ? { borderColor: g.color } : undefined}
            onClick={() => {
              toggle(g.id);
            }}
          >
            <span className="chart-swatch" style={{ background: g.color }} />
            {g.label}
          </button>
        ))}
      </div>
      <ChartPanel title="NIFTY 50" symbol={NIFTY} socket={socket} on={on} />
      <ChartPanel
        title="BANK NIFTY"
        symbol={BANKNIFTY}
        socket={socket}
        on={on}
      />
      <PredictionPanel />
      <StraddlePanel underlying="NIFTY" title="NIFTY 50" />
      <StraddlePanel underlying="BANKNIFTY" title="BANK NIFTY" />
      {option === null ? (
        <section className="panel">
          <p className="panel-title">Option bought</p>
          <p className="hint">No option position or option card today.</p>
        </section>
      ) : (
        <ChartPanel
          title={`Option — ${bareSymbol(option)}`}
          symbol={option}
          socket={socket}
          on={on}
          tradeLevels={card === undefined ? [] : tradeLevelsOf(card)}
          note="The premium's candles with the trade's own levels. The 14.35 levels were tested on the index, not on premiums, so none is drawn here."
        />
      )}
      <Legend on={on} />
    </>
  );
}

/** The buy, the stop and T1–T3 of the card, from its live position when open. */
function tradeLevelsOf(card: LiveTradeCard): TradeLevel[] {
  const c = cardCheckpoints(card);
  const live = card.live?.state === "OPEN" ? card.live : null;
  const entry = live?.avgEntryPrice ?? card.entry;
  const out: TradeLevel[] = [];
  if (entry !== null)
    out.push({ label: "Buy", price: entry, color: "#eceef8" });
  if (c !== null) {
    out.push({ label: "T1", price: c.t1, color: "#3ecf8e" });
    out.push({ label: "T2", price: c.t2, color: "#3ecf8e" });
    out.push({ label: "T3", price: c.t3, color: "#3ecf8e" });
    if (c.stop !== null)
      out.push({ label: "Stop", price: c.stop, color: "#f16f7b" });
  }
  return out;
}

function ChartPanel({
  title,
  symbol,
  socket,
  on,
  tradeLevels,
  note,
}: {
  title: string;
  symbol: string;
  socket: Socket | null;
  on: ReadonlySet<string>;
  tradeLevels?: readonly TradeLevel[];
  note?: string;
}) {
  const client = useQueryClient();
  const chart = useQuery({
    queryKey: qk.chart(symbol),
    queryFn: () => api.chart(symbol),
    // The socket refetches on every closed bar; this is the safety net.
    refetchInterval: 120_000,
  });
  const onBarClosed = useCallback(() => {
    void client.invalidateQueries({ queryKey: qk.chart(symbol) });
  }, [client, symbol]);
  const data = chart.data;
  return (
    <section className="panel" style={{ marginBottom: 16 }}>
      <p className="panel-title">
        {title}
        {data?.date != null && <span className="hint"> · {data.date}</span>}
      </p>
      {data?.trend != null && (
        <p className="hint">
          Trend:{" "}
          <span
            className={
              data.trend.direction === "DOWN"
                ? "neg"
                : data.trend.direction === "UP"
                  ? "pos"
                  : ""
            }
          >
            {data.trend.label}
          </span>{" "}
          — what the chart shows so far, not a forecast.
        </p>
      )}
      {chart.isError && <p className="login-error">{message(chart.error)}</p>}
      <LiveChart
        symbol={symbol}
        analysis={data}
        socket={socket}
        on={on}
        {...(tradeLevels === undefined ? {} : { tradeLevels })}
        onBarClosed={onBarClosed}
      />
      {note !== undefined && <p className="hint">{note}</p>}
      {data !== undefined && data.notes.length > 0 && (
        <p className="hint">Not drawn: {data.notes.join("; ")}.</p>
      )}
    </section>
  );
}

/** What 14.35 found for every group switched on. */
function Legend({ on }: { on: ReadonlySet<string> }) {
  const groups = CHART_GROUPS.filter((g) => on.has(g.id));
  if (groups.length === 0) return null;
  return (
    <section className="panel">
      <p className="panel-title">What the 14-month backtest found</p>
      {groups.map((g) => (
        <div key={g.id} className="chart-legend-group">
          <p>
            <span className="chart-swatch" style={{ background: g.color }} />
            <strong>{g.label}</strong>
          </p>
          <ul className="odds-notes">
            {verdictsFor(g).map((v) => (
              <li key={v.family}>
                <span className={v.proven ? "pos" : "hint"}>
                  {v.proven ? "✓ holds" : "no proven edge"}
                </span>{" "}
                — {familyLabel(v.family)}: {v.text}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
