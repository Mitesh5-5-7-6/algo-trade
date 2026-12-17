"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  createChart,
  createSeriesMarkers,
  type AutoscaleInfo,
  type IChartApi,
  type IPrimitivePaneRenderer,
  type IPrimitivePaneView,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type ISeriesPrimitive,
  type SeriesAttachedParameter,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { api, ApiError } from "@/lib/api-client";
import { chartTime } from "@/lib/chart";
import {
  candleWords,
  coinWords,
  dayToShow,
  guessWords,
  horizonLabel,
  predictionColor,
  RESULT_MARK,
  rightWords,
  tallyWords,
  type PredictedCandle,
  type PredictionDay,
  type PredictionHorizon,
  type PredictionReport,
  type PredictionTotal,
} from "@/lib/predictions";
import { qk } from "@/lib/query-keys";

const GREEN = "#3ecf8e";
const RED = "#f16f7b";
const MUTED = "#9aa1c0";

const SYMBOLS = [
  { symbol: "NSE:NIFTY50-INDEX", title: "NIFTY 50" },
  { symbol: "NSE:NIFTYBANK-INDEX", title: "BANK NIFTY" },
] as const;

const at = (ts: number): UTCTimestamp => chartTime(ts) as UTCTimestamp;
const message = (error: unknown): string =>
  error instanceof ApiError || error instanceof Error
    ? error.message
    : "The request failed.";

interface Box {
  time: Time;
  /** Its candle's place in the day, for the price scale. */
  index: number;
  from: number;
  to: number;
  color: string;
}

/**
 * The predicted candles, each as wide as its whole slot and beneath the real
 * one, so both stay visible. No wicks: only a side was predicted.
 */
class PredictedBoxes implements ISeriesPrimitive {
  private param: SeriesAttachedParameter | null = null;
  private readonly boxes: readonly Box[];
  private readonly views: readonly IPrimitivePaneView[];

  constructor(boxes: readonly Box[]) {
    this.boxes = boxes;
    const renderer: IPrimitivePaneRenderer = {
      draw: (target) => {
        target.useMediaCoordinateSpace(({ context }) => {
          const p = this.param;
          if (p === null) return;
          const scale = p.chart.timeScale();
          const width = Math.max(3, scale.options().barSpacing - 2);
          for (const box of this.boxes) {
            const x = scale.timeToCoordinate(box.time);
            const a = p.series.priceToCoordinate(box.from);
            const b = p.series.priceToCoordinate(box.to);
            if (x === null || a === null || b === null) continue;
            const left = x - width / 2;
            const top = Math.min(a, b);
            const height = Math.max(2, Math.abs(a - b));
            context.globalAlpha = 0.28;
            context.fillStyle = box.color;
            context.fillRect(left, top, width, height);
            context.globalAlpha = 0.9;
            context.strokeStyle = box.color;
            context.lineWidth = 1;
            context.strokeRect(left, top, width, height);
          }
          context.globalAlpha = 1;
        });
      },
    };
    this.views = [{ zOrder: () => "bottom", renderer: () => renderer }];
  }

  attached(param: SeriesAttachedParameter): void {
    this.param = param;
  }

