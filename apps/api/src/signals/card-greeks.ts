import {
  greeksSnapshot,
  premiumMove,
  type CardGreeks,
  type GreeksSnapshot,
  type OptionTerms,
  type Signal,
  type TradeCard,
} from "@neelkanth/core";
import { buildTradeCard, type TradeCardContext } from "./trade-card.js";

/**
 * A trade card's option Greeks (PLAN.md 14.29, operator decision 2026-11-30:
 * "live check a premium greek in signal tab"): at the buy, live, and what
 * moved the premium in between. Read-only, like the card itself — nothing in
 * the order path reads any of it.
 */

/** The card's option, or null for a card that is not on one. */
export function optionTermsOf(card: TradeCard): OptionTerms | null {
  if (card.optionType === null || card.strike === null || card.expiry === null)
    return null;
  return {
    optionType: card.optionType,
    strike: card.strike,
    expiry: card.expiry,
  };
}

/** The Greeks as the card is made: its buy price against the index then. */
export function greeksAtBuy(
  card: TradeCard,
  spot: number | null,
  at: number,
): GreeksSnapshot | null {
  const terms = optionTermsOf(card);
  if (terms === null || spot === null || card.entry === null) return null;
  return greeksSnapshot(terms, { spot, premium: card.entry, at });
}

/**
 * The delta the card's estimates use (PLAN.md 14.30): the contract's own at
 * the buy, two decimals, the same for a call and a put since each is bought.
 * Undefined below 0.05 — a contract that far out of the money would turn a
 * small index stop into most of the premium, so the assumed delta stands.
 */
export function estimateDelta(
  atBuy: GreeksSnapshot | null,
): number | undefined {
  if (atBuy === null) return undefined;
  const delta = Math.round(Math.abs(atBuy.delta) * 100) / 100;
  return delta >= 0.05 ? delta : undefined;
}

/**
 * The card as the runtime keeps it: built, its Greeks at the buy attached
 * (14.29), and — for an index strategy's estimated premium levels — rebuilt
 * at the contract's own delta instead of the assumed one (14.30). `delta` is
 * what the Time Machine's plan should be worked back at; undefined leaves the
 * assumed one.
 */
export function cardWithGreeks(
  signal: Signal,
  context: TradeCardContext,
  spot: number | null,
  now: number,
): { card: TradeCard; delta: number | undefined } | null {
  const first = buildTradeCard(signal, context);
  if (first === null) return null;
  const atBuy = greeksAtBuy(first, spot, now);
  const delta = estimateDelta(atBuy);
  const built =
    delta !== undefined && first.estimated
      ? (buildTradeCard(signal, { ...context, delta }) ?? first)
      : first;
  return { card: { ...built, greeksAtBuy: atBuy }, delta };
}

export interface CardGreeksInput {
  card: TradeCard;
  now: number;
  marketOpen: boolean;
  /** The index's live price. */
  spot: number | null;
  /** The contract's live premium. */
  premium: number | null;
  /**
   * The index at the card's time, from the stored bars — for a card made
   * before 14.29 kept its Greeks.
   */
  spotAtCard?: number | null;
  /** The card's trade has closed: its live Greeks no longer matter. */
  closed: boolean;
}

/** Undefined for a card with no option on it: nothing to show. */
export function cardGreeks(input: CardGreeksInput): CardGreeks | undefined {
  const { card, now } = input;
  const terms = optionTermsOf(card);
  if (terms === null) return undefined;
  const notes: string[] = [];

  let atBuy: GreeksSnapshot | null;
  if (card.greeksAtBuy !== undefined) {
    atBuy = card.greeksAtBuy;
    if (atBuy === null)
      notes.push(
        "no IV could be read from the buy price, so no Greeks at the buy",
      );
  } else {
    const spot = input.spotAtCard ?? null;
    atBuy =
      spot === null || card.entry === null
        ? null
        : greeksSnapshot(terms, { spot, premium: card.entry, at: card.ts });
    if (atBuy === null)
      notes.push(
        "the Greeks at the buy could not be worked out (no index price or no IV at that moment)",
      );
  }

  let live: GreeksSnapshot | null = null;
  if (input.closed)
    notes.push("the trade is closed, so there are no live Greeks");
  else if (terms.expiry <= now) notes.push("the contract has expired");
  else if (!input.marketOpen)
    notes.push("the market is closed; the live Greeks come back at the open");
  else if (input.spot === null)
    notes.push(`no live price for ${card.underlying}`);
  else if (input.premium === null)
    notes.push("no live premium for this contract");
  else {
    live = greeksSnapshot(terms, {
      spot: input.spot,
      premium: input.premium,
      at: now,
    });
    if (live === null)
      notes.push(
        "no IV in the live premium (it is at or below the option's value with no time left)",
      );
  }

  return {
    atBuy,
    now: live,
    move:
      atBuy !== null && live !== null ? premiumMove(terms, atBuy, live) : null,
    note: notes.length === 0 ? null : notes.join("; "),
  };
}
