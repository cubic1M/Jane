import {
  ALPACA,
  ALPACA_ADAPTERS,
  ALPACA_FIRST_READ_DAYS,
  ALPACA_HOLD_MINUTES,
  ALPACA_READ_EVENTS,
  ALPACA_READ_SECONDS,
  ALPACA_REWIND_MINUTES,
  ALPACA_STREAMS,
  type AlpacaStream,
} from "@/config/connectors";
import { adaptersKilled, killed } from "@/config/kill-switches";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { log } from "@/lib/log";
import { freshSwitches } from "@/lib/ops-switches";
import { systemDb } from "@/lib/system-db";
import { isTrialUser } from "@/lib/trial-ids";
import { moveOn, oncePerEvent, type Delivery } from "../events";
import type { ConnectorStatus } from "../pipeline";
import { coreOn } from "../registry";
import { refOf } from "../sandbox/shared";
import type { PartnerEvent } from "../types";
import { AlpacaError, alpacaAuth, alpacaSandbox, type StreamStart } from "./api";
import { changeVault, sweepRef, vaultOwner, type Vault } from "./vault";

// Alpaca's event streams, read by the events cron (src/app/api/cron/alpaca-events): the account
// stream (approvals, and Alpaca's FDIC Bank Sweep enrollments), the funding stream (transfers and
// bank links) and the trade stream (orders), each from the cursor stored in its own row of
// connector_event_cursors. Each event is applied once (../events.ts) to the person's vault (its
// statuses) and to their move through the pipeline (applyPartnerEvent). One about something Jane
// hasn't stored yet (a run that hasn't saved Alpaca's answer) keeps the cursor before it, so the
// next read tries it again, for ALPACA_HOLD_MINUTES; one about an account in no person's vault is
// not Jane's, and is counted, not held. Each later read starts ALPACA_REWIND_MINUTES before the
// last event read, as Alpaca advises, and the repeats are dropped. Each read stops after
// ALPACA_READ_SECONDS or ALPACA_READ_EVENTS new events and closes the connection itself: a stream
// with no end date never ends.
// Nothing runs unless the core's switch is on and both keys are set, and nothing is read while any
// of Alpaca's adapters is killed. Alpaca's own words (a status's reason) are never kept: what a
// person reads is Jane's.

const WHY = "Alpaca's sandbox events: where each stream was read up to, no person in it";
const OPENING = "Alpaca's sandbox events: whether a test account is being opened, no person in it";
const CONNECTOR = ALPACA_ADAPTERS.account;
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

type Env = Record<string, string | undefined>;
type Json = Record<string, unknown>;

// --- Where a read starts --------------------------------------------------------------------------

// Every event id is a ULID: its first ten characters are its time, in milliseconds, in Crockford's
// base 32 (Alpaca's examples agree: 01F84ZC0H0Q1QN7XPNWX44HF5J is 2021-06-14T09:59:15.232Z).
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function ulidTime(id: string): number {
  let ms = 0;
  for (const char of id.slice(0, 10)) ms = ms * 32 + CROCKFORD.indexOf(char);
  return ms;
}

// The lowest ULID of a millisecond: its time, then a random part of zeros.
export function ulidAt(ms: number): string {
  let time = "";
  let rest = Math.max(0, Math.floor(ms));
  for (let i = 0; i < 10; i += 1) {
    time = CROCKFORD.charAt(rest % 32) + time;
    rest = Math.floor(rest / 32);
  }
  return `${time}${"0".repeat(16)}`;
}

// Where a later read starts: ALPACA_REWIND_MINUTES before the last event read, by the time in that
// event's own id, so never after it. Alpaca orders events per account only, and an event made in
// the same moment can sort below the last one read: it advises starting a few minutes back and
// dropping the repeats (SSE Events, Message Ordering). That id names no event: the reference pages
// give since_id and since_ulid only as a ULID, and SSE Events shows a restart by since, a time. The
// founders' contract run tries both (../contract/alpaca.ts); if Alpaca refuses the id or sends
// nothing from it, later reads move to the time ({ time } in ./api.ts), ALPACA_REWIND_MINUTES before
// the earlier of the event's at and its id's time.
export const rewound = (cursor: string): string =>
  ulidAt(ulidTime(cursor) - ALPACA_REWIND_MINUTES * MINUTE);

