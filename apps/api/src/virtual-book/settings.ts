import { createHash } from "node:crypto";
import { canonicalJson } from "@neelkanth/core";
import {
  DEFAULT_SIGNAL_RULE,
  type BookSide,
  type SignalRule,
} from "@neelkanth/strategies";

/** CE is the long plan on the index, bought as a call; PE the short one, as a put. */
export type Side = BookSide;

/**
 * The virtual book's rule and money, every value a setting (PLAN.md 17.11,
 * design §2: "the rule is a setting that can be changed"). The rule's own
 * settings are the strategies' `SignalRule`, shared with the paper strategy.
 */
export interface BookSettings extends SignalRule {
  /** The sides the money book buys; the others are recorded only. */
  tradeSides: readonly Side[];
  /** The book's own money, rupees. */
  capital: number;
  /** The most a trade may lose at its stop, charges included, rupees. */
  riskPerTrade: number;
  /**
   * The money book stops for the day once this many of its trades have
   * closed at a loss (rupees after charges; R on the index basis). 0: never.
   */
  maxLossesPerDay: number;
  /** Strikes out of the money: 1 is CE ATM+50, PE ATM−50 on NIFTY. */
  strikeOffset: number;
  /** Skip an expiry nearer than this many days: an expiry Tuesday buys next week's. */
  minDaysToExpiry: number;
  /** The candle whose close ends every open trade, "HH:MM": 15:15 closes at 15:20. */
  exitCandle: string;
}

/**
 * As the operator decided 2026-12-08: risk ₹1,000 a trade (raised from
 * ₹800 the same day: one lot of next week's contract often risks more);
 * PE traded with the three conditions that held on 249 unseen sessions and
 * both chart filters on; CE recorded. From 2026-12-10 the book stops for the
 * day after two losing trades (operator, 2026-12-08: on 290 sessions it cut
 * the worst dip from 15.7 R to 9 R and kept the total).
 */
export const DEFAULT_BOOK_SETTINGS: BookSettings = {
  ...DEFAULT_SIGNAL_RULE,
  tradeSides: ["PE"],
  capital: 40_000,
  riskPerTrade: 1_000,
  maxLossesPerDay: 2,
  strikeOffset: 1,
  minDaysToExpiry: 1,
  exitCandle: "15:15",
};

/**
 * How the book asks the Time Machine (17.10, 14.48): 10,000 replays, seed 0,
 * a window of one bar either side, over every stored session. The PC run's
 * blind walk and the paper strategy's requests to the research service both
 * use this, so the two ask the same question of the same bars.
 */
export const BOOK_ODDS_REQUEST = {
  resampling: { replays: 10_000, seed: 0, window: 1 },
  allocatedCapital: 1_000_000,
} as const;

/** sha256 of the settings, so a day's record names the rule that made it. */
export function settingsFingerprint(settings: BookSettings): string {
  return createHash("sha256").update(canonicalJson(settings)).digest("hex");
}
