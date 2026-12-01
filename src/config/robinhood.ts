// The Robinhood connection was removed (no read-only scope exists, lean cut 2026-12-01). What stays
// is what the Terms and Privacy pages and the holdings page still read: the switch they test and the
// name. Off unless ROBINHOOD_LINK is exactly "1", and nothing connects either way.

export const robinhoodOffered = (): boolean => process.env.ROBINHOOD_LINK?.trim() === "1";

export const ROBINHOOD_NAME = "Robinhood";
