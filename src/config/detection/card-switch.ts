// Gate 4 of the findings gates: a card type that people keep answering "no" to switches itself off
// (src/lib/card-switch.ts). Numbers here, never inline.

// The last this many showings of a card type are looked at...
export const CARD_SWITCH_WINDOW_SHOWINGS = 50;
// ...and not before it has been shown at least this many times, so a few answers decide nothing.
export const CARD_SWITCH_MIN_SHOWINGS = 20;
// The share of those showings answered "no" at which the type switches off: more than half.
export const CARD_SWITCH_NO_SHARE = 0.5;
// How many recent rows the check reads in all, per kind of card.
export const CARD_SWITCH_READ_ROWS = 5_000;
// The prefix of a card type's own row in the ops switches table (src/lib/card-switch.ts).
export const CARD_SWITCH_ROW_PREFIX = "card_off:";
// Who set the row, as the table records it.
export const CARD_SWITCH_SET_BY = "auto";
