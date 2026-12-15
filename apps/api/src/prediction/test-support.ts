import { istDateKey, istDayStart, type Candle } from "@neelkanth/core";
import { buildPool, type SessionPool } from "../odds/pool.js";

export const TEST_SYMBOL = "NSE:NIFTY50-INDEX";
const DAY_MS = 86_400_000;

/** A market whose rules are known, so what may be found in it is too. */
export interface TestMarket {
  seed: number;
  fromDate: string;
  toDate: string;
  /**
   * Each candle drifts the way the last three went, by this many of its own
   * deviations for each deviation they moved (two at most): the shape the
   * model can express. 0, the default, is a random walk: nothing to find.
   */
  momentum?: number;
  /**
   * The same, but the whole drift however little they moved: a step, which a
   * model of straight lines finds and then overstates at the extremes.
   */
  step?: number;
  /** How much livelier the open and close are than noon. 0 is the same all day. */
  smile?: number;
}

/** mulberry32: the same seed, the same market. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export const normal = (random: () => number): number =>
  Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

/** Test-only: every weekday's 75 five-minute bars between two dates. */
export function marketCandles(market: TestMarket): Candle[] {
  const random = seeded(market.seed);
  const steps = 12;
  const out: Candle[] = [];
  const closes: number[] = [];
  let price = 20_000;
  for (
    let day = istDayStart(market.fromDate);
    day <= istDayStart(market.toDate);
    day += DAY_MS
  ) {
    // 1970-01-01 was a Thursday.
    const weekday = (Math.floor(Date.parse(istDateKey(day)) / DAY_MS) + 4) % 7;
    if (weekday === 0 || weekday === 6) continue;
    price += 30 * normal(random);
    for (let i = 0; i < 75; i += 1) {
      const edge = ((i - 37) / 37) ** 2;
      const deviation = 10 * (1 + (market.smile ?? 0) * edge);
      const past =
        i < 4 ? 0 : (closes.at(-1) ?? price) - (closes.at(-4) ?? price);
      const size = past / (deviation * Math.sqrt(3));
      const drift =
        deviation *
        ((market.momentum ?? 0) * Math.max(-2, Math.min(2, size)) +
          (market.step ?? 0) * Math.sign(past));
      const open = price;
      let high = open;
      let low = open;
      for (let s = 0; s < steps; s += 1) {
        price +=
          drift / steps + (deviation / Math.sqrt(steps)) * normal(random);
        high = Math.max(high, price);
        low = Math.min(low, price);
      }
      closes.push(price);
      out.push({
        symbol: TEST_SYMBOL,
        interval: "5m",
        ts: day + (555 + 5 * i) * 60_000,
        open,
        high,
        low,
        close: price,
        volume: 0,
        source: "BROKER_HISTORICAL",
        ingestionVersion: 1,
      });
    }
  }
  return out;
}

export const marketPool = (market: TestMarket): SessionPool =>
  buildPool(marketCandles(market), { planDate: "2099-01-01" });
