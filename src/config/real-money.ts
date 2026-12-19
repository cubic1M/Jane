// The real-money switches (spec step 308), in a file of their own. Each keeps real money, a real
// order, a real account or a real person's personalized recommendation off, and stays off until both
// founders say so in writing, after what its own comment names (a signed partner, counsel, Cameron's
// words). Turning one on is a code change, never an env var. A session can't edit this file
// (.claude/hooks/deny.mjs), CI flags a PR that does, and src/gates/money-switches.test.ts pins every
// value off; the list all three read is .github/scripts/gates/money-switches.mjs. A switch a later
// step needs is added here by Cameron.
//
// REAL_TRADING, REAL_CONNECTORS and HUMAN_REVIEW_READY reverse part of Lean cut 8 (#2473) by the
// founders' decision of 2026-12-18: they come back from b4adeb942's src/config/connectors.ts, here in
// the locked file rather than in a feature's config. REAL_ACCOUNT_ADVICE stays in
// src/config/advice.ts and CONCIERGE_ACTIONS in src/config/concierge.ts, locked the same way.

// Money that moves itself (spec steps 144–145): transfers between a person's own accounts, and
// payments, through a money-movement partner. Until then a stand-in records them and moves nothing
// real (src/lib/money-movement/partner.ts). src/config/money-movement.ts re-exports it, so its
// callers don't change and that file's tuning stays open to ordinary work.
export const REAL_MONEY_MOVEMENT = false;

// Whether any real order may be placed in a real brokerage account. A broker agreement, counsel on
// whether suggesting and placing an order needs a broker or adviser registration, and the founders'
// word come first. Alpaca is sandbox only (spec step 302).
export const REAL_TRADING = false;

// The real connectors that may act, by id. None until a partner is signed, counsel has answered and
// the founders say so. A sandbox adapter needs no entry: it reaches nobody real.
export const REAL_CONNECTORS: readonly string[] = [];

// Whether a qualified person reviews each personalized investment or tax recommendation before a
// real person sees it, with the authority to change it (Anthropic's Usage Policy from 2026-11-12,
// "High-risk AI Recommendations"). Until that review exists, none reaches a real person; sample
// data isn't a real person's. It keeps its old name, so the list names it.
export const HUMAN_REVIEW_READY = false;

// Step 301: Jane writing to companies about a person's real accounts (its email actions only), for
// a person who opts in on its consent screen; Jane moves no money. Off until Cameron and counsel
// have read the consent screen's words and both founders say so. What Jane can't finish goes back
// to the person, never to a team (founders, 2026-12-18).
export const REAL_ACCOUNT_AGENT_OPT_IN = false;
