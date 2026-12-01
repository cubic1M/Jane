// Gate 4 of the findings gates: a card type that people keep answering "no" to is FLAGGED for the
// team (src/lib/card-switch.ts), who can hold it back by hand. Numbers here, never inline.

// The last this many showings of a card type are looked at...
export const CARD_SWITCH_WINDOW_SHOWINGS = 50;
// ...and not before it has been shown at least this many times, so a few answers decide nothing.
export const CARD_SWITCH_MIN_SHOWINGS = 20;
// The share of those showings answered "no" at which the type is flagged: more than half.
export const CARD_SWITCH_NO_SHARE = 0.5;
// How many recent rows the check reads in all, per kind of card.
export const CARD_SWITCH_READ_ROWS = 5_000;
// The prefix of a card type's own row in the ops switches table (src/lib/card-switch.ts): a row
// "card_off:<id>" set by a person holds the type back in the scans.
export const CARD_SWITCH_ROW_PREFIX = "card_off:";
// The flag the nightly check raises (it does not hold anything back): "card_flag:<id>".
export const CARD_FLAG_ROW_PREFIX = "card_flag:";
// Who set a flag, as the table records it.
export const CARD_SWITCH_SET_BY = "auto";
// What may switch a card type off BY ITSELF. "none" today: a "no" is "not for me", not "this is
// wrong", and with few people it would hide a true card for everyone. When cards carry a real "this is
// wrong" answer (the feed work: Yes / Not now / This is wrong, with a stored field of its own), set it
// to "this_is_wrong" and the nightly check may write the "card_off:" row itself.
export const AUTO_OFF_SIGNAL: "none" | "this_is_wrong" = "none";
