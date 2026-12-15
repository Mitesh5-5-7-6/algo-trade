import { z } from "zod";
import { PriceSchema, SymbolSchema } from "./primitives.js";

/**
 * The Time Machine's odds as a strategy's input (PLAN.md 14.48, design
 * 2026-12-15 D1).
 *
 * `analyze()` is pure and cannot ask the research service, so a strategy that
 * decides on odds names its plans first (`oddsPlans`), the runner asks for
 * them, and the answers arrive in the context — the same way an option chain
 * does. A plan nobody answered is never guessed at: the runner records the
 * candle as undecided instead.
 */

/** One plan the strategy wants the odds of, set from the bars up to the candle. */
export const SetupOddsPlanSchema = z.object({
  /** The strategy's own name for the plan ("CE", "PE"), to match the answer back. */
  key: z.string().min(1),
  /** LONG reaches its target above the entry, SHORT below. */
  side: z.enum(["LONG", "SHORT"]),
  entry: PriceSchema,
  stop: PriceSchema,
  target: PriceSchema,
});
export type SetupOddsPlan = z.infer<typeof SetupOddsPlanSchema>;

/**
 * The question as the research service is asked it: the plan, the series it
 * is on, and when the candle closed — the Time Machine's `--date` / `--time`.
 */
export const SetupOddsQuestionSchema = SetupOddsPlanSchema.extend({
  symbol: SymbolSchema,
  /** The IST date of the candle, YYYY-MM-DD. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** The IST time the candle closed, HH:MM. */
  time: z.string().regex(/^\d{2}:\d{2}$/),
});
export type SetupOddsQuestion = z.infer<typeof SetupOddsQuestionSchema>;

/** The Time Machine's resampled answer for one plan (`POST /odds`, 17.8). */
export const SetupOddsSchema = z.object({
  replays: z.number().int().positive(),
  targetFirst: z.number().int().min(0),
  stopFirst: z.number().int().min(0),
  neither: z.number().int().min(0),
  /** The Time Machine's own word on the plan, e.g. NEAR_BREAK_EVEN. */
  verdict: z.string().min(1),
  /** The run's fingerprint, so the answer can be checked and replayed. */
  fingerprint: z.string().min(1),
});
export type SetupOdds = z.infer<typeof SetupOddsSchema>;

/** A plan's question and its answer, as the strategy finds it in the context. */
export const SetupOddsAnswerSchema = z.object({
  question: SetupOddsQuestionSchema,
  odds: SetupOddsSchema,
});
export type SetupOddsAnswer = z.infer<typeof SetupOddsAnswerSchema>;
