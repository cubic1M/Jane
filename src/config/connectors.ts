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

// --- Alpaca's Broker API sandbox (spec step 302, src/lib/connectors/alpaca/) ---------------------

// Alpaca's Broker API (docs.alpaca.markets, read 2026-12-18), the sandbox only: its host and its
// sandbox auth host are the only two the adapter has, and no production host is anywhere in the
// code. The two values sit under the names the example environment file already lists, and are
// sent one of the two ways Alpaca's Authentication page gives (read 2026-12-19). authEnv, which
// holds no secret, says which: empty for client credentials (a client ID and client secret, traded
// at the auth host for a token that lasts 15 minutes), "legacy" for a key ID and secret key sent
// as HTTP Basic auth. Reverses part of Lean cut 8 (#2473) by the founders' decision of 2026-12-18.
export const ALPACA = {
  sandbox: "https://broker-api.sandbox.alpaca.markets",
  authSandbox: "https://authx.sandbox.alpaca.markets",
  keyEnv: "ALPACA_BROKER_KEY_ID",
  secretEnv: "ALPACA_BROKER_SECRET_KEY",
  authEnv: "ALPACA_BROKER_AUTH",
} as const;
// A token is used until this long before it runs out, then a new one is asked for.
export const ALPACA_TOKEN_MARGIN_SECONDS = 60;

// One adapter per kind of move, each with its own client behind the lock, since the lock matches
// an adapter's id exactly: opening the test account and linking its bank; ACH in and out and
// Alpaca's FDIC Bank Sweep; buys. CONNECTORS_KILLED stops each by its id.
export const ALPACA_ADAPTERS = {
  account: "alpaca_sandbox",
  funding: "alpaca_sandbox_funding",
  orders: "alpaca_sandbox_orders",
} as const;

// Alpaca's event streams (SSE Events, and each stream's reference page): the account stream takes
// since_ulid and its events carry event_ulid; the funding and trade streams (v2) take since_id, a
// ULID, and carry event_id. The legacy transfer stream answers 410 to new partners, so funding
// events come from the v2 funding stream.
export const ALPACA_STREAMS = {
  accounts: { path: "/v1/events/accounts/status", since: "since_ulid", id: "event_ulid" },
  funding: { path: "/v2/events/funding/status", since: "since_id", id: "event_id" },
  trades: { path: "/v2/events/trades", since: "since_id", id: "event_id" },
} as const;
export type AlpacaStream = keyof typeof ALPACA_STREAMS;

// How long a partner's event id is remembered (connector_webhook_events), so a repeat changes
// nothing: far longer than a read goes back.
export const CONNECTOR_EVENT_DAYS = 30;
// One read of one stream: it stops after this long or this many events, whichever comes first, and
// closes the connection itself (a stream with no end date never ends). Repeats aren't counted, so
// a read that starts a few minutes back (ALPACA_REWIND_MINUTES) still moves on.
export const ALPACA_READ_SECONDS = 20;
export const ALPACA_READ_EVENTS = 500;
// A stream read for the first time starts this many days back: with no start, Alpaca sends no
// history at all.
export const ALPACA_FIRST_READ_DAYS = 7;
// Each later read starts this many minutes before the last event read, as Alpaca advises (SSE
// Events, Message Ordering): events are in order per account only, and one made in the same
// moment can sort below the last one read. The repeats are dropped (connector_webhook_events).
export const ALPACA_REWIND_MINUTES = 5;
// An event Jane can't apply yet (a transfer or bank link it hasn't stored, a move whose run hasn't
// saved its reference, an account while one is being opened) keeps the cursor before it while it
// is younger than this, so the next read tries it again; after that it is passed over. An account
// in no person's vault holds nothing otherwise: the streams carry every account Alpaca has under
// the founders' keys (firm accounts, the contract run's), and those aren't Jane's.
export const ALPACA_HOLD_MINUTES = 60;
// After Jane has sent a transfer or an order, it asks Alpaca to take it back while this window
// lasts. Best effort: Alpaca may already have settled it, and then the cancel says no.
export const ALPACA_CANCEL_MINUTES = 15;
// The transfers a person's vault keeps (src/lib/connectors/alpaca/vault.ts): past this, the oldest
// finished ones are dropped. A test account makes a handful.
export const ALPACA_VAULT_TRANSFERS = 100;
// Reading one transfer back from the account's list (there is no single-transfer read), a page of
// 100 at a time: List Transfers gives no default, most or order, so Jane pages on until it finds
// the transfer, a page comes back empty or it has read this many pages.
export const ALPACA_TRANSFER_PAGES = 5;
