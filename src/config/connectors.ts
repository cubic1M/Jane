import { TRANSFER_DELAY_DAYS } from "./money-movement";

// The permission core (spec step 309, docs/connectors.md): every move on a person's Jane account goes
// through one pipeline, and an adapter acts only inside its grant. This file holds the caps and the
// words; it declares no switch. The locks a real move needs are all shut, and each is a code
// constant in step 308's locked file (./real-money.ts) or src/config/concierge.ts, never an env var:
//
// 1. The core's own switch, on only where it says (production or local).
// 2. REAL_CONNECTORS: a real adapter's id, listed. A no-network twin or a sandbox adapter needs none.
// 3. CONCIERGE_ACTIONS.realAccounts: Jane acting on a real account at all.
// 4. REAL_MONEY_MOVEMENT for an adapter that moves money, REAL_TRADING for one that places orders.
// 5. HUMAN_REVIEW_READY for a personalized investment or tax recommendation, an AI's proposed buy
//    included, for a real person.
//
// KILL_CONNECTORS and CONNECTORS_KILLED (./kill-switches.ts) stop them again in seconds.
//
// Reverses part of Lean cut 8 (#2473) by the founders' decision of 2026-12-18: the caps and scopes
// come back from b4adeb942's copy of this file, cut to the account.
export { HUMAN_REVIEW_READY, REAL_CONNECTORS, REAL_TRADING } from "./real-money";

export type ConnectorCategory =
  // Opening the account at a partner, in the person's name.
  | "account"
  // Moving money between the person's own accounts: funding, withdrawing, the cash sweep.
  | "own_transfer"
  // Placing orders in the account.
  | "investing";

// prefill: Jane fills in the steps for the person. act: Jane carries them out after the yes.
export type ConnectorCapability = "prefill" | "act";

// What a person consents to, with the words the settings page shows. An adapter names the scopes it
// needs; a move runs only while the person's consent covers every one, and an AI's grant too when
// an AI proposed it. Words as b4adeb942 had them: a new scope's words are Cameron's.
export const CONSENT_SCOPES = {
  read_accounts: "See your accounts and balances",
  move_own_money: "Move money between your own accounts, after your yes on that move",
  place_orders: "Place investment orders, after your yes on each",
  open_accounts: "Open an account in your name with a partner, after your yes",
  ach_debit_authorization: "Let a partner take a payment from your bank account, as you authorize",
} as const;
export type ConsentScope = keyof typeof CONSENT_SCOPES;

// Scopes whose consent is a legal text, not our words: Nacha's debit authorization. An adapter
// asking for one must carry the exact text its partner and counsel approved
// (Connector.consentText), and granting stores that text as shown. Jane writes none of it, and an
// AI's grant never carries one.
export const EXACT_TEXT_SCOPES: readonly ConsentScope[] = ["ach_debit_authorization"];

export const isConsentScope = (scope: unknown): scope is ConsentScope =>
  typeof scope === "string" && Object.hasOwn(CONSENT_SCOPES, scope);

// --- The consent record (connector_consents) ----------------------------------------------------

// What a row is: a person's consent to one adapter, a partner's agreement (a row per document), an
// AI's grant (a row per person and AI) or an opt-in. Kept here and not in a database check: a check
// widened later would have to be dropped, which the migration gate refuses. Old rows are
// "connector", so one is never read as a grant.
export const CONSENT_KINDS = ["connector", "agreement", "grant", "opt_in"] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

export const isConsentKind = (kind: unknown): kind is ConsentKind =>
  typeof kind === "string" && (CONSENT_KINDS as readonly string[]).includes(kind);

// The connector_id an AI's grant carries: it reaches the whole account, not one adapter. No adapter
// may take this id.
export const GRANT_CONNECTOR_ID = "account";

// --- The pipeline (src/lib/connectors/pipeline.ts) -----------------------------------------------

// The most one move may move or commit. Above it the pipeline refuses, whatever the yes or a grant
// says. Kept low for the first partner.
export const CONNECTOR_ACTION_CAP_CENTS = 100_000;
// Per person per rolling 24 hours: how many moves may be approved or run, and how much in all. An
// AI's grant may only narrow these.
export const CONNECTOR_DAILY_ACTIONS = 5;
export const CONNECTOR_DAILY_CENTS = 200_000;

// How long after the yes a move waits before it runs, so the person can still cancel it in Jane.
// For money this is the one undo window: the one day TRANSFER_DELAY_DAYS promises, kept here and
// not again at the partner (the adapter is handed its run day). Anything else waits a few minutes,
// enough to catch a wrong tap.
export const CONNECTOR_HOLD_MINUTES = {
  money: TRANSFER_DELAY_DAYS * 24 * 60,
  other: 10,
} as const;

// A plan the person hasn't answered within this long expires: the yes is for what they saw then.
export const CONNECTOR_PLAN_HOURS = 72;

// A move still `running` this long after it started (a crash mid-act) is listed on
// /admin/connectors, to check with the partner and mark (src/lib/connectors/stuck.ts).
export const CONNECTOR_STUCK_MINUTES = 30;
