import {
  ALL_HEAVYWEIGHTS,
  buildPreMarketCheck,
  istDateKey,
  preMarketComplete,
  type OvernightMove,
  type PreMarketCheck,
  type PreMarketQuote,
  type SessionPhase,
} from "@neelkanth/core";

/**
 * The pre-market check's clock and inputs (PLAN.md 20.11). At 09:13 IST —
 * after the pre-open's matching, 09:10–09:12 since NSE's revision of
 * 7 Sep 2026 — one FYERS quotes call reads India VIX, the indices, their
 * current-month futures and the heavyweights. If no future had a pre-open
 * price yet, it tries once more at 09:16, on the open's prices, and says so.
 *
 * Off the order path entirely: never awaited by a decision, and a failure
 * costs the check, nothing else.
 */

export const INDIA_VIX = "NSE:INDIAVIX-INDEX";
const INDICES = [
  { underlying: "NIFTY", index: "NSE:NIFTY50-INDEX" },
  { underlying: "BANKNIFTY", index: "NSE:NIFTYBANK-INDEX" },
] as const;

export interface PreMarketDeskDeps {
  readQuotes(
    symbols: readonly string[],
  ): Promise<ReadonlyMap<string, PreMarketQuote>>;
  /** The current-month future's symbol, or null when the master has none. */
  futureOf(underlying: string, now: number): string | null;
  /**
   * Today's US overnight close: the move, null when none is kept, or
   * undefined when the day context has not arrived from the research service.
   */
  overnight(date: string): OvernightMove | null | undefined;
  save(check: PreMarketCheck): Promise<void>;
  /** Told once a day, with the reading that stands. */
  publish(check: PreMarketCheck): Promise<void>;
  onError(error: unknown, context: Record<string, unknown>): void;
  /** IST "HH:MM": the first attempt. Default 09:13. */
  runAt?: string;
  /** IST "HH:MM": the second attempt, when the first had no pre-open price. Default 09:16. */
  retryAt?: string;
}

const minuteOf = (hhmm: string): number => {
  const [h, m] = hhmm.split(":");
  return Number(h) * 60 + Number(m);
};
const istMinute = (now: number): number => {
  const ist = new Date(now + 19_800_000);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
};
/** Past this, a check is no longer "pre-market" and is not started. */
const LAST_MINUTE = 9 * 60 + 30;

export class PreMarketDesk {
  private day = "";
  private attempts = 0;
  private done = false;
  private inFlight = false;
  private readonly runAt: number;
  private readonly retryAt: number;

  constructor(private readonly deps: PreMarketDeskDeps) {
    this.runAt = minuteOf(deps.runAt ?? "09:13");
    this.retryAt = minuteOf(deps.retryAt ?? "09:16");
  }

  /** Called on the session tick; cheap when there is nothing to do. */
  async tick(now: number, phase: SessionPhase): Promise<void> {
    if (phase !== "pre-open" && phase !== "open") return;
    const date = istDateKey(now);
    if (date !== this.day) {
      this.day = date;
      this.attempts = 0;
      this.done = false;
    }
    const minute = istMinute(now);
    if (this.done || this.inFlight || minute >= LAST_MINUTE) return;
    const due =
      (this.attempts === 0 && minute >= this.runAt) ||
      (this.attempts === 1 && minute >= this.retryAt);
    if (!due) return;

    this.inFlight = true;
    this.attempts += 1;
    try {
      const check = await this.read(now, date, minute);
      await this.deps.save(check);
      const last = this.attempts >= 2 || minute >= this.retryAt;
      if (preMarketComplete(check) || last) {
        this.done = true;
        await this.deps.publish(check);
      }
    } catch (error) {
      this.deps.onError(error, {
        where: "PreMarketDesk",
        attempt: this.attempts,
      });
      if (this.attempts >= 2) this.done = true;
    } finally {
      this.inFlight = false;
    }
  }

  private async read(
    now: number,
    date: string,
    minute: number,
  ): Promise<PreMarketCheck> {
    const futures = INDICES.map((i) => ({
      ...i,
      future: this.deps.futureOf(i.underlying, now),
    }));
    const symbols = [
      INDIA_VIX,
      ...futures.flatMap((f) =>
        f.future === null ? [f.index] : [f.index, f.future],
      ),
      ...ALL_HEAVYWEIGHTS,
    ];
    let quotes: ReadonlyMap<string, PreMarketQuote> = new Map();
    let quoteError: string | null = null;
    try {
      quotes = await this.deps.readQuotes([...new Set(symbols)]);
    } catch (error) {
      quoteError = error instanceof Error ? error.message : String(error);
      this.deps.onError(error, { where: "PreMarketDesk.readQuotes" });
    }
    const overnight = this.deps.overnight(date);
    const check = buildPreMarketCheck({
      date,
      at: now,
      istMinute: minute,
      overnight: overnight ?? null,
      ...(overnight === undefined
        ? {
            overnightNote:
              "the day context (US overnight) has not arrived from the research service",
          }
        : {}),
      vix: quotes.get(INDIA_VIX) ?? null,
      indices: futures.map((f) => ({
        underlying: f.underlying,
        index: quotes.get(f.index) ?? null,
        future:
          f.future === null
            ? null
            : { symbol: f.future, quote: quotes.get(f.future) ?? null },
      })),
      heavyweights: quotes,
    });
    return quoteError === null
      ? check
      : {
          ...check,
          notes: [`FYERS quotes failed: ${quoteError}`, ...check.notes],
        };
  }
}
