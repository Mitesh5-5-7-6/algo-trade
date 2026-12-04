import type {
  StraddleDay,
  StraddlePoint,
  StraddleRegime,
} from "@neelkanth/core";

export type { StraddleDay, StraddlePoint, StraddleRegime };

/**
 * Skill 5's straddle regime on the Charts page (PLAN.md 14.43): the words and
 * colours the panel puts on what `/straddle` serves. Display only.
 */

/** Amber where the skill says not to buy, green where it allows it, grey when unclear. */
export function regimeColor(regime: StraddleRegime): string {
  return regime === "SIDEWAYS"
    ? "#eeb653"
    : regime === "TRENDING"
      ? "#3ecf8e"
      : "#9aa1c0";
}

/** The reading in one line, as the skill reads it for an option buyer. */
export function regimeHeadline(p: StraddlePoint): string {
  if (p.regime === "SIDEWAYS")
    return "Sideways — premium melting; the skill says avoid buying options";
  if (p.regime === "TRENDING") {
    const way =
      p.direction === "UP" ? " up" : p.direction === "DOWN" ? " down" : "";
    return `Trending${way} — premium expanding; the skill allows buying`;
  }
  return `Unclear — ${p.reason}`;
}

/** How many of the day's readings fell in each regime. */
export function regimeCounts(
  day: Pick<StraddleDay, "points">,
): Record<StraddleRegime, number> {
  const out: Record<StraddleRegime, number> = {
    SIDEWAYS: 0,
    TRENDING: 0,
    UNKNOWN: 0,
  };
  for (const p of day.points) out[p.regime] += 1;
  return out;
}

/** The chain's change in OI, with the video's reading and its caveat. */
export function pcrWords(p: StraddlePoint): string {
  if (p.pcrChange === null) {
    const side =
      p.callOiChange <= 0 && p.putOiChange <= 0
        ? "calls and puts"
        : p.callOiChange <= 0
          ? "calls"
          : "puts";
    return `${side} shed OI on balance — no ratio`;
  }
  const heavier =
    p.pcrChange >= 1
      ? "put side heavier (support"
      : "call side heavier (resistance";
  return `puts added ${p.pcrChange.toFixed(2)}× calls — ${heavier}, in the video's reading; contested)`;
}
