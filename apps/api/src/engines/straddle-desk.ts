import {
  istDateKey,
  startOfDayIST,
  straddleDay,
  straddleReading,
  type OptionChainSnapshot,
  type StraddleDay,
  type StraddleReading,
} from "@neelkanth/core";

interface Held {
  date: string;
  snapshots: OptionChainSnapshot[];
  day: StraddleDay;
}

/**
 * Today's straddle regime per underlying (skill 5, PLAN.md 14.43), kept
 * current from the chain the archiver fetches every 5 minutes: one fetch,
 * three uses (the strategies' cache, the archive, this).
 *
 * Off the order path. Its reading is only kept with an entry signal's
 * conditions; nothing approves or blocks on it. Recomputed once per snapshot,
 * so a read is a lookup. After a restart, `load` rebuilds the day from the
 * archive so the VWAP still runs from the morning.
 */
export class StraddleDesk {
  private readonly held = new Map<string, Held>();

  constructor(
    private readonly deps: {
      load: (
        underlying: string,
        from: number,
        to: number,
      ) => Promise<OptionChainSnapshot[]>;
      onError: (error: unknown, context: Record<string, unknown>) => void;
    },
  ) {}

  /** Keeps a fresh snapshot and recomputes its day. Never throws. */
  add(snapshot: OptionChainSnapshot): void {
    try {
      const date = istDateKey(snapshot.asOf);
      const current = this.held.get(snapshot.underlying);
      const held =
        current?.date === date
          ? current
          : { date, snapshots: [], day: straddleDay([]) };
      if (held.snapshots.some((s) => s.asOf === snapshot.asOf)) return;
      held.snapshots.push(snapshot);
      held.day = straddleDay(held.snapshots);
      this.held.set(snapshot.underlying, held);
    } catch (error) {
      this.deps.onError(error, {
        where: "StraddleDesk.add",
        underlying: snapshot.underlying,
      });
    }
  }

  /** Today's snapshots from the archive, merged with any already held. Never rejects. */
  async load(underlyings: readonly string[], now: number): Promise<void> {
    for (const underlying of underlyings) {
      try {
        const stored = await this.deps.load(
          underlying,
          startOfDayIST(now),
          now + 1,
        );
        for (const snapshot of stored) this.add(snapshot);
      } catch (error) {
        this.deps.onError(error, { where: "StraddleDesk.load", underlying });
      }
    }
  }

  /** Today's straddle for an underlying; null on another day or before any snapshot. */
  today(underlying: string, now: number): StraddleDay | null {
    const held = this.held.get(underlying);
    return held?.date === istDateKey(now) ? held.day : null;
  }

  /** The reading in force now, compact; null when there is none today. */
  reading(underlying: string, now: number): StraddleReading | null {
    const day = this.today(underlying, now);
    return day === null ? null : straddleReading(day, now);
  }
}
