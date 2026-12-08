/**
 * The checks skill 3 §3 asks of a backtest that Phase 13's metrics lacked
 * (PLAN.md 14.46): how long the losing runs and the time under water last,
 * the drawdowns the same trades give in other orders, and whether the result
 * survives each setting moved 30% either way — a profit found only at the
 * chosen setting is a fit to the past. One implementation, read by the
 * validation pipeline and the research labs alike.
 */

/** The longest run of losing trades, and of trades below the last equity high. */
export function runStats(nets: readonly number[]): {
  longestLosingStreak: number;
  longestUnderwaterTrades: number;
} {
  let equity = 0;
  let peak = 0;
  let streak = 0;
  let under = 0;
  let longestLosingStreak = 0;
  let longestUnderwaterTrades = 0;
  for (const x of nets) {
    equity += x;
    peak = Math.max(peak, equity);
    streak = x < 0 ? streak + 1 : 0;
    under = equity < peak ? under + 1 : 0;
    longestLosingStreak = Math.max(longestLosingStreak, streak);
    longestUnderwaterTrades = Math.max(longestUnderwaterTrades, under);
  }
  return { longestLosingStreak, longestUnderwaterTrades };
}

/** Deterministic: the same range on every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** The 5th, 50th and 95th percentile max drawdown over `runs` reshuffles of the trade order. */
export function shuffledDrawdowns(
  nets: readonly number[],
  runs: number,
  seed: number,
): { p5: number; p50: number; p95: number } {
  const random = rng(seed);
  const drawdowns: number[] = [];
  for (let r = 0; r < runs; r += 1) {
    const xs = [...nets];
    for (let i = xs.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      const swap = xs[i] ?? 0;
      xs[i] = xs[j] ?? 0;
      xs[j] = swap;
    }
    let equity = 0;
    let peak = 0;
    let drawdown = 0;
    for (const x of xs) {
      equity += x;
      peak = Math.max(peak, equity);
      drawdown = Math.max(drawdown, peak - equity);
    }
    drawdowns.push(drawdown);
  }
  drawdowns.sort((a, b) => a - b);
  const q = (p: number) =>
    drawdowns[
      Math.min(drawdowns.length - 1, Math.floor(p * drawdowns.length))
    ] ?? 0;
  return { p5: q(0.05), p50: q(0.5), p95: q(0.95) };
}

const tidy = (x: number): number => Math.round(x * 1e10) / 1e10;

/**
 * Each numeric setting 30% either way, the others held. The exact move is
 * kept when `valid` (the strategy's own schema) accepts it; otherwise its
 * nearest whole number; a move refused either way, or that changes nothing,
 * is left out rather than forced.
 */
export function sensitivityGrid(
  params: Readonly<Record<string, unknown>>,
  valid: (params: Record<string, unknown>) => boolean = () => true,
  step = 0.3,
): Array<{ param: string; value: number; params: Record<string, unknown> }> {
  const out: Array<{
    param: string;
    value: number;
    params: Record<string, unknown>;
  }> = [];
  for (const [param, base] of Object.entries(params)) {
    if (typeof base !== "number" || !Number.isFinite(base) || base === 0)
      continue;
    for (const k of [1 - step, 1 + step]) {
      const exact = tidy(base * k);
      const pick = [exact, Math.round(exact)].find(
        (value) => value !== base && valid({ ...params, [param]: value }),
      );
      if (pick === undefined) continue;
      out.push({ param, value: pick, params: { ...params, [param]: pick } });
    }
  }
  return out;
}

/**
 * BROAD: the setting profits and most of its neighbours do too. ISLAND: it
 * profits and most of them do not — a fit to the past. NO_EDGE: it does not
 * profit (or nothing was moved).
 */
export function sensitivityReading(
  base: { net: number },
  neighbours: ReadonlyArray<{ net: number }>,
): "BROAD" | "ISLAND" | "NO_EDGE" {
  if (base.net <= 0 || neighbours.length === 0) return "NO_EDGE";
  const profitable = neighbours.filter((x) => x.net > 0).length;
  return profitable > neighbours.length / 2 ? "BROAD" : "ISLAND";
}

export interface SensitivityRow {
  /** The setting moved; null for the setting as given. */
  param: string | null;
  value: number | null;
  params: Record<string, unknown>;
  trades: number;
  net: number;
  profitFactor: number | null;
}

/** The setting and each 30% neighbour run through `run` (a backtest), and read. */
export async function sensitivity(
  params: Readonly<Record<string, unknown>>,
  valid: (params: Record<string, unknown>) => boolean,
  run: (params: Record<string, unknown>) => Promise<{
    trades: number;
    net: number;
    profitFactor: number | null;
  }>,
): Promise<{
  base: SensitivityRow;
  neighbours: SensitivityRow[];
  reading: "BROAD" | "ISLAND" | "NO_EDGE";
}> {
  const given = { ...params };
  const result = await run(given);
  const base: SensitivityRow = {
    param: null,
    value: null,
    params: given,
    trades: result.trades,
    net: result.net,
    profitFactor: result.profitFactor,
  };
  const neighbours: SensitivityRow[] = [];
  for (const v of sensitivityGrid(params, valid)) {
    const r = await run(v.params);
    neighbours.push({
      param: v.param,
      value: v.value,
      params: v.params,
      trades: r.trades,
      net: r.net,
      profitFactor: r.profitFactor,
    });
  }
  return { base, neighbours, reading: sensitivityReading(base, neighbours) };
}
