import { createHash } from "node:crypto";
import { isIPv4 } from "node:net";
import {
  ALPACA,
  ALPACA_ADAPTERS,
  ALPACA_STREAMS,
  ALPACA_TOKEN_MARGIN_SECONDS,
  ALPACA_TRANSFER_PAGES,
  type AlpacaStream,
} from "@/config/connectors";
import { OUTSIDE_CALL_TIMEOUT_MS } from "@/config/outside-calls";
import { refuseCrypto } from "@/lib/brokerage/partner";
import { guardedFetch } from "../contract/guard";
import { gatedPartner } from "../gate";
import type { TestIdentity } from "./identity";

// Alpaca's Broker API sandbox, the calls step 302 makes (docs.alpaca.markets, read 2026-12-18:
// Create an Account, Get an Account, Update an Account, Create an ACH Relationship, Request a New
// Transfer, Request to Close a Transfer, List Transfers, Create an Order for an Account, Get an
// Order by Client Order ID, Cancel an Order, List APR Tiers and the event streams). It signs in
// with the correspondent's two values, read from the environment it is handed at each call: client
// credentials traded for a token, or legacy keys sent as HTTP Basic auth ("Signing in", below).
// guardedFetch is its only fetch, so Alpaca's two sandbox hosts are its only hosts. Restored from
// b4adeb942 (Lean cut 8, #2473) by the founders' decision of 2026-12-18, and grown from a buy and a
// cancel to every call the sandbox adapter makes.
//
// The client is made and wrapped in one expression (alpacaSandbox, below), so no code holds it
// unwrapped: every call but the two reads it names works only inside the pipeline's grant for that
// adapter, and never for a trial person (gatedPartner in ../gate.ts). What comes back is Alpaca's
// ids and statuses only; an error carries an HTTP status and a code of ours, never Alpaca's words,
// a key, a token or what was sent.

type Env = Record<string, string | undefined>;

export class AlpacaError extends Error {
  constructor(
    readonly status: number | null,
    readonly code: string,
    // Alpaca's own numeric error code, when its answer had one (e.g. 42210000).
    readonly partnerCode: number | null = null,
  ) {
    super(`Alpaca request failed: ${code}${status ? ` (HTTP ${status})` : ""}`);
    this.name = "AlpacaError";
  }
}

// Alpaca's limit on a transfer's Idempotency-Key (Request a New Transfer): a longer one is a 400.
export const IDEMPOTENCY_KEY_MAX = 36;

