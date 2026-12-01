"use client";

import { useEffect, useRef } from "react";
import type { Socket } from "socket.io-client";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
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
import {
  chartTime,
  colorOf,
  familyOn,
  mergeTick,
  type ChartAnalysis,
  type ChartBar,
} from "@/lib/chart";

/** A trade's own level on the option chart: the buy, the stop, T1–T3. */
export interface TradeLevel {
  label: string;
  price: number;
  color: string;
}

const GREEN = "#3ecf8e";
const RED = "#f16f7b";
const MUTED = "#9aa1c0";

const at = (ts: number): UTCTimestamp => chartTime(ts) as UTCTimestamp;

/** `#rrggbb` → `rgba(r, g, b, a)`, for an area's translucent fill. */
function withAlpha(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${String((n >> 16) & 255)}, ${String((n >> 8) & 255)}, ${String(n & 255)}, ${String(alpha)})`;
}

/**
 * A shaded area between two prices, from a bar to the chart's right edge —
 * the opening-range box, the CPR band. Drawn beneath the candles.
 */
class Band implements ISeriesPrimitive {
  private param: SeriesAttachedParameter | null = null;
  private readonly top: number;
  private readonly bottom: number;
  private readonly from: Time;
  private readonly fill: string;

  constructor(top: number, bottom: number, from: Time, fill: string) {
    this.top = top;
    this.bottom = bottom;
    this.from = from;
    this.fill = fill;
  }

  attached(param: SeriesAttachedParameter): void {
    this.param = param;
  }

  detached(): void {
    this.param = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    const renderer: IPrimitivePaneRenderer = {
      draw: (target) => {
        target.useMediaCoordinateSpace(({ context, mediaSize }) => {
          const p = this.param;
          if (p === null) return;
          const y1 = p.series.priceToCoordinate(this.top);
          const y2 = p.series.priceToCoordinate(this.bottom);
          if (y1 === null || y2 === null) return;
          const x = Math.max(
            0,
            p.chart.timeScale().timeToCoordinate(this.from) ?? 0,
          );
          context.fillStyle = this.fill;
          context.fillRect(
            x,
            Math.min(y1, y2),
            mediaSize.width - x,
            Math.max(1, Math.abs(y2 - y1)),
          );
        });
      },
    };
    return [{ zOrder: () => "bottom", renderer: () => renderer }];
  }
}

interface ChartState {
  chart: IChartApi;
  candles: ISeriesApi<"Candlestick">;
  markers: ISeriesMarkersPluginApi<Time>;
  /** How to remove each overlay drawn for the current data and toggles. */
  undo: Array<() => void>;
  forming: ChartBar | null;
  lastClosed: number | null;
}

const point = (b: ChartBar) => ({
  time: at(b.ts),
  open: b.open,
  high: b.high,
  low: b.low,
  close: b.close,
});

/**
 * One live chart (PLAN.md 14.36): the stored 5m candles and the 14.35 items
 * switched on, with the forming bar built from the socket's ticks. A new
 * closed 5m bar asks the page to refetch — the levels move with it.
 */
export function LiveChart({
  symbol,
  analysis,
  socket,
  on,
  tradeLevels,
  onBarClosed,
  height = 380,
}: {
  symbol: string;
  analysis: ChartAnalysis | undefined;
  socket: Socket | null;
  on: ReadonlySet<string>;
  tradeLevels?: readonly TradeLevel[];
  onBarClosed: () => void;
  height?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const state = useRef<ChartState | null>(null);

  // The chart itself, once.
  useEffect(() => {
    const el = box.current;
    if (el === null) return;
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "#1b1d27" },
        textColor: MUTED,
        // The library's own TradingView attribution, as its licence asks.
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
      crosshair: { mode: CrosshairMode.Normal },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: GREEN,
      downColor: RED,
      borderVisible: false,
      wickUpColor: GREEN,
      wickDownColor: RED,
    });
    state.current = {
      chart,
      candles,
      markers: createSeriesMarkers(candles, []),
      undo: [],
      forming: null,
      lastClosed: null,
    };
    return () => {
      chart.remove();
      state.current = null;
    };
  }, []);

  // The bars and every overlay switched on.
  useEffect(() => {
    const s = state.current;
    if (s === null || analysis === undefined) return;
    for (const undo of s.undo) undo();
    s.undo = [];
    const bars = analysis.bars;
    s.candles.setData(bars.map(point));
    s.lastClosed = bars.at(-1)?.ts ?? null;
    if (
      s.forming !== null &&
      s.lastClosed !== null &&
      s.forming.ts <= s.lastClosed
    )
      s.forming = null;
    if (s.forming !== null) s.candles.update(point(s.forming));

    for (const l of analysis.levels) {
      if (!familyOn(l.family, on)) continue;
      const line = s.candles.createPriceLine({
        price: l.price,
        color: colorOf(l.family),
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: l.label,
      });
      s.undo.push(() => {
        s.candles.removePriceLine(line);
      });
    }
    for (const t of tradeLevels ?? []) {
      const line = s.candles.createPriceLine({
        price: t.price,
        color: t.color,
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: t.label,
      });
      s.undo.push(() => {
        s.candles.removePriceLine(line);
      });
    }
    for (const z of analysis.zones) {
      if (!familyOn(z.family, on)) continue;
      const band = new Band(
        z.top,
        z.bottom,
        at(z.fromTs),
        withAlpha(colorOf(z.family), 0.13),
      );
      s.candles.attachPrimitive(band);
      s.undo.push(() => {
        s.candles.detachPrimitive(band);
      });
    }
    for (const line of analysis.lines) {
      if (!familyOn(line.family, on) || line.to.ts <= line.from.ts) continue;
      const series = s.chart.addSeries(LineSeries, {
        color: colorOf(line.family),
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      series.setData([
        { time: at(line.from.ts), value: line.from.price },
        { time: at(line.to.ts), value: line.to.price },
      ]);
      s.undo.push(() => {
        s.chart.removeSeries(series);
      });
    }
    for (const sr of analysis.series) {
      if (!familyOn(sr.family, on) || sr.points.length === 0) continue;
      const series = s.chart.addSeries(LineSeries, {
        color: colorOf(sr.family),
        lineWidth: sr.label === "EMA 20" ? 2 : 1,
        lineStyle:
          sr.family === "NOISE_AREA" ? LineStyle.Dotted : LineStyle.Solid,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      series.setData(
        sr.points.map((p) => ({ time: at(p.ts), value: p.value })),
      );
      s.undo.push(() => {
        s.chart.removeSeries(series);
      });
    }
    const markers: SeriesMarker<Time>[] = analysis.markers
      .filter((m) => familyOn(m.family, on))
      .map((m) => ({
        time: at(m.ts),
        position:
          m.direction === -1
            ? "aboveBar"
            : m.direction === 1
              ? "belowBar"
              : "inBar",
        color: m.direction === 1 ? GREEN : m.direction === -1 ? RED : MUTED,
        shape:
          m.direction === 1
            ? "arrowUp"
            : m.direction === -1
              ? "arrowDown"
              : "circle",
        text: m.label,
      }));
    s.markers.setMarkers(markers);
  }, [analysis, on, tradeLevels]);

  // The forming bar from live ticks; a closed 5m bar refetches the analysis.
  useEffect(() => {
    if (socket === null) return;
    const onTick = (raw: unknown) => {
      const t = raw as { symbol?: unknown; ltp?: unknown; ts?: unknown };
      const s = state.current;
      if (
        s === null ||
        t.symbol !== symbol ||
        typeof t.ltp !== "number" ||
        typeof t.ts !== "number"
      )
        return;
      const next = mergeTick(s.forming, { ltp: t.ltp, ts: t.ts }, s.lastClosed);
      if (next === null) return;
      s.forming = next;
      try {
        s.candles.update(point(next));
      } catch {
        // A bar older than the series' last: the next refetch puts it right.
      }
    };
    const onCandle = (raw: unknown) => {
      const c = raw as { symbol?: unknown; interval?: unknown };
      if (c.symbol === symbol && c.interval === "5m") onBarClosed();
    };
    socket.on("MARKET_TICK", onTick);
    socket.on("CANDLE_CLOSED", onCandle);
    return () => {
      socket.off("MARKET_TICK", onTick);
      socket.off("CANDLE_CLOSED", onCandle);
    };
  }, [socket, symbol, onBarClosed]);

  return <div ref={box} className="chart-box" style={{ height }} />;
}
