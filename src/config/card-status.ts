// Gate 4 of the findings gates: silent first. A new card type is registered here as "silent": its
// rule runs, the scan counts what it would have shown (ops event card_silent, the type only), and no
// one sees it, until a line here is deleted (or set "live") in code. Every card type not listed is
// live. The id of a Finding card type is "finding:<type>" (finding:trial_conversion); of a suggestion
// card "<capability>:<topic>" (subscriptions:price_increase).
//
// A type is also held back by a row a person sets after reading the flag (src/lib/card-switch.ts); that is not a line here.

export type CardStatus = "live" | "silent";

export const CARD_STATUS: Readonly<Record<string, CardStatus>> = {};

export const cardStatus = (id: string): CardStatus => CARD_STATUS[id] ?? "live";
export const isSilent = (id: string): boolean => cardStatus(id) === "silent";

export const findingCardId = (type: string): string => `finding:${type}`;
export const suggestionCardId = (s: { capability: string; topic: string }): string =>
  `${s.capability}:${s.topic}`;