// No answer Jane can read: a timeout, a dropped connection, a 5xx, or a success whose body isn't
// what Alpaca documents. What was sent may have been done all the same: Alpaca says a transfer is
// safely sent again under the same Idempotency-Key "on timeouts, network errors, or 5xx responses"
// (Request a New Transfer), and an order is never sent again or taken as cancelled until Alpaca
// says so (Broker API Trading FAQ). NO_TOKEN is never unanswered: without a token, nothing reached
// the Broker API, or it had already refused the call with a 401.
export function unanswered(error: unknown): boolean {
  if (error instanceof AlpacaError) {
    if (error.code === "NO_TOKEN") return false;
    return error.code === "BAD_RESPONSE" || (error.status !== null && error.status >= 500);
  }
  return (
    error instanceof TypeError ||
    (error instanceof DOMException && ["TimeoutError", "AbortError"].includes(error.name))
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A ULID, as the streams' event ids are (Crockford's base 32).
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const CLIENT_ORDER_ID = /^[A-Za-z0-9_-]{1,128}$/;
const TICKER = /^[A-Z][A-Z.]{0,9}$/;

const checkIds = (...ids: string[]) => {
  if (!ids.every((id) => UUID.test(id))) throw new AlpacaError(null, "BAD_ID");
};

// --- What Jane keeps of an answer: ids and statuses ----------------------------------------------

export type AlpacaAccount = { id: string; number: string | null; status: string };
export type AlpacaRelationship = { id: string; status: string };
export type AlpacaTransfer = { id: string; status: string; replayed: boolean };
// With how much of the buy Alpaca filled (filled_qty), read only to settle a cancel and never kept:
// null when Alpaca doesn't say, or says it in a shape the order schema doesn't give.
export type AlpacaOrder = {
  id: string;
  clientOrderId: string | null;
  status: string;
  filledQty: number | null;
};
// A tier by name only: its rate is never read, kept or shown.
export type AprTier = { name: string; isDefault: boolean };

// Where a read of an event stream starts: from an event id, by the stream's own parameter
// (since_id or since_ulid, which the reference pages give only as a ULID); from a time, by since as
// RFC3339, which SSE Events documents for a restart; or, the first time, from a day, by since as
// each stream's reference page gives it (YYYY-MM-DD).
export type StreamStart = { cursor: string } | { time: Date } | { day: string };

// A time as SSE Events reads since: RFC3339, in UTC, to the second (the fraction dropped, so never
// later). "Z", so there is no "+" for a query to read as a space.
function sinceTime(time: Date): string {
  const text = Number.isFinite(time.getTime()) ? `${time.toISOString().slice(0, 19)}Z` : "";
  if (!RFC3339.test(text)) throw new AlpacaError(null, "BAD_TIME");
  return text;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;
// A quantity as the order schema types filled_qty (a decimal string): anything else is null.
const DECIMAL = /^\d+(?:\.\d+)?$/;
const quantity = (value: unknown): number | null =>
  typeof value === "string" && DECIMAL.test(value) ? Number(value) : null;
const badResponse = () => new AlpacaError(null, "BAD_RESPONSE");

function idAndStatus(json: unknown): { id: string; status: string; r: Record<string, unknown> } {
  const r = record(json);
  const id = text(r.id);
  const status = text(r.status);
  if (!id || !UUID.test(id) || !status) throw badResponse();
  return { id, status, r };
}

export function parseAccount(json: unknown): AlpacaAccount {
  const { id, status, r } = idAndStatus(json);
  return { id, number: text(r.account_number), status: status.toUpperCase() };
}

export function parseRelationship(json: unknown): AlpacaRelationship {
  const { id, status } = idAndStatus(json);
  return { id, status: status.toUpperCase() };
}

export function parseTransfer(json: unknown): Omit<AlpacaTransfer, "replayed"> {
  const { id, status } = idAndStatus(json);
  return { id, status: status.toUpperCase() };
}

export function parseOrder(json: unknown): AlpacaOrder {
  const { id, status, r } = idAndStatus(json);
  return {
    id,
    clientOrderId: text(r.client_order_id),
    status: status.toLowerCase(),
    filledQty: quantity(r.filled_qty),
  };
}

// The account's own name, from Get an Account's identity: what a bank link's owner name must
// equal. Nothing else of the identity is read.
export function parseOwnerName(json: unknown): string {
  const identity = record(record(json).identity);
  const given = text(identity.given_name);
  const family = text(identity.family_name);
  if (!given || !family) throw badResponse();
  return `${given} ${family}`;
}

// "Returns a list of APR tiers or none if no tiers are available": none's shape isn't shown, so an
// empty list, null and no list at all all read as none.
export function parseTiers(json: unknown): AprTier[] {
  const tiers = record(json).apr_tiers;
  if (!Array.isArray(tiers)) return [];
  return tiers.flatMap((tier) => {
    const name = text(record(tier).name);
    return name ? [{ name, isDefault: record(tier).is_default === true }] : [];
  });
}

// cash_interest.USD.status after an enrollment (PENDING_CHANGE until Alpaca's day's cycle).
export function parseSweepStatus(json: unknown): string | null {
  const usd = record(record(record(json).cash_interest).USD);
  return text(usd.status)?.toUpperCase() ?? null;
}

// --- What Jane sends -----------------------------------------------------------------------------

// An agreement as the consent record keeps it (step 309): which document, when, from where, and
// the partner's revision.
export type AgreementSigned = { agreement: string; signedAt: Date; ip: string; revision: string };

// A revision as Create an Account documents it: "XX.YYYY.MM", a revision number, the year and the
// month. One Alpaca doesn't know is still its 422 (Agreement types changelog, 2026-11-18); this
// only keeps a malformed one from being sent at all.
const REVISION = /^\d{2}\.\d{4}\.(?:0[1-9]|1[0-2])$/;
export const revisionValid = (revision: string): boolean => REVISION.test(revision);

// Create an Account for a test identity: contact, identity, the four disclosure answers and each
// agreement with its signed_at, ip_address and revision, always sent (Alpaca uses its active
// revision when none is, and an unknown one is a 422). US equities only, never crypto. A true
// disclosure answer is Alpaca's documented way to reach ACTION_REQUIRED. No account type and no
// cash_interest: Alpaca opens its default, an individual taxable account, and the sweep is a move
// of its own, with the person's yes.
export function accountBody(
  identity: TestIdentity,
  agreements: readonly AgreementSigned[],
  { trueDisclosure }: { trueDisclosure: boolean },
) {
  if (agreements.length === 0) throw new AlpacaError(null, "NO_AGREEMENTS");
  for (const a of agreements) {
    // Alpaca's schema types ip_address as IPv4 (a question for the partner call).
    if (!/^[a-z_]{1,64}$/.test(a.agreement) || !revisionValid(a.revision) || !isIPv4(a.ip)) {
      throw new AlpacaError(null, "BAD_AGREEMENT");
    }
  }
  return {
    contact: { email_address: identity.email, ...identity.address },
    identity: {
      given_name: identity.givenName,
      family_name: identity.familyName,
      date_of_birth: identity.dateOfBirth,
      tax_id: identity.taxId,
      tax_id_type: "USA_SSN",
      country_of_citizenship: "USA",
      country_of_birth: "USA",
      country_of_tax_residence: "USA",
      funding_source: ["employment_income"],
    },
    disclosures: {
      is_control_person: false,
      is_affiliated_exchange_or_finra: false,
      is_politically_exposed: trueDisclosure,
      immediate_family_exposed: false,
    },
    agreements: agreements.map((a) => ({
      agreement: a.agreement,
      signed_at: a.signedAt.toISOString(),
      ip_address: a.ip,
      revision: a.revision,
    })),
    enabled_assets: ["us_equity"],
  };
}
export type AccountBody = ReturnType<typeof accountBody>;

// Create an ACH Relationship with typed test numbers: never a Plaid processor token.
export const relationshipBody = (
  ownerName: string,
  bank: { routing: string; account: string },
) => ({
  account_owner_name: ownerName,
  bank_account_type: "CHECKING",
  bank_account_number: bank.account,
  bank_routing_number: bank.routing,
});
export type RelationshipBody = ReturnType<typeof relationshipBody>;

// Request a New Transfer by ACH: the amount as a decimal string of dollars and cents.
export function transferBody(move: {
  relationshipId: string;
  amountCents: number;
  direction: "INCOMING" | "OUTGOING";
}) {
  if (!Number.isSafeInteger(move.amountCents) || move.amountCents <= 0) {
    throw new AlpacaError(null, "BAD_AMOUNT");
  }
  return {
    transfer_type: "ach",
    relationship_id: move.relationshipId,
    amount: (move.amountCents / 100).toFixed(2),
    direction: move.direction,
  };
}
export type TransferBody = ReturnType<typeof transferBody>;

// A market buy by dollar amount for the day, with Jane's own client_order_id so a retry finds it
// rather than buying twice. Crypto never gets this far (spec step 161), and Alpaca takes dollar
// amounts from $1.
export function orderBody(order: { symbol: string; amountCents: number; clientOrderId: string }) {
  refuseCrypto([
    {
      accountId: "",
      ticker: order.symbol,
      securityName: order.symbol,
      side: "buy",
      amountCents: order.amountCents,
    },
  ]);
  if (!TICKER.test(order.symbol)) throw new AlpacaError(null, "BAD_TICKER");
  if (!Number.isSafeInteger(order.amountCents) || order.amountCents < 100) {
    throw new AlpacaError(null, "BAD_AMOUNT");
  }
  if (!CLIENT_ORDER_ID.test(order.clientOrderId)) throw new AlpacaError(null, "BAD_ID");
  return {
    symbol: order.symbol,
    notional: (order.amountCents / 100).toFixed(2),
    side: "buy",
    type: "market",
    time_in_force: "day",
    client_order_id: order.clientOrderId,
  };
}
export type OrderBody = ReturnType<typeof orderBody>;

// Enrolling in Alpaca's FDIC Bank Sweep with an explicit tier, and no status (Update an Account).
export const sweepBody = (tierName: string) => ({
  cash_interest: { USD: { apr_tier_name: tierName } },
});

// --- Signing in ----------------------------------------------------------------------------------

// How the two values are sent (ALPACA.authEnv, Authentication, read 2026-12-19). Empty: they are a
// client ID and a client secret, traded for a token (client credentials, the way Alpaca recommends
// and the one its dashboard gives now). "legacy": they are a key ID and a secret key, sent as HTTP
// Basic auth. The values can't say which by themselves (a client ID is 20 to 32 of A-Z and 0-9,
// and so is a key ID), so the setting says it. Anything else is null, and nothing is sent.
export type AlpacaAuth = "client_credentials" | "legacy";
export function alpacaAuth(env: Env): AlpacaAuth | null {
  const value = env[ALPACA.authEnv]?.trim().toLowerCase() ?? "";
  if (value === "") return "client_credentials";
  return value === "legacy" ? "legacy" : null;
}

type Keys = { key: string; secret: string; auth: AlpacaAuth };
// after401: the token was asked for because the Broker API refused the one before it with a 401.
type Token = { value: string; until: number; after401: boolean };

// Tokens in memory, one per pair of values, and the token request a pair has in flight, which calls
// made at once share. Each is found by a digest of the pair, so no map holds the secret.
const tokens = new Map<string, Token>();
const asking = new Map<string, Promise<Token>>();
const pairOf = ({ key, secret }: Keys) =>
  createHash("sha256")
    .update(JSON.stringify([key, secret]))
    .digest("hex");

// A bearer token as RFC 6750 writes one: nothing else is put in a header.
const BEARER = /^[A-Za-z0-9\-._~+/]+=*$/;

// The pair's token: the one in memory while it has time left, else a new one. Never a token per
// call: while a token request is in flight, every call that needs one waits for it. A request that
// fails is forgotten, so the next call asks again.
function tokenFor(keys: Keys, send: typeof fetch, after401 = false): Promise<Token> {
  const pair = pairOf(keys);
  const kept = tokens.get(pair);
  if (kept && Date.now() < kept.until) return Promise.resolve(kept);
  let ask = asking.get(pair);
  if (!ask) {
    ask = newToken(keys, send, after401)
      .then((token) => {
        tokens.set(pair, token);
        return token;
      })
      .finally(() => asking.delete(pair));
    asking.set(pair, ask);
  }
  return ask;
}

// A token the Broker API refused leaves memory, unless a newer one has already taken its place.
function dropToken(keys: Keys, value: string) {
  const pair = pairOf(keys);
  if (tokens.get(pair)?.value === value) tokens.delete(pair);
}

// Alpaca's token request (Authentication, and its Issue tokens reference): the client ID and secret
// in the form body, the only place Alpaca takes the secret (client_secret_post), never a header or
// the URL. Anything but a 2xx with a Bearer token is NO_TOKEN, with the HTTP status if there was
// one, and nothing of what Alpaca said.
async function newToken(
  { key, secret }: Keys,
  send: typeof fetch,
  after401: boolean,
): Promise<Token> {
  const asked = Date.now();
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: key,
    client_secret: secret,
  });
  const response = await send(`${ALPACA.authSandbox}/v1/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: body.toString(),
    redirect: "error",
    signal: AbortSignal.timeout(OUTSIDE_CALL_TIMEOUT_MS),
  }).catch((error: unknown) => {
    // No answer at all (a dropped connection, a timeout) is NO_TOKEN; the guard's refusal stays its
    // own.
    throw unanswered(error) ? new AlpacaError(null, "NO_TOKEN") : error;
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new AlpacaError(response.status, "NO_TOKEN");
  }
  const json = record(await response.json().catch(() => null));
  const value = text(json.access_token);
  const expires = json.expires_in;
  const seconds = typeof expires === "number" ? expires : 0;
  const bearer = text(json.token_type)?.toLowerCase() === "bearer";
  if (!value || !BEARER.test(value) || !bearer || !(seconds > 0)) {
    throw new AlpacaError(null, "NO_TOKEN");
  }
  // Used until shortly before it runs out (ALPACA_TOKEN_MARGIN_SECONDS early, or halfway for a
  // token that lasts less than twice that), counted from when it was asked for, so never late.
  const life = Math.max(seconds - ALPACA_TOKEN_MARGIN_SECONDS, seconds / 2);
  return { value, until: asked + life * 1000, after401 };
}

// --- The client ----------------------------------------------------------------------------------

type Request = { body?: unknown; idempotencyKey?: string; signal?: AbortSignal };

class AlpacaClient {
  readonly #env: Env;
  readonly #send: typeof fetch;

  constructor({ env, send }: { env: Env; send?: typeof fetch }) {
    this.#env = env;
    this.#send = guardedFetch(send);
  }

  // The two values and how they are sent, or NOT_CONFIGURED before anything is sent.
  #keys(): Keys {
    const key = this.#env[ALPACA.keyEnv]?.trim();
    const secret = this.#env[ALPACA.secretEnv]?.trim();
    const auth = alpacaAuth(this.#env);
    if (!key || !secret || !auth) throw new AlpacaError(null, "NOT_CONFIGURED");
    return { key, secret, auth };
  }

  // A call to the Broker API, signed in. With a token, a 401 gets one new token and one retry: the
  // token may have been revoked or run out early, and a 401 means Alpaca didn't act, so the call
  // can't be done twice. A second 401 is the answer. So is a 401 for a token asked for after a 401:
  // that token is kept until it runs out. So a pair the Broker API keeps refusing costs at most two
  // token requests per token's life, never one per call. Legacy keys get no retry.
  async #request(method: string, path: string, request: Request = {}): Promise<Response> {
    const keys = this.#keys();
    if (keys.auth === "legacy") {
      const basic = Buffer.from(`${keys.key}:${keys.secret}`).toString("base64");
      return this.#call(method, path, request, `Basic ${basic}`);
    }
    const token = await tokenFor(keys, this.#send);
    const response = await this.#call(method, path, request, `Bearer ${token.value}`);
    if (response.status !== 401 || token.after401) return response;
    await response.body?.cancel().catch(() => undefined);
    dropToken(keys, token.value);
    const again = await tokenFor(keys, this.#send, true);
    return this.#call(method, path, request, `Bearer ${again.value}`);
  }

  // One request to the Broker API, with the authorization header #request gives it.
  #call(method: string, path: string, request: Request, authorization: string): Promise<Response> {
    const headers: Record<string, string> = {
      authorization,
      accept:
        path.startsWith("/v1/events/") || path.startsWith("/v2/events/")
          ? "text/event-stream"
          : "application/json",
    };
    if (request.body !== undefined) headers["content-type"] = "application/json";
    if (request.idempotencyKey) headers["idempotency-key"] = request.idempotencyKey;
    // The sandbox host, always: nothing here may reach Alpaca's production host.
    return this.#send(`${ALPACA.sandbox}${path}`, {
      method,
      headers,
      ...(request.body !== undefined && { body: JSON.stringify(request.body) }),
      redirect: "error",
      signal: request.signal ?? AbortSignal.timeout(OUTSIDE_CALL_TIMEOUT_MS),
    });
  }

  // The answer's JSON, or an error with its status and Alpaca's numeric code: never its message.
  async #json(response: Response): Promise<unknown> {
    const json: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code = record(json).code;
      throw new AlpacaError(response.status, "REFUSED", typeof code === "number" ? code : null);
    }
    if (json === null) throw badResponse();
    return json;
  }

  // --- Reads: nothing about a person, so named as reads when wrapped --------------------------

  async aprTiers(): Promise<AprTier[]> {
    return parseTiers(await this.#json(await this.#request("GET", "/v1/cash_interest/apr_tiers")));
  }

  // One read of an event stream from where `from` says: the body, for ./events.ts (and the
  // contract run) to read until its deadline and close.
  async openStream(
    stream: AlpacaStream,
    from: StreamStart,
    signal: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>> {
    const { path, since } = ALPACA_STREAMS[stream];
    let query: string;
    if ("cursor" in from) {
      if (!ULID.test(from.cursor)) throw new AlpacaError(null, "BAD_ID");
      query = `${since}=${from.cursor}`;
    } else if ("time" in from) {
      query = `since=${sinceTime(from.time)}`;
    } else {
      if (!DAY.test(from.day)) throw new AlpacaError(null, "BAD_DAY");
      query = `since=${from.day}`;
    }
    const response = await this.#request("GET", `${path}?${query}`, { signal });
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new AlpacaError(response.status, "REFUSED");
    }
    return response.body;
  }

  // --- Acting: inside the grant only --------------------------------------------------------------

  async openAccount(body: AccountBody): Promise<AlpacaAccount> {
    return parseAccount(await this.#json(await this.#request("POST", "/v1/accounts", { body })));
  }

  async accountOwnerName(accountId: string): Promise<string> {
    checkIds(accountId);
    return parseOwnerName(
      await this.#json(await this.#request("GET", `/v1/accounts/${accountId}`)),
    );
  }

  // The account's status (Get an Account): how the contract run waits for ACTIVE.
  async accountStatus(accountId: string): Promise<string> {
    checkIds(accountId);
    const json = await this.#json(await this.#request("GET", `/v1/accounts/${accountId}`));
    return parseAccount(json).status;
  }

  async linkBank(accountId: string, body: RelationshipBody): Promise<AlpacaRelationship> {
    checkIds(accountId);
    const path = `/v1/accounts/${accountId}/ach_relationships`;
    const response = await this.#request("POST", path, { body });
    // "The account already has an active relationship."
    if (response.status === 409) {
      await response.body?.cancel().catch(() => undefined);
      throw new AlpacaError(409, "ALREADY_LINKED");
    }
    return parseRelationship(await this.#json(response));
  }

  async releaseTransfer(
    accountId: string,
    body: TransferBody,
    idempotencyKey: string,
  ): Promise<AlpacaTransfer> {
    checkIds(accountId, body.relationship_id);
    if (!idempotencyKey || idempotencyKey.length > IDEMPOTENCY_KEY_MAX) {
      throw new AlpacaError(null, "BAD_KEY");
    }
    const path = `/v1/accounts/${accountId}/transfers`;
    const response = await this.#request("POST", path, { body, idempotencyKey });
    const transfer = parseTransfer(await this.#json(response));
    return { ...transfer, replayed: response.headers.get("idempotency-replayed") === "true" };
  }

  // A transfer's status from the account's list (there is no single-transfer read), or null. List
  // Transfers documents no default, most or order for a page, so it is read 100 at a time, each
  // page from where the last one ended, until the transfer is found, a page comes back empty or
  // ALPACA_TRANSFER_PAGES pages have been read.
  async transferStatus(accountId: string, transferId: string): Promise<string | null> {
    checkIds(accountId, transferId);
    let offset = 0;
    for (let page = 0; page < ALPACA_TRANSFER_PAGES; page += 1) {
      const query = offset === 0 ? "limit=100" : `limit=100&offset=${offset}`;
      const path = `/v1/accounts/${accountId}/transfers?${query}`;
      const list = await this.#json(await this.#request("GET", path));
      if (!Array.isArray(list)) throw badResponse();
      const found = list.find((t) => record(t).id === transferId);
      if (found) return text(record(found).status)?.toUpperCase() ?? null;
      if (list.length === 0) return null;
      offset += list.length;
    }
    return null;
  }

  // Request to Close a Transfer: true when Alpaca took the request (200), false otherwise. Taken
  // isn't closed: the docs call it a request, so the caller reads the transfer back (./rail.ts).
  async cancelTransfer(accountId: string, transferId: string): Promise<boolean> {
    checkIds(accountId, transferId);
    const path = `/v1/accounts/${accountId}/transfers/${transferId}`;
    const response = await this.#request("DELETE", path);
    await response.body?.cancel().catch(() => undefined);
    return response.ok;
  }

  async enrollSweep(accountId: string, tierName: string): Promise<string | null> {
    checkIds(accountId);
    const body = sweepBody(tierName);
    const json = await this.#json(
      await this.#request("PATCH", `/v1/accounts/${accountId}`, { body }),
    );
    return parseSweepStatus(json);
  }

  // A buy, sent once. With no answer Jane can read (unanswered: a timeout, a dropped connection, a
  // 5xx), Alpaca may have the order, and says never to send it again or to take it as cancelled
  // until it says so: it is read back by Jane's own client_order_id instead, and when Alpaca has
  // none yet the answer is NO_ANSWER, never "no order". Anything else with an HTTP status (a 4xx)
  // is Alpaca's refusal: there is no order.
  async placeOrder(accountId: string, body: OrderBody): Promise<AlpacaOrder> {
    checkIds(accountId);
    const path = `/v1/trading/accounts/${accountId}/orders`;
    try {
      return parseOrder(await this.#json(await this.#request("POST", path, { body })));
    } catch (error) {
      if (!unanswered(error)) throw error;
      const found = await this.orderByClientId(accountId, body.client_order_id).catch(() => null);
      if (found) return found;
      throw new AlpacaError(null, "NO_ANSWER");
    }
  }

  // Get an Order by Client Order ID: how Jane finds an order it may have placed (after a timeout
  // Alpaca says never to place it again), or null when Alpaca has none.
  async orderByClientId(accountId: string, clientOrderId: string): Promise<AlpacaOrder | null> {
    checkIds(accountId);
    if (!CLIENT_ORDER_ID.test(clientOrderId)) throw new AlpacaError(null, "BAD_ID");
    const query = `client_order_id=${encodeURIComponent(clientOrderId)}`;
    const path = `/v1/trading/accounts/${accountId}/orders:by_client_order_id?${query}`;
    const response = await this.#request("GET", path);
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    return parseOrder(await this.#json(response));
  }

  // Cancel an Order: 204 when Alpaca took the request, 422 when the order can't be cancelled any
  // more. Taken isn't cancelled (the order can wait in pending_cancel, and a cancel can still come
  // too late): the caller reads the order back (./connector.ts).
  async cancelOrder(accountId: string, orderId: string): Promise<boolean> {
    checkIds(accountId, orderId);
    const path = `/v1/trading/accounts/${accountId}/orders/${orderId}`;
    const response = await this.#request("DELETE", path);
    await response.body?.cancel().catch(() => undefined);
    if (response.ok) return true;
    if (response.status === 422) return false;
    throw new AlpacaError(response.status, "REFUSED");
  }
}

// One adapter's client, behind the lock under that adapter's id (the lock matches ids exactly), and
// only one of Alpaca's three: under any other id, another adapter's grant would open Alpaca's
// calls. Every call needs the pipeline's grant naming it, but the two reads, which say nothing
// about a person (the sweep's tiers, an event stream). Whoever calls a read holds the trial rule:
// the sweep's act runs inside the pipeline's grant, and the events cron for no one person.
const ALPACA_IDS: readonly string[] = Object.values(ALPACA_ADAPTERS);

export function alpacaSandbox(id: string, options: { env: Env; send?: typeof fetch }) {
  if (!ALPACA_IDS.includes(id)) throw new Error(`Not one of Alpaca's sandbox adapters: ${id}`);
  return gatedPartner(id, new AlpacaClient(options), { reads: ["aprTiers", "openStream"] });
}
export type AlpacaSandbox = ReturnType<typeof alpacaSandbox>;
