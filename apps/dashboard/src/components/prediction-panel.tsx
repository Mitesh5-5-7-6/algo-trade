"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  createChart,
  createSeriesMarkers,
  LineSeries,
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
  chartSlots,
  coinWords,
  dayToShow,
  guessWords,
  hangingArrows,
  horizonLabel,
  LIVE,
  liveRefresh,
  liveWords,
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

const HORIZONS: readonly PredictionHorizon[] = [1, 3, 5];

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
  /**
   * Unseen points in the empty slots, for the arrows there to hang on: the
   * chart pins an arrow only to a point it holds, and with them the slots
   * count as content, so fitting the content shows them.
   */
  carrier: ISeriesApi<"Line">;
  hanging: ISeriesMarkersPluginApi<Time>;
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
    const carrier = chart.addSeries(LineSeries, {
      color: "rgba(0, 0, 0, 0)",
      lineVisible: false,
      pointMarkersVisible: false,
      crosshairMarkerVisible: false,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    state.current = {
      chart,
      candles,
      markers: createSeriesMarkers(candles, []),
      carrier,
      hanging: createSeriesMarkers(carrier, []),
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
    const barAt = new Map(bars.map((b) => [b.ts, b]));
    // A prediction about a candle not closed yet stands in an empty slot.
    const slots = chartSlots(bars, predicted);
    const indexOf = new Map(slots.map((slot, i) => [slot.ts, i]));

    s.candles.setData(
      slots.map((slot) => {
        const bar = slot.bar ? barAt.get(slot.ts) : undefined;
        return bar === undefined
          ? { time: at(slot.ts) }
          : { ...bar, time: at(slot.ts) };
      }),
    );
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
    const arrow = (c: PredictedCandle) => ({
      time: at(c.ts),
      shape: c.side === "UP" ? ("arrowUp" as const) : ("arrowDown" as const),
      color: predictionColor(proven, c.side),
      text: RESULT_MARK[c.result],
    });
    const hanging = hangingArrows(bars, predicted);
    const hangs = new Set(hanging.map((h) => h.candle));
    s.markers.setMarkers(
      predicted
        .filter((c) => !hangs.has(c))
        .map((c): SeriesMarker<Time> => ({
          ...arrow(c),
          position: c.side === "UP" ? "belowBar" : "aboveBar",
        })),
    );
    const points = new Map(hanging.map((h) => [h.candle.ts, h.price]));
    s.carrier.setData(
      [...points].map(([ts, value]) => ({ time: at(ts), value })),
    );
    s.hanging.setMarkers(
      hanging.map(({ candle: c, price }): SeriesMarker<Time> => ({
        ...arrow(c),
        position: c.side === "UP" ? "atPriceBottom" : "atPriceTop",
        price,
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
 * What the candle-only engine predicts today as each candle closes (PLAN.md
 * 17.22), and what it predicted on finished days and how often it was right
 * (17.20). The research service fits, keeps and counts; this only shows it.
 * Nothing on the trading side reads it.
 */
export function PredictionPanel() {
  const [symbol, setSymbol] = useState<string>(SYMBOLS[0].symbol);
  const [horizon, setHorizon] = useState<PredictionHorizon>(1);
  const [asked, setAsked] = useState<string>(LIVE);
  const [pointed, setPointed] = useState<PredictedCandle | null>(null);
  const showingLive = asked === LIVE;

  const report = useQuery({
    queryKey: qk.predictions(symbol),
    queryFn: () => api.predictions(symbol),
    retry: false,
    staleTime: 5 * 60_000,
  });
  const live = useQuery({
    queryKey: qk.predictionLive(symbol),
    queryFn: () => api.predictionLive(symbol),
    enabled: showingLive,
    retry: false,
    refetchInterval: (query) =>
      liveRefresh(query.state.data, query.state.status === "error"),
  });
  const date = showingLive ? null : dayToShow(report.data, asked);
  const kept = useQuery({
    queryKey: qk.predictionDay(symbol, date ?? ""),
    queryFn: () => api.predictionDay(symbol, date ?? ""),
    enabled: date !== null,
    retry: false,
    staleTime: 5 * 60_000,
  });
  const day = showingLive
    ? live.data?.status === "READY"
      ? live.data.day
      : undefined
    : kept.data;
  const title = SYMBOLS.find((s) => s.symbol === symbol)?.title ?? symbol;
  const shown = day?.horizons.find((h) => h.horizon === horizon);
  const waiting =
    shown?.candles.filter((c) => c.result === "WAITING").length ?? 0;
  const keptDays = report.data?.days ?? [];
  const heading = showingLive
    ? `today${live.data === undefined ? "" : `, ${live.data.status === "READY" ? live.data.day.date : live.data.date}`}`
    : date;

  return (
    <section className="panel" style={{ marginBottom: 16 }}>
      <p className="panel-title">
        Predicted candles — {title}
        {heading !== null && <span className="hint"> · {heading}</span>}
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

      <div className="chart-toggles">
        <label className="filter-field">
          <span>Day</span>
          <select
            value={showingLive ? LIVE : (date ?? LIVE)}
            onChange={(event) => {
              setAsked(event.target.value);
            }}
          >
            <option value={LIVE}>Today, live</option>
            {keptDays.map((d) => (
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
            {HORIZONS.map((h) => (
              <option key={h} value={h}>
                {horizonLabel(h)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {showingLive && live.isPending && (
        <p className="hint">Asking for today&apos;s predictions…</p>
      )}
      {showingLive && live.isError && (
        <p className="hint">
          Today&apos;s predictions are unavailable: {message(live.error)}
        </p>
      )}
      {showingLive && live.data !== undefined && (
        <p className="hint">{liveWords(live.data)}</p>
      )}
      {!showingLive && kept.isError && (
        <p className="login-error">{message(kept.error)}</p>
      )}

      {shown !== undefined && (
        <>
          <p>
            <span
              className={`chip ${shown.proven ? "chip-live" : "chip-muted"}`}
            >
              {shown.proven ? "Proven" : "Unproven"}
            </span>{" "}
            {tallyWords(shown.tally, waiting)}. Right{" "}
            <span className="mono">{rightWords(shown.tally)}</span> of the time;{" "}
            {guessWords(horizon, shown.tally)}.
          </p>
          {shown.why !== null && (
            <p className="hint">Why unproven: {shown.why}.</p>
          )}
        </>
      )}
      {day !== undefined && (
        <>
          <PredictionChart day={day} horizon={horizon} onPoint={setPointed} />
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
            moved, … the candle has not closed yet, and its box stands in the
            empty space to the right. Research only: no trade is placed, allowed
            or blocked on it.
          </p>
        </>
      )}

      {report.isError && (
        <p className="hint">Kept days unavailable: {message(report.error)}</p>
      )}
      {report.data !== undefined && keptDays.length === 0 && (
        <p className="hint">
          No finished day is kept for {title} yet. Days are kept after the close
          by <span className="mono">predict.mts record</span>.
        </p>
      )}
      {report.data !== undefined && keptDays.length > 0 && (
        <PredictionCounts
          report={report.data}
          horizon={horizon}
          date={date ?? ""}
          onDay={setAsked}
        />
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
