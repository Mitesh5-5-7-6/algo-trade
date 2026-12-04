"use client";

import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ColorType,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { istDateKey } from "@neelkanth/core";
import { api, ApiError } from "@/lib/api-client";
import { chartTime } from "@/lib/chart";
import { formatTimeIST } from "@/lib/format";
import { qk } from "@/lib/query-keys";
import {
  pcrWords,
  regimeColor,
  regimeCounts,
  regimeHeadline,
  type StraddleDay,
} from "@/lib/straddle";

const MUTED = "#9aa1c0";
const rupees = (x: number): string => `₹${x.toFixed(1)}`;

/** The straddle, coloured by the regime of each reading, and its VWAP dashed. */
function StraddleChart({ day }: { day: StraddleDay | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<{
    api: IChartApi;
    straddle: ISeriesApi<"Line">;
    vwap: ISeriesApi<"Line">;
  } | null>(null);

  useEffect(() => {
    const el = box.current;
    if (el === null) return;
    const api = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "#1b1d27" },
        textColor: MUTED,
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: "#22253a" },
        horzLines: { color: "#22253a" },
      },
      rightPriceScale: { borderColor: "#2a2d3c" },
      timeScale: {
        borderColor: "#2a2d3c",
        timeVisible: true,
        secondsVisible: false,
      },
    });
    chart.current = {
      api,
      straddle: api.addSeries(LineSeries, { lineWidth: 2, color: MUTED }),
      vwap: api.addSeries(LineSeries, {
        lineWidth: 1,
        color: "#eceef8",
        lineStyle: LineStyle.Dashed,
      }),
    };
    return () => {
      api.remove();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    const c = chart.current;
    if (c === null || day === undefined) return;
    const time = (ts: number) => chartTime(ts) as UTCTimestamp;
    c.straddle.setData(
      day.points.map((p) => ({
        time: time(p.asOf),
        value: p.straddle,
        color: regimeColor(p.regime),
      })),
    );
    c.vwap.setData(
      day.points.map((p) => ({ time: time(p.asOf), value: p.vwap })),
    );
    c.api.timeScale().fitContent();
  }, [day]);

  return <div ref={box} style={{ height: 220 }} />;
}

/**
 * Skill 5's regime filter on the Charts page (PLAN.md 14.43): the
 * at-the-money straddle against its VWAP, the regime it reads and the
 * change in OI. Shown and recorded only — nothing approves or blocks a
 * trade on it until it has been tested on enough sessions.
 */
export function StraddlePanel(props: {
  underlying: "NIFTY" | "BANKNIFTY";
  title: string;
}) {
  const q = useQuery({
    queryKey: qk.straddle(props.underlying),
    queryFn: () => api.straddle(props.underlying),
    refetchInterval: 60_000,
  });
  const day = q.data;
  const last = day?.points.at(-1);
  const counts = day === undefined ? null : regimeCounts(day);

  return (
    <section className="panel" style={{ marginBottom: 16 }}>
      <p className="panel-title">
        {props.title} straddle regime
        {day !== undefined && day.date !== "" && (
          <span className="hint"> · {day.date}</span>
        )}
      </p>
      {q.isError && (
        <p className="login-error">
          {q.error instanceof ApiError || q.error instanceof Error
            ? q.error.message
            : "The request failed."}
        </p>
      )}
      {day !== undefined && last === undefined && (
        <p className="hint">
          No reading yet: the strike is locked at the first chain after 09:20.
        </p>
      )}
      {day !== undefined && last !== undefined && (
        <>
          <p style={{ color: regimeColor(last.regime), fontWeight: 600 }}>
            {regimeHeadline(last)}
          </p>
          <p className="hint">
            {formatTimeIST(last.asOf, false)}: straddle{" "}
            <span className="mono">{rupees(last.straddle)}</span> vs its VWAP{" "}
            <span className="mono">{rupees(last.vwap)}</span> · call{" "}
            {rupees(last.call)} · put {rupees(last.put)}
            {last.iv !== null && ` · ATM IV ${(last.iv * 100).toFixed(1)}%`}
            <br />
            Strike {day.strike} locked at{" "}
            {day.lockedAt === null ? "—" : formatTimeIST(day.lockedAt, false)},
            expiry {day.expiry === null ? "—" : istDateKey(day.expiry)}
            {day.expiryDay &&
              " — expiry day: the premium melts by design, read it with care"}
            <br />
            Change in OI: {pcrWords(last)}
          </p>
        </>
      )}
      <StraddleChart day={day} />
      {counts !== null && last !== undefined && (
        <p className="hint">
          Readings so far (every 5 minutes):{" "}
          <span style={{ color: regimeColor("SIDEWAYS") }}>
            sideways {counts.SIDEWAYS}
          </span>{" "}
          ·{" "}
          <span style={{ color: regimeColor("TRENDING") }}>
            trending {counts.TRENDING}
          </span>{" "}
          · unclear {counts.UNKNOWN}. The line is coloured by the reading; the
          dashed line is its VWAP. Shown and recorded only — no trade is allowed
          or blocked on it until it has been tested on enough sessions.
        </p>
      )}
    </section>
  );
}