  detached(): void {
    this.param = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  autoscaleInfo(first: number, last: number): AutoscaleInfo | null {
    const prices = this.boxes
      .filter((b) => b.index >= first && b.index <= last)
      .flatMap((b) => [b.from, b.to]);
    return prices.length === 0
      ? null
      : {
          priceRange: {
            minValue: Math.min(...prices),
            maxValue: Math.max(...prices),
          },
        };
  }
}

interface ChartState {
  chart: IChartApi;
  candles: ISeriesApi<"Candlestick">;
  markers: ISeriesMarkersPluginApi<Time>;
  boxes: PredictedBoxes | null;
}

/** A finished day's candles with the candle predicted at each. */
function PredictionChart({
  day,
  horizon,
  onPoint,
}: {
  day: PredictionDay | undefined;
  horizon: PredictionHorizon;
  /** The prediction about the candle pointed at, or null. */
  onPoint: (candle: PredictedCandle | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const state = useRef<ChartState | null>(null);

  useEffect(() => {
    const el = box.current;
    if (el === null) return;
    const chart = createChart(el, {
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
      rightPriceScale: {
        borderColor: "#2a2d3c",
        // The arrows ask for their own room on top of this.
        scaleMargins: { top: 0.04, bottom: 0.04 },
      },
      timeScale: {
        borderColor: "#2a2d3c",
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: { mode: CrosshairMode.Normal },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: GREEN,
      downColor: RED,
      borderVisible: false,
      wickUpColor: GREEN,
      wickDownColor: RED,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    state.current = {
      chart,
      candles,
      markers: createSeriesMarkers(candles, []),
      boxes: null,
    };
    return () => {
      chart.remove();
      state.current = null;
    };
  }, []);

  useEffect(() => {
    const s = state.current;
    if (s === null) return;
    const shown = day?.horizons.find((h) => h.horizon === horizon);
    const predicted = shown?.candles ?? [];
    const proven = shown?.proven ?? false;
    const bars = day?.bars ?? [];
    const indexOf = new Map(bars.map((b, i) => [b.ts, i]));

    s.candles.setData(bars.map((b) => ({ ...b, time: at(b.ts) })));
    if (s.boxes !== null) s.candles.detachPrimitive(s.boxes);
    s.boxes = new PredictedBoxes(
      predicted.flatMap((c) => {
        const index = indexOf.get(c.ts);
        return index === undefined
          ? []
          : [
              {
                time: at(c.ts),
                index,
                from: c.from,
                to: c.to,
                color: predictionColor(proven, c.side),
              },
            ];
      }),
    );
    s.candles.attachPrimitive(s.boxes);
    s.markers.setMarkers(
      predicted.map((c): SeriesMarker<Time> => ({
        time: at(c.ts),
        position: c.side === "UP" ? "belowBar" : "aboveBar",
        shape: c.side === "UP" ? "arrowUp" : "arrowDown",
        color: predictionColor(proven, c.side),
        text: RESULT_MARK[c.result],
      })),
    );
    s.chart.timeScale().fitContent();

    const byTime = new Map<Time, PredictedCandle>(
      predicted.map((c) => [at(c.ts), c]),
    );
    const onMove = ({ time }: { time?: Time }) => {
      onPoint(time === undefined ? null : (byTime.get(time) ?? null));
    };
    onPoint(null);
    s.chart.subscribeCrosshairMove(onMove);
    return () => {
      s.chart.unsubscribeCrosshairMove(onMove);
    };
  }, [day, horizon, onPoint]);

  return <div ref={box} className="chart-box" style={{ height: 440 }} />;
}

/**
 * What the candle-only engine predicted on finished days, and how often it
 * was right (PLAN.md 17.20). The research service keeps and counts it; this
 * only shows it. Nothing on the trading side reads it.
 */
export function PredictionPanel() {
  const [symbol, setSymbol] = useState<string>(SYMBOLS[0].symbol);
  const [horizon, setHorizon] = useState<PredictionHorizon>(1);
  const [asked, setAsked] = useState<string | null>(null);
  const [pointed, setPointed] = useState<PredictedCandle | null>(null);

  const report = useQuery({
    queryKey: qk.predictions(symbol),
    queryFn: () => api.predictions(symbol),
    retry: false,
    staleTime: 5 * 60_000,
  });
  const date = dayToShow(report.data, asked);
  const day = useQuery({
    queryKey: qk.predictionDay(symbol, date ?? ""),
    queryFn: () => api.predictionDay(symbol, date ?? ""),
    enabled: date !== null,
    retry: false,
    staleTime: 5 * 60_000,
  });
  const title = SYMBOLS.find((s) => s.symbol === symbol)?.title ?? symbol;
  const shown = day.data?.horizons.find((h) => h.horizon === horizon);

  return (
    <section className="panel" style={{ marginBottom: 16 }}>
      <p className="panel-title">
        Predicted candles — {title}
        {date !== null && <span className="hint"> · {date}</span>}
      </p>
      <div className="chart-toggles">
        {SYMBOLS.map((s) => (
          <button
            key={s.symbol}
            type="button"
            className={`chip ${s.symbol === symbol ? "chip-live" : "chip-muted"}`}
            aria-pressed={s.symbol === symbol}
            onClick={() => {
              setSymbol(s.symbol);
            }}
          >
            {s.title}
          </button>
        ))}
      </div>

      {report.isPending && <p className="hint">Reading the kept days…</p>}
      {report.isError && (
        <p className="hint">
          Research data unavailable: {message(report.error)}
        </p>
      )}
      {report.data !== undefined && date === null && (
        <p className="hint">
          No predictions are kept for {title} yet. They are made after the close
          by <span className="mono">predict.mts record</span>.
        </p>
      )}

      {report.data !== undefined && date !== null && (
        <>
          <div className="chart-toggles">
            <label className="filter-field">
              <span>Day</span>
              <select
                value={date}
                onChange={(event) => {
                  setAsked(event.target.value);
                }}
              >
                {report.data.days.map((d) => (
                  <option key={d.date} value={d.date}>
                    {d.date}
                  </option>
                ))}
              </select>
            </label>
            <label className="filter-field">
              <span>How far ahead</span>
              <select
                value={horizon}
                onChange={(event) => {
                  setHorizon(Number(event.target.value) as PredictionHorizon);
                }}
              >
                {report.data.totals.map((t) => (
                  <option key={t.horizon} value={t.horizon}>
                    {horizonLabel(t.horizon)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {day.isError && <p className="login-error">{message(day.error)}</p>}
          {shown !== undefined && (
            <>
              <p>
                <span
                  className={`chip ${shown.proven ? "chip-live" : "chip-muted"}`}
                >
                  {shown.proven ? "Proven" : "Unproven"}
                </span>{" "}
                {tallyWords(shown.tally)}. Right{" "}
                <span className="mono">{rightWords(shown.tally)}</span> of the
                time; {guessWords(horizon, shown.tally)}.
              </p>
              {shown.why !== null && (
                <p className="hint">Why unproven: {shown.why}.</p>
              )}
            </>
          )}
          <PredictionChart
            day={day.data}
            horizon={horizon}
            onPoint={setPointed}
          />
          <p className="prediction-pointed mono">
            {pointed === null
              ? "Point at a candle to read its prediction."
              : candleWords(pointed)}
          </p>
          <p className="hint">
            The wide box at each candle is the prediction about it:{" "}
            {shown?.proven === true
              ? "green for up, red for down"
              : "grey, because its direction is unproven"}
            . It runs from the close it was made at to where the index usually
            goes when it goes that way. Only the side is predicted, not a high,
            a low or a price. The arrow is the side: ✓ right, ✗ wrong, – barely
            moved. Research only: no trade is placed, allowed or blocked on it.
          </p>
          <PredictionCounts
            report={report.data}
            horizon={horizon}
            date={date}
            onDay={setAsked}
          />
        </>
      )}
    </section>
  );
}

/** Every kept day together, then each day for the distance chosen. */
function PredictionCounts({
  report,
  horizon,
  date,
  onDay,
}: {
  report: PredictionReport;
  horizon: PredictionHorizon;
  date: string;
  onDay: (date: string) => void;
}) {
  const days = report.days.flatMap((d) => {
    const at = d.horizons.find((h) => h.horizon === horizon);
    return at === undefined ? [] : [{ date: d.date, ...at }];
  });
  const oldest = report.days.at(-1)?.date ?? date;
  return (
    <>
      <p className="panel-title" style={{ marginTop: 16 }}>
        All {report.days.length} kept days
        <span className="hint">
          {" "}
          · {oldest} to {report.days[0]?.date ?? date}
        </span>
      </p>
      <div className="table-scroll">
        <table className="data">
          <thead>
            <tr>
              <th>How far ahead</th>
              <CountHeads />
              <th>Guessing does as well</th>
              <th>Direction now</th>
            </tr>
          </thead>
          <tbody>
            {report.totals.map((t: PredictionTotal) => (
              <tr key={t.horizon}>
                <td>{horizonLabel(t.horizon)}</td>
                <CountCells tally={t.tally} />
                <td>{coinWords(t.coin)}</td>
                <td>{t.proven ? "Proven" : "Unproven"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">
        Right % leaves out the candles that barely moved. Guessing is judged
        only for the next candle: predictions further ahead overlap, so they are
        not separate tries.
      </p>
      <p className="panel-title" style={{ marginTop: 16 }}>
        Day by day
        <span className="hint"> · {horizonLabel(horizon).toLowerCase()}</span>
      </p>
      <div className="table-scroll prediction-days">
        <table className="data">
          <thead>
            <tr>
              <th>Day</th>
              <CountHeads />
              <th>Direction then</th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.date} aria-current={d.date === date}>
                <td>
                  <button
                    type="button"
                    className="prediction-day mono"
                    onClick={() => {
                      onDay(d.date);
                    }}
                  >
                    {d.date}
                  </button>
                </td>
                <CountCells tally={d.tally} />
                <td>{d.proven ? "Proven" : "Unproven"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const CountHeads = () => (
  <>
    <th className="num">Predicted</th>
    <th className="num">Right</th>
    <th className="num">Wrong</th>
    <th className="num">Barely moved</th>
    <th className="num">Right %</th>
  </>
);

const CountCells = ({ tally }: { tally: PredictionTotal["tally"] }) => (
  <>
    <td className="num">{tally.predicted}</td>
    <td className="num">{tally.right}</td>
    <td className="num">{tally.wrong}</td>
    <td className="num">{tally.flat}</td>
    <td className="num">{rightWords(tally)}</td>
  </>
);
