import {
  SetupOddsSchema,
  type SetupOdds,
  type SetupOddsQuestion,
} from "@neelkanth/core";
import type { AskOdds } from "../signals/card-odds.js";
import { BOOK_ODDS_REQUEST } from "./settings.js";

/** The part of `POST /odds`'s answer a plan's odds are read from. */
interface OddsAnswer {
  fingerprint?: string;
  result?: {
    resampled?: {
      replays: number;
      targetFirst: number;
      stopFirst: number;
      neither: number;
    };
    resampledVerdict?: { verdict: string };
  };
}

/**
 * The strategy runner's odds port (PLAN.md 14.48, design D1), over the
 * research service's `POST /odds`: the question the PC run's blind walk asks
 * in process, with the same resampling (`BOOK_ODDS_REQUEST`), no rule
 * replayed and nothing kept.
 *
 * Rejects, naming who and why, whenever there is no odds to hand back — a
 * refusal, a service that did not answer, an answer without odds in it. The
 * runner records the candle as undecided in those words.
 */
export function setupOddsReader(
  ask: AskOdds,
): (question: SetupOddsQuestion) => Promise<SetupOdds> {
  return async (question) => {
    let answer: { status: number; body: unknown };
    try {
      answer = await ask({
        symbol: question.symbol,
        side: question.side,
        entry: question.entry,
        stop: question.stop,
        target: question.target,
        date: question.date,
        time: question.time,
        indexSymbols: [],
        replays: BOOK_ODDS_REQUEST.resampling.replays,
        seed: BOOK_ODDS_REQUEST.resampling.seed,
        window: BOOK_ODDS_REQUEST.resampling.window,
        capital: BOOK_ODDS_REQUEST.allocatedCapital,
        save: false,
      });
    } catch (error) {
      throw new Error(
        `the research service did not answer: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (answer.status !== 200) {
      const message = (answer.body as { error?: { message?: string } } | null)
        ?.error?.message;
      throw new Error(
        `the research service answered ${String(answer.status)}${message === undefined ? "" : `: ${message}`}`,
      );
    }
    const body = answer.body as OddsAnswer | null;
    const resampled = body?.result?.resampled;
    const parsed = SetupOddsSchema.safeParse({
      replays: resampled?.replays,
      targetFirst: resampled?.targetFirst,
      stopFirst: resampled?.stopFirst,
      neither: resampled?.neither,
      verdict: body?.result?.resampledVerdict?.verdict,
      fingerprint: body?.fingerprint,
    });
    if (!parsed.success)
      throw new Error(
        `the research service's answer for ${question.key} held no odds`,
      );
    return parsed.data;
  };
}