// Whether an event's id is one Jane can keep a cursor at: a ULID, as every stream's are.
export const isEventId = (id: unknown): id is string => typeof id === "string" && ULID.test(id);

// --- The stream's lines (Server-Sent Events) -----------------------------------------------------

// What a stream says: an event's JSON, that it dropped events because Jane read too slowly, or that
// it hit an error and is closing. Heartbeats and anything else are nothing.
export type StreamItem = { kind: "event"; json: unknown } | { kind: "dropped" } | { kind: "error" };

// Lines in, items out, however the bytes were cut into chunks. Alpaca's pages show both `data: {…}`
// lines with a blank line after each event and bare JSON objects, one a line; both are read.
export class StreamLines {
  #rest = "";
  #data: string[] = [];

  push(chunk: string): StreamItem[] {
    const lines = (this.#rest + chunk).split("\n");
    this.#rest = lines.pop() ?? "";
    return lines.flatMap((line) => this.#line(line.endsWith("\r") ? line.slice(0, -1) : line));
  }

  end(): StreamItem[] {
    const last = this.#rest;
    this.#rest = "";
    return [...(last ? this.#line(last) : []), ...this.#dispatch()];
  }

  #dispatch(): StreamItem[] {
    if (this.#data.length === 0) return [];
    const text = this.#data.join("\n");
    this.#data = [];
    try {
      return [{ kind: "event", json: JSON.parse(text) as unknown }];
    } catch {
      return [];
    }
  }

  #line(line: string): StreamItem[] {
    if (line === "") return this.#dispatch();
    if (line.startsWith(":")) {
      const comment = line.slice(1).trim().toLowerCase();
      if (comment.startsWith("you are reading too slowly")) return [{ kind: "dropped" }];
      if (comment === "internal server error") return [{ kind: "error" }];
      return [];
    }
    if (line.startsWith("data:")) {
      const value = line.slice(5);
      this.#data.push(value.startsWith(" ") ? value.slice(1) : value);
      return [];
    }
    if (line.startsWith("{") && this.#data.length === 0) {
      this.#data.push(line);
      return this.#dispatch();
    }
    // event:, id:, retry: and anything else.
    return [];
  }
}

// --- What an event means for a move, in Jane's words ---------------------------------------------

const upper = (value: unknown) => (typeof value === "string" ? value.trim().toUpperCase() : "");
const lower = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : "");
const record = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};

type Outcome = PartnerEvent["outcome"];
type Meaning = { outcome: Outcome; note: string } | null;

// Something that didn't hold: a failure while it waits, and taken back once it was done.
const fallen = (status: ConnectorStatus, note: string, after: string): Meaning =>
  status === "succeeded" || status === "handed_off"
    ? { outcome: "undone", note: after }
    : { outcome: "failed", note };

// The test account (the account stream's status_to).
export function accountMeaning(statusTo: string, status: ConnectorStatus): Meaning {
  switch (statusTo) {
    case "APPROVED":
    case "ACTIVE":
      return { outcome: "done", note: "Alpaca's sandbox approved the test account." };
    case "REJECTED":
    case "SUBMISSION_FAILED":
      return fallen(
        status,
        "Alpaca's sandbox didn't approve the test account.",
        "Alpaca's sandbox closed the test account.",
      );
    case "ACCOUNT_CLOSED":
      return { outcome: "undone", note: "Alpaca's sandbox closed the test account." };
    case "ACTION_REQUIRED":
      return {
        outcome: "info",
        note: "Alpaca's sandbox needs more before it approves the test account.",
      };
    default:
      return statusTo
        ? { outcome: "info", note: "Alpaca's sandbox is still reviewing the test account." }
        : null;
  }
}

// The test bank link (the funding stream's BankRelationship).
export function bankMeaning(statusTo: string, status: ConnectorStatus): Meaning {
  switch (statusTo) {
    case "APPROVED":
      return { outcome: "done", note: "Alpaca's sandbox approved the test bank link." };
    case "REJECTED":
      return fallen(
        status,
        "Alpaca's sandbox didn't approve the test bank link.",
        "Alpaca's sandbox closed the test bank link.",
      );
    case "CANCELED":
      return { outcome: "undone", note: "Alpaca's sandbox closed the test bank link." };
    default:
      return statusTo
        ? { outcome: "info", note: "The test bank link is still being checked." }
        : null;
  }
}

// A transfer (the funding stream's Transfer). COMPLETE settles it; REJECTED, CANCELED and EXPIRED
// fail it while it waits; RETURNED (an ACH return) fails it while it waits and reverses it once it
// was done. No journals.
export function transferMeaning(statusTo: string, status: ConnectorStatus): Meaning {
  switch (statusTo) {
    case "COMPLETE":
      return { outcome: "done", note: "The sandbox transfer went through." };
    case "REJECTED":
    case "CANCELED":
    case "EXPIRED":
      return { outcome: "failed", note: "The sandbox transfer didn't go through." };
    case "RETURNED":
      return status === "succeeded"
        ? { outcome: "reversed", note: "The sandbox transfer came back after it went through." }
        : { outcome: "failed", note: "The sandbox transfer came back." };
    default:
      return statusTo ? { outcome: "info", note: "The sandbox transfer is on its way." } : null;
  }
}

// An order (the trade stream's event, and its order's filled_qty). An order can end canceled or
// expired with part of it filled (Orders at Alpaca), and then shares were bought. A trade_bust
// takes back a fill reported before ("busted" upstream): kept as it is, and the team is told
// (tradeEvent), since how much stands is Alpaca's to say.
export function tradeMeaning(event: string, filledQty = 0): Meaning {
  switch (event) {
    case "fill":
      return { outcome: "done", note: "Alpaca's sandbox filled the buy." };
    case "canceled":
    case "expired":
      return filledQty > 0
        ? { outcome: "done", note: "Alpaca's sandbox filled part of the buy." }
        : { outcome: "failed", note: "Alpaca's sandbox didn't fill the buy." };
    case "rejected":
      return { outcome: "failed", note: "Alpaca's sandbox didn't fill the buy." };
    case "trade_bust":
      return { outcome: "info", note: "Alpaca's sandbox took back a fill on the buy." };
    default:
      return event ? { outcome: "info", note: "Alpaca's sandbox has the buy." } : null;
  }
}

// Alpaca's FDIC Bank Sweep (the account stream's cash_interest): ACTIVE once enrolled, INACTIVE when
// it didn't take or was left.
export function sweepMeaning(statusTo: string, status: ConnectorStatus): Meaning {
  switch (statusTo) {
    case "ACTIVE":
      return { outcome: "done", note: "Alpaca's sandbox enrolled the test account." };
    case "INACTIVE":
      return fallen(
        status,
        "Alpaca's sandbox didn't enroll the test account.",
        "Alpaca's sandbox took the test account out.",
      );
    default:
      return statusTo
        ? { outcome: "info", note: "Alpaca's sandbox is enrolling the test account." }
        : null;
  }
}

// --- Applying one event --------------------------------------------------------------------------

type Ctx = { client: PrismaClient; now: Date };
// not_ours: about an account in no sample person's vault, or an order Jane didn't place.
type Applied = "applied" | "not_ready" | "not_ours";

// The move for a reference: moved on, or not ready while Jane hasn't saved it.
async function onMove(
  connectorId: string,
  externalRef: string,
  eventId: string,
  meaning: (status: ConnectorStatus) => Meaning,
  owner: string,
  { client, now }: Ctx,
): Promise<Applied> {
  const answer = await moveOn(
    connectorId,
    externalRef,
    (status) => {
      const m = meaning(status);
      return m && { eventId, externalRef, outcome: m.outcome, note: m.note };
    },
    { client, now, owner },
  );
  // no_move stays not ready: the run may have stored Alpaca's answer and not yet the reference.
  return answer === "applied" ? "applied" : "not_ready";
}

// Whose test account it is, or null when it is in no vault; never a trial person's.
async function ownerOf(accountId: unknown, { client }: Ctx): Promise<string | null | "nobody"> {
  if (typeof accountId !== "string" || !UUID.test(accountId)) return "nobody";
  const owner = await vaultOwner(accountId, { client });
  if (owner && isTrialUser(owner)) return "nobody";
  return owner;
}

// Whether a test account is being opened now: its run stores the account in the vault only once
// Alpaca has answered, so an event about it can come first.
async function openingNow({ client }: Ctx): Promise<boolean> {
  const running = await systemDb(OPENING, client).connectorAction.count({
    where: { connectorId: ALPACA_ADAPTERS.account, kind: "open_account", status: "running" },
  });
  return running > 0;
}

async function accountEvent(json: Json, eventId: string, ctx: Ctx): Promise<Applied> {
  const accountId = json.account_id as string;
  const owner = await ownerOf(accountId, ctx);
  if (owner === "nobody") return "not_ours";
  // In no vault: it may be the one being opened, so it waits while one is; otherwise it isn't
  // Jane's (a firm account, another correspondent account, the contract run's).
  if (!owner) return (await openingNow(ctx)) ? "not_ready" : "not_ours";
  const statusTo = upper(json.status_to);
  const number =
    typeof json.account_number === "string" && json.account_number ? json.account_number : null;
  const sweepTo = upper(record(json.cash_interest).status_to);
  const vault = await changeVault(
    owner,
    (v): Vault | null =>
      v.account?.id === accountId
        ? {
            ...v,
            account: {
              ...v.account,
              status: statusTo || v.account.status,
              number: number ?? v.account.number,
            },
            // Kept even when Jane didn't ask for it: Alpaca may enroll an account in a default tier
            // when it opens (Create an Account), and Jane must not offer to enroll it again.
            sweep: sweepTo ? { status: sweepTo, key: v.sweep?.key ?? null } : v.sweep,
          }
        : null,
    { client: ctx.client },
  );
  let answer: Applied = "applied";
  if (statusTo) {
    answer = await onMove(
      ALPACA_ADAPTERS.account,
      refOf("acct", accountId),
      eventId,
      (status) => accountMeaning(statusTo, status),
      owner,
      ctx,
    );
  }
  if (sweepTo && vault.sweep?.key && answer === "applied") {
    answer = await onMove(
      ALPACA_ADAPTERS.funding,
      sweepRef(accountId, vault.sweep.key),
      eventId,
      (status) => sweepMeaning(sweepTo, status),
      owner,
      ctx,
    );
  }
  return answer;
}

// A transfer's key in the vault: the pipeline's own (`jane_<move>`) for a move, or a queued ref
// (`jq_…`, ./rail.ts) for one sent through the money-movement interface, which has no move.
const MOVE_KEY = "jane_";

async function fundingEvent(json: Json, eventId: string, ctx: Ctx): Promise<Applied> {
  const owner = await ownerOf(json.account_id, ctx);
  // In no vault: never Jane's, since the test account is stored when it opens, before any link
  // or transfer (Alpaca's funding stream carries firm accounts too).
  if (owner === "nobody" || !owner) return "not_ours";
  const entityId = typeof json.entity_id === "string" ? json.entity_id : "";
  const statusTo = upper(json.status_to);
  if (!UUID.test(entityId) || !statusTo) return "applied";
  if (json.entity_type === "Transfer") {
    const seen: { key: string | null } = { key: null };
    await changeVault(
      owner,
      (v) => {
        const found = Object.entries(v.transfers).find(([, t]) => t.id === entityId);
        if (!found) return null;
        const [key, transfer] = found;
        seen.key = key;
        return { ...v, transfers: { ...v.transfers, [key]: { ...transfer, status: statusTo } } };
      },
      { client: ctx.client },
    );
    // Sent, but its run hasn't stored Alpaca's answer yet.
    if (seen.key === null) return "not_ready";
    if (!seen.key.startsWith(MOVE_KEY)) return "applied";
    return onMove(
      ALPACA_ADAPTERS.funding,
      refOf("xfer", entityId),
      eventId,
      (status) => transferMeaning(statusTo, status),
      owner,
      ctx,
    );
  }
  if (json.entity_type === "BankRelationship") {
    const seen = { bank: false };
    await changeVault(
      owner,
      (v) => {
        if (v.bank?.id !== entityId) return null;
        seen.bank = true;
        return { ...v, bank: { ...v.bank, status: statusTo } };
      },
      { client: ctx.client },
    );
    if (!seen.bank) return "not_ready";
    return onMove(
      ALPACA_ADAPTERS.account,
      refOf("bank", entityId),
      eventId,
      (status) => bankMeaning(statusTo, status),
      owner,
      ctx,
    );
  }
  // Wires and funding wallets: not Jane's.
  return "applied";
}

async function tradeEvent(json: Json, eventId: string, ctx: Ctx): Promise<Applied> {
  const order = record(json.order);
  const clientOrderId = order.client_order_id;
  // An order Jane didn't place (its client_order_id isn't one of Jane's moves), before anything
  // is looked up.
  if (typeof clientOrderId !== "string" || !clientOrderId.startsWith(MOVE_KEY)) return "not_ours";
  const owner = await ownerOf(json.account_id, ctx);
  // In no vault: never Jane's, since the test account is stored when it opens, before any order.
  if (owner === "nobody" || !owner) return "not_ours";
  const event = lower(json.event);
  const filledQty = Number(order.filled_qty);
  const applied = await onMove(
    ALPACA_ADAPTERS.orders,
    clientOrderId,
    eventId,
    () => tradeMeaning(event, filledQty),
    owner,
    ctx,
  );
  // Only the team can say what a bust leaves of a buy: the move stays as it is. No id of Alpaca's.
  if (event === "trade_bust" && applied === "applied") {
    log.warn("alpaca_sandbox_trade_bust", { connector: ALPACA_ADAPTERS.orders });
  }
  return applied;
}

const APPLY: Record<AlpacaStream, (json: Json, eventId: string, ctx: Ctx) => Promise<Applied>> = {
  accounts: accountEvent,
  funding: fundingEvent,
  trades: tradeEvent,
};

// --- Reading -------------------------------------------------------------------------------------

export type StreamSummary = {
  stream: AlpacaStream;
  events: number;
  applied: number;
  repeats: number;
  // Not Jane's: about an account in no sample person's vault, or an order Jane didn't place.
  // Counted in the run's record (cron_runs), with no id.
  notOurs: number;
  // Passed over: not ready after ALPACA_HOLD_MINUTES, or not an event Jane can read.
  passedOver: number;
  // Stopped before an event that isn't ready yet: the next read tries it again.
  held: boolean;
  // Alpaca dropped events (Jane read too slowly) or hit an error: the cursor stays before it.
  cut: boolean;
  // Alpaca's HTTP status or our code, when the stream couldn't be read: never Alpaca's words.
  failed: string | null;
};

export type EventsBlocked = "off" | "keys" | "killed";
export type EventsRun =
  { ran: false; why: EventsBlocked } | { ran: true; streams: StreamSummary[] };

// A run in which a stream couldn't be read: the others' cursors are saved, and the cron's record
// (recordRun) marks it failed. Names streams and HTTP statuses only.
export class EventsUnread extends Error {
  constructor(readonly streams: StreamSummary[]) {
    const failed = streams.filter((s) => s.failed !== null);
    super(
      `Alpaca's sandbox events unread: ${failed.map((s) => `${s.stream} ${s.failed}`).join(", ")}`,
    );
    this.name = "EventsUnread";
  }
}

// Each stream's row in connector_event_cursors.
export const cursorKey = (stream: AlpacaStream) => `${CONNECTOR}:${stream}`;
const firstDay = (now: Date) =>
  new Date(now.getTime() - ALPACA_FIRST_READ_DAYS * DAY).toISOString().slice(0, 10);

// The chunks of a body until it ends or `signal` stops it. An abort is the end of the read, and
// the connection is closed either way. The contract run reads its streams with it too.
export async function* bodyChunks(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const stopped = new Promise<null>((resolve) => {
    if (signal.aborted) resolve(null);
    signal.addEventListener("abort", () => resolve(null), { once: true });
  });
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), stopped]).catch(() => null);
      if (next === null || next.done) return;
      yield decoder.decode(next.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export async function readStream(
  stream: AlpacaStream,
  {
    env,
    send,
    client = defaultClient,
    now = new Date(),
    deadline = AbortSignal.timeout(ALPACA_READ_SECONDS * 1000),
  }: { env: Env; send?: typeof fetch; client?: PrismaClient; now?: Date; deadline?: AbortSignal },
): Promise<StreamSummary> {
  const summary: StreamSummary = {
    stream,
    events: 0,
    applied: 0,
    repeats: 0,
    notOurs: 0,
    passedOver: 0,
    held: false,
    cut: false,
    failed: null,
  };
  const ctx: Ctx = { client, now };
  const cursors = systemDb(WHY, client).connectorEventCursor;
  const key = cursorKey(stream);
  const row = await cursors.findUnique({ where: { stream: key }, select: { cursor: true } });
  let cursor = row?.cursor ?? null;
  let eventAt: Date | null = null;
  // Closes the connection: at the deadline, at ALPACA_READ_EVENTS new events, or when this read
  // stops early.
  const own = new AbortController();
  const signal = AbortSignal.any([deadline, own.signal]);
  const lines = new StreamLines();
  const idField = ALPACA_STREAMS[stream].id;
  try {
    const alpaca = alpacaSandbox(CONNECTOR, { env, send });
    const from: StreamStart = cursor ? { cursor: rewound(cursor) } : { day: firstDay(now) };
    const body = await alpaca.openStream(stream, from, signal);
    reading: for await (const chunk of bodyChunks(body, signal)) {
      for (const item of lines.push(chunk)) {
        if (item.kind !== "event") {
          summary.cut = true;
          break reading;
        }
        const json = record(item.json);
        const id = json[idField];
        summary.events += 1;
        if (!isEventId(id)) {
          summary.passedOver += 1;
        } else {
          const at = Date.parse(String(json.at));
          const seen = { ours: true };
          const delivery: Delivery = await oncePerEvent(
            CONNECTOR,
            `${stream}:${id}`,
            async () => {
              const applied = await APPLY[stream](json, `${stream}:${id}`, ctx);
              seen.ours = applied !== "not_ours";
              return applied === "not_ready" ? "not_ready" : "applied";
            },
            { client, now },
          );
          if (delivery === "not_ready") {
            // Young: the next read starts before it. Old (or with no time): passed over.
            if (Number.isFinite(at) && now.getTime() - at < ALPACA_HOLD_MINUTES * MINUTE) {
              summary.held = true;
              break reading;
            }
            summary.passedOver += 1;
          } else if (delivery === "repeat") {
            summary.repeats += 1;
          } else if (seen.ours) {
            summary.applied += 1;
          } else {
            summary.notOurs += 1;
          }
          // Only ever on: a read that starts a few minutes back meets events before the cursor.
          if (cursor === null || id > cursor) {
            cursor = id;
            if (Number.isFinite(at)) eventAt = new Date(at);
          }
        }
        if (summary.events - summary.repeats >= ALPACA_READ_EVENTS) break reading;
      }
    }
  } catch (error) {
    summary.failed =
      error instanceof AlpacaError
        ? error.status
          ? String(error.status)
          : error.code
        : error instanceof Error
          ? error.name
          : "unknown";
  } finally {
    own.abort();
  }
  await cursors.upsert({
    where: { stream: key },
    create: { stream: key, cursor, eventAt, readAt: now },
    update: { cursor, readAt: now, ...(eventAt && { eventAt }) },
  });
  return summary;
}

// Both keys, and a setting the client takes (alpacaAuth): what the client needs to send anything.
export const alpacaKeysSet = (env: Env) =>
  Boolean(env[ALPACA.keyEnv]?.trim()) &&
  Boolean(env[ALPACA.secretEnv]?.trim()) &&
  alpacaAuth(env) !== null;

// Why the events cron does nothing now, or null: the core's switch is off, or a key is missing or
// its setting isn't one the client takes (checked before anything is read), or Alpaca is stopped (KILL_CONNECTORS, or any of its three
// adapters' ids in CONNECTORS_KILLED: a kill switch only ever stops more; the ops store is read
// first, once the first two pass).
export async function eventsBlocked(
  env: Env,
  { client = defaultClient }: { client?: PrismaClient } = {},
): Promise<EventsBlocked | null> {
  if (!coreOn()) return "off";
  if (!alpacaKeysSet(env)) return "keys";
  await freshSwitches({ client });
  const stopped = adaptersKilled(env);
  if (killed("connectors") || Object.values(ALPACA_ADAPTERS).some((id) => stopped.has(id))) {
    return "killed";
  }
  return null;
}

// The cron's run: every stream in turn. Nothing (no network, no write) unless eventsBlocked says
// nothing stands in the way.
export async function readAlpacaEvents(options: {
  env: Env;
  send?: typeof fetch;
  client?: PrismaClient;
  now?: Date;
}): Promise<EventsRun> {
  const blocked = await eventsBlocked(options.env, options);
  if (blocked) return { ran: false, why: blocked };
  const streams: StreamSummary[] = [];
  for (const stream of Object.keys(ALPACA_STREAMS) as AlpacaStream[]) {
    streams.push(await readStream(stream, options));
  }
  if (streams.some((s) => s.failed !== null)) throw new EventsUnread(streams);
  return { ran: true, streams };
}
