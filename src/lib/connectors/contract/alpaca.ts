import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  ALPACA,
  ALPACA_ADAPTERS,
  ALPACA_REWIND_MINUTES,
  ALPACA_STREAMS,
  type AlpacaStream,
} from "@/config/connectors";
import {
  AlpacaError,
  accountBody,
  alpacaAuth,
  alpacaSandbox,
  orderBody,
  relationshipBody,
  transferBody,
  type AgreementSigned,
  type StreamStart,
} from "../alpaca/api";
import { StreamLines, bodyChunks, isEventId, rewound, ulidTime } from "../alpaca/events";
import { testBankNumbers, testIdentity, type Pick } from "../alpaca/identity";
import { tierFor } from "../alpaca/sweep";
import {
  cleaned,
  listOf,
  optional,
  shapeMismatches,
  type ContractResult,
  type Spec,
} from "./shape";

// Alpaca's contract in its Broker API sandbox (`npm run connectors:contract`, local only): the
// adapter's own calls against the sandbox host, each answer through the adapter's own parse, the
// fields it expected and didn't get, and a yes or no for what each step found. Every acting call is
// inside step 309's grant for its adapter, which the run hands in (contract.proof.test.ts). It
// makes test things only (a test identity's accounts, a test bank, a $10.00 deposit it keeps for
// the buy, a $1.00 buy once that deposit has landed and the account is active, which it then
// cancels, a $1.00 deposit it asks Alpaca to close, a sweep enrollment when there is a tier) and
// prints names and yes or no, never a value. Each stream it reads, it opens again where the events
// cron would start a later read, and from the same moment as a time. With the record option it
// writes each answer, cleaned to the fields Jane reads, as the fixtures in ../alpaca/__fixtures__
// (never one holding a key, and never the token host's answer).

type Env = Record<string, string | undefined>;
type Json = Record<string, unknown>;

// What Jane reads of each answer: the shape checked here, and all a recording keeps.
const ACCOUNT: Spec = { id: "string", account_number: "string?", status: "string" };
const HELD: Spec = { id: "string", status: "string" };
export const ALPACA_FIXTURES = {
  "account-created": { spec: ACCOUNT },
  "account-action-required": { spec: ACCOUNT },
  "account-extended": {
    spec: { ...ACCOUNT, identity: { given_name: "string", family_name: "string" } },
  },
  "ach-relationship": { spec: HELD },
  "transfer-queued": { spec: HELD },
  "transfers-list": { spec: HELD, list: true },
  "order-accepted": {
    spec: { id: "string", client_order_id: "string", status: "string", filled_qty: "string?" },
  },
  "apr-tiers": { spec: { apr_tiers: listOf({ name: "string", is_default: "boolean?" }) } },
  "account-sweep-pending": {
    spec: {
      id: "string",
      status: "string",
      cash_interest: optional({ USD: optional({ apr_tier_name: "string?", status: "string?" }) }),
    },
  },
  "events-accounts": {
    spec: {
      account_id: "string",
      at: "string",
      event_ulid: "string",
      status_from: "string?",
      status_to: "string?",
      account_number: "string?",
      cash_interest: optional({ status_from: "string?", status_to: "string?" }),
    },
    events: true,
  },
  "events-funding": {
    spec: {
      account_id: "string",
      at: "string",
      entity_id: "string",
      entity_type: "string",
      event_id: "string",
      status_from: "string?",
      status_to: "string",
    },
    events: true,
  },
  "events-trades": {
    spec: {
      account_id: "string",
      at: "string",
      event: "string",
      event_id: "string",
      order: { client_order_id: "string", filled_qty: "string?", status: "string" },
    },
    events: true,
  },
} as const satisfies Record<string, { spec: Spec; list?: true; events?: true }>;
export type FixtureName = keyof typeof ALPACA_FIXTURES;
export type Recording = { response: unknown } | { events: unknown[] };

const STREAM_FIXTURES: Record<AlpacaStream, FixtureName> = {
  accounts: "events-accounts",
  funding: "events-funding",
  trades: "events-trades",
};

// The test agreement the run signs for its test identity: the customer agreement at the revision
// in Get an Account's documented example (a 422 says it isn't Alpaca's current one: a question for
// the partner call), from an address in a block kept for documentation (RFC 5737).
export const TEST_AGREEMENT = {
  agreement: "customer_agreement",
  revision: "22.2024.08",
  ip: "192.0.2.1",
} as const;

// What a recorded fixture says first (contract.proof.test.ts writes it; fixtures.test.ts reads it).
export const recordedAbout = (day: string) =>
  `Recorded from Alpaca's Broker API sandbox by a founder's contract run on ${day} ` +
  "(npm run connectors:contract), cleaned to the fields Jane reads; it holds no key.";

// Whether a recording holds either key: it is never written if it does.
export function holdsKey(value: unknown, env: Env): boolean {
  const text = JSON.stringify(value) ?? "";
  return [ALPACA.keyEnv, ALPACA.secretEnv].some((name) => {
    const key = env[name]?.trim();
    return key ? text.includes(key) : false;
  });
}

// An error by its HTTP status or our code: never Alpaca's words.
const why = (error: unknown) =>
  error instanceof AlpacaError
    ? error.status
      ? `HTTP ${error.status}`
      : error.code
    : error instanceof Error
      ? error.name
      : "unknown";

const testRef = () => `contract_${randomBytes(12).toString("hex")}`;

// How many of a stream's events are kept, for the shape check and the recording.
const KEPT_EVENTS = 20;
// How often the run asks again while it waits for the deposit and the account.
const POLL_SECONDS = 30;
const MINUTE = 60 * 1000;

export type AlpacaContractOptions = {
  send?: typeof fetch;
  // Runs an acting call inside step 309's grant for that adapter (the proof test's withGrant).
  inGrant: <T>(adapterId: string, run: () => Promise<T>) => Promise<T>;
  record?: (name: FixtureName, recording: Recording) => void | Promise<void>;
  now?: () => Date;
  pick?: Pick;
  // How long a stream is read: to see the test bank approved, and for each other stream's events;
  // and how long the buy waits for the deposit to land and the account to be active (the docs
  // differ on a sandbox ACH: at once, or after 10 to 30 minutes).
  waitSeconds?: { bank: number; stream: number; ready: number };
};

export async function alpacaContract(
  env: Env,
  options: AlpacaContractOptions,
): Promise<ContractResult> {
  const result: ContractResult = {
    connector: "Alpaca Broker API (sandbox)",
    reachable: null,
    parsed: null,
    created: [],
    mismatches: [],
    checks: [],
    note: "",
  };
  const missing = [ALPACA.keyEnv, ALPACA.secretEnv].filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    return { ...result, note: `${missing.join(" and ")} not set: nothing was sent` };
  }
  if (!alpacaAuth(env)) {
    return { ...result, note: `${ALPACA.authEnv} is neither empty nor "legacy": nothing was sent` };
  }

  const now = options.now ?? (() => new Date());
  const wait = options.waitSeconds ?? { bank: 120, stream: 10, ready: 45 * 60 };
  // The first answer's HTTP status, whether the auth host refused a token, and the last JSON
  // answer: in memory for this run's shape checks and recording, never printed.
  const seen: { first: number | null; noToken: boolean; last: unknown; parsed: boolean } = {
    first: null,
    noToken: false,
    last: null,
    parsed: true,
  };
  const send = options.send ?? fetch;
  const recorder = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await send(input, init);
    // The token host (client credentials): a refusal there is the run's first answer, and nothing
    // more gets through without a token. Its token is never read, kept or recorded here.
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.origin === ALPACA.authSandbox) {
      if (!response.ok) {
        seen.first ??= response.status;
        seen.noToken = true;
      }
      return response;
    }
    seen.first ??= response.status;
    seen.last = (response.headers.get("content-type") ?? "").includes("json")
      ? await response
          .clone()
          .json()
          .catch(() => null)
      : null;
    return response;
  }) as typeof fetch;
  const account = alpacaSandbox(ALPACA_ADAPTERS.account, { env, send: recorder });
  const funding = alpacaSandbox(ALPACA_ADAPTERS.funding, { env, send: recorder });
  const orders = alpacaSandbox(ALPACA_ADAPTERS.orders, { env, send: recorder });
  const asAccount = <T>(run: () => Promise<T>) => options.inGrant(ALPACA_ADAPTERS.account, run);
  const asFunding = <T>(run: () => Promise<T>) => options.inGrant(ALPACA_ADAPTERS.funding, run);
  const asOrders = <T>(run: () => Promise<T>) => options.inGrant(ALPACA_ADAPTERS.orders, run);

  const check = (label: string, yes: boolean) =>
    result.checks.push(`${label}: ${yes ? "yes" : "no"}`);
  // A step's value, or null when it failed: then its line says why, by status or code only.
  async function step<T>(label: string, run: () => Promise<T>): Promise<{ value: T } | null> {
    try {
      return { value: await run() };
    } catch (error) {
      if (error instanceof AlpacaError && error.code === "BAD_RESPONSE") seen.parsed = false;
      result.checks.push(`${label}: no (${why(error)})`);
      return null;
    }
  }
  // A call Alpaca should refuse: whether it did, and with which HTTP status. What it made, when it
  // didn't, comes back, so the run can undo it.
  async function refused<T>(label: string, run: () => Promise<T>): Promise<T | null> {
    try {
      const made = await run();
      check(label, false);
      return made;
    } catch (error) {
      const status = error instanceof AlpacaError ? error.status : null;
      result.checks.push(`${label}: ${status ? `yes (HTTP ${status})` : `no (${why(error)})`}`);
      return null;
    }
  }
  // Asks again every POLL_SECONDS until `done` says yes or `seconds` have passed.
  async function until(seconds: number, done: () => Promise<boolean>): Promise<boolean> {
    const end = Date.now() + seconds * 1000;
    for (;;) {
      if (await done().catch(() => false)) return true;
      if (Date.now() + POLL_SECONDS * 1000 > end) return false;
      await sleep(POLL_SECONDS * 1000);
    }
  }
  async function keep(name: FixtureName, value: unknown) {
    const fixture: { spec: Spec; list?: true; events?: true } = ALPACA_FIXTURES[name];
    const items = fixture.list || fixture.events ? (Array.isArray(value) ? value : []) : null;
    const found = items
      ? [...new Set(items.flatMap((item) => shapeMismatches(item, fixture.spec, "[]")))]
      : shapeMismatches(value, fixture.spec);
    result.mismatches.push(...found.map((m) => `${name} ${m}`));
    if (!options.record) return;
    const recording: Recording = fixture.events
      ? { events: (items ?? []).slice(0, 5).map((item) => cleaned(item, fixture.spec)) }
      : {
          response: items
            ? items.map((item) => cleaned(item, fixture.spec))
            : cleaned(value, fixture.spec),
        };
    if (holdsKey(recording, env)) throw new Error("A recording held a key: nothing was written.");
    await options.record(name, recording);
  }

  // A stream's events from `start` (today, unless given), for `seconds` or until `wanted` matches
  // one; then it is closed. The first KEPT_EVENTS are kept, and the last one read is given back;
  // with `wanted`, the read goes on past them, since a stream carries every account under the keys
  // (firm accounts too), not only this run's.
  async function events(
    stream: AlpacaStream,
    seconds: number,
    { wanted, start }: { wanted?: (json: Json) => boolean; start?: StreamStart } = {},
  ) {
    const own = new AbortController();
    const signal = AbortSignal.any([AbortSignal.timeout(seconds * 1000), own.signal]);
    const got: Json[] = [];
    let last: Json | null = null;
    try {
      const from = start ?? { day: now().toISOString().slice(0, 10) };
      const body = await funding.openStream(stream, from, signal);
      const lines = new StreamLines();
      for await (const chunk of bodyChunks(body, signal)) {
        for (const item of lines.push(chunk)) {
          if (item.kind !== "event") continue;
          const json = (item.json ?? {}) as Json;
          last = json;
          if (got.length < KEPT_EVENTS) got.push(json);
          if (wanted?.(json)) return { got, last, matched: true };
          if (!wanted && got.length >= KEPT_EVENTS) return { got, last, matched: false };
        }
      }
      return { got, last, matched: false };
    } finally {
      own.abort();
    }
  }

  // The stream opened again where the events cron starts each later read (../alpaca/events.ts):
  // from an id made of the time in the last event's id, ALPACA_REWIND_MINUTES back, which names no
  // event. The reference pages give since_id and since_ulid only as a ULID, and SSE Events shows a
  // restart by since, a time: so from a time too, ALPACA_REWIND_MINUTES before the earlier of the
  // event's own time (at) and its id's, so never after it whichever since is compared with. For
  // each, whether Alpaca answered and whether it sent that event again.
  async function reopened(stream: AlpacaStream, last: Json | null) {
    const field = ALPACA_STREAMS[stream].id;
    const id = last?.[field];
    if (!isEventId(id)) {
      result.checks.push(`${stream} stream reopened: no (no event id to start from)`);
      return;
    }
    const at = Date.parse(String(last?.at));
    const back = Math.min(ulidTime(id), Number.isFinite(at) ? at : Infinity);
    const starts: [string, StreamStart][] = [
      ["an id", { cursor: rewound(id) }],
      ["a time", { time: new Date(back - ALPACA_REWIND_MINUTES * MINUTE) }],
    ];
    for (const [from, start] of starts) {
      const label = `${stream} stream reopened from ${from} ${ALPACA_REWIND_MINUTES} minutes back`;
      const again = (json: Json) => json[field] === id;
      const read = await step(label, () => events(stream, wait.stream, { wanted: again, start }));
      if (read) check(label, true);
      check(`${stream} event sent again from ${from}`, read?.value.matched === true);
    }
  }

  // 1. The sweep's tiers, by name: a read, so no grant. A read that worked goes on, even after a
  // 401 the client got past with a new token. One that failed stops the run here on no answer, on
  // a 401 or 403 from either host, or on any other refusal of a token: nothing gets through then.
  const tiers = await step("tiers read", () => funding.aprTiers());
  const keysRefused = seen.first === 401 || seen.first === 403;
  result.reachable = tiers !== null || (seen.first !== null && !keysRefused && !seen.noToken);
  if (!result.reachable) {
    result.note =
      seen.first === null
        ? "no answer"
        : keysRefused
          ? `HTTP ${seen.first}: check the two keys`
          : `HTTP ${seen.first} from the auth host: no token`;
    return result;
  }
  if (tiers) {
    check("tiers exist", tiers.value.length > 0);
    if (tiers.value.length === 0) {
      // None's shape isn't documented: its field names, never values, for the partner call.
      const fields = Object.keys((seen.last ?? {}) as object);
      result.note = `no tiers; the answer's fields: ${fields.length ? fields.join(", ") : "none"}`;
    }
    if (tiers.value.length > 0 || options.record) await keep("apr-tiers", seen.last);
  }

  // 2. A test account, approved at once; and one with a true disclosure answer.
  const agreements = (): AgreementSigned[] => [{ ...TEST_AGREEMENT, signedAt: now() }];
  const open = (trueDisclosure: boolean) =>
    asAccount(() =>
      account.openAccount(
        accountBody(testIdentity(options.pick), agreements(), { trueDisclosure }),
      ),
    );
  const opened = await step("account opened", () => open(false));
  if (opened) {
    result.created.push("account");
    check("account opened", true);
    check("approved at once", ["APPROVED", "ACTIVE"].includes(opened.value.status));
    await keep("account-created", seen.last);
  }
  const held = await step("account with a true disclosure opened", () => open(true));
  if (held) {
    result.created.push("account (true disclosure)");
    check("ACTION_REQUIRED for a true disclosure", held.value.status === "ACTION_REQUIRED");
    if (held.value.status === "ACTION_REQUIRED") {
      await keep("account-action-required", seen.last);
    }
  }
  if (!opened) return { ...result, parsed: seen.parsed };
  const accountId = opened.value.id;

  // 3. The account's own name, a test bank under it, a second link refused, the link approved.
  const owner = await step("owner name read", () =>
    asAccount(() => account.accountOwnerName(accountId)),
  );
  if (owner) {
    check("owner name read", true);
    const interest = ((seen.last ?? {}) as Json).cash_interest;
    check("a sweep set at opening", typeof interest === "object" && interest !== null);
    await keep("account-extended", seen.last);
  }
  const bank = testBankNumbers(options.pick);
  const link = owner
    ? await step("bank linked", () =>
        asAccount(() => account.linkBank(accountId, relationshipBody(owner.value, bank))),
      )
    : null;
  const linkId = owner && link ? link.value.id : null;
  if (owner && linkId) {
    result.created.push("bank link");
    check("bank linked", true);
    await keep("ach-relationship", seen.last);
    await refused("a second link refused", () =>
      asAccount(() => account.linkBank(accountId, relationshipBody(owner.value, bank))),
    );
    // Getting Started: about a minute until the link is approved. Read to the link's own event or
    // the deadline, however many other accounts' events come first.
    const approved = (json: Json) => json.entity_id === linkId && json.status_to === "APPROVED";
    const funded = await step("funding stream read", () =>
      events("funding", wait.bank, { wanted: approved }),
    );
    if (funded) {
      check("bank link approved on the funding stream", funded.value.matched);
      if (funded.value.got.length > 0) await keep("events-funding", funded.value.got);
      // From the link's own event when it came, else the last one read.
      await reopened("funding", funded.value.last);
    }
  }
  const deposit = (relationshipId: string, amountCents: number) => {
    const key = testRef();
    const body = transferBody({ relationshipId, amountCents, direction: "INCOMING" });
    return () => asFunding(() => funding.releaseTransfer(accountId, body, key));
  };

  // 4. A $10.00 deposit, its replay and its place in the list. Kept: the buy needs its cash.
  let ready = false;
  if (linkId) {
    const release = deposit(linkId, 1000);
    const sent = await step("transfer sent", release);
    if (sent) {
      const transferId = sent.value.id;
      result.created.push("transfer");
      check("transfer sent", true);
      await keep("transfer-queued", seen.last);
      const replay = await step("replay", release);
      if (replay) {
        check("a replay gives the same transfer", replay.value.id === transferId);
        check("a replay is marked replayed", replay.value.replayed);
      }
      const listed = await step("transfer listed", () =>
        asFunding(() => funding.transferStatus(accountId, transferId)),
      );
      if (listed) {
        check("transfer listed", listed.value !== null);
        await keep("transfers-list", seen.last);
      }
      // 5. Until the deposit is COMPLETE and the account ACTIVE: Alpaca takes an order only with
      // the buying power for it (Orders at Alpaca), and APPROVED is only on the way to ACTIVE
      // (Accounts Statuses).
      const state = { complete: false, active: false };
      ready = await until(wait.ready, async () => {
        state.complete ||=
          (await asFunding(() => funding.transferStatus(accountId, transferId))) === "COMPLETE";
        state.active ||= (await asAccount(() => account.accountStatus(accountId))) === "ACTIVE";
        return state.complete && state.active;
      });
      check("deposit complete", state.complete);
      check("account active", state.active);
    }
  }

  // 6. A $1.00 buy by dollar amount, once the deposit has landed: found by its client_order_id,
  // the id sent a second time (and that order cancelled too, if Alpaca takes it), and cancelled.
  if (!ready) {
    const minutes = Math.round(wait.ready / 60);
    result.checks.push(`buy placed: no (not ready in ${minutes} minutes: skipped)`);
  } else {
    const clientOrderId = testRef();
    const order = orderBody({ symbol: "AAPL", amountCents: 100, clientOrderId });
    const placed = await step("buy placed", () =>
      asOrders(() => orders.placeOrder(accountId, order)),
    );
    if (placed) {
      result.created.push("order");
      check("buy placed", true);
      await keep("order-accepted", seen.last);
      const found = await step("found by client_order_id", () =>
        asOrders(() => orders.orderByClientId(accountId, clientOrderId)),
      );
      if (found) check("found by client_order_id", found.value?.id === placed.value.id);
      const repeat = await refused("a repeated client_order_id refused", () =>
        asOrders(() => orders.placeOrder(accountId, order)),
      );
      if (repeat && repeat.id !== placed.value.id) {
        result.created.push("order (repeated client_order_id)");
        await step("repeated order cancelled", () =>
          asOrders(() => orders.cancelOrder(accountId, repeat.id)),
        );
      }
      const cancelled = await step("buy cancelled", () =>
        asOrders(() => orders.cancelOrder(accountId, placed.value.id)),
      );
      if (cancelled) {
        check("cancel taken", cancelled.value);
        const back = await step("buy read back", () =>
          asOrders(() => orders.orderByClientId(accountId, clientOrderId)),
        );
        if (back) {
          check("buy canceled when read back", back.value?.status === "canceled");
          // How much filled: the adapter's cancel counts only a canceled buy with nothing filled.
          check("filled_qty read back", typeof back.value?.filledQty === "number");
        }
      }
    }
  }

  // 7. A second deposit, $1.00, and Alpaca asked to close it: whether the close was taken, and
  // whether the transfer then reads back CANCELED (Request to Close a Transfer is a request).
  if (linkId) {
    const second = await step("second transfer sent", deposit(linkId, 100));
    if (second) {
      result.created.push("transfer (to close)");
      const closed = await step("transfer closed", () =>
        asFunding(() => funding.cancelTransfer(accountId, second.value.id)),
      );
      if (closed) {
        check("close taken", closed.value);
        const canceled = await until(wait.stream, async () => {
          const status = await asFunding(() => funding.transferStatus(accountId, second.value.id));
          return status === "CANCELED";
        });
        check("transfer closed when asked", canceled);
      }
    }
  }

  // 8. Alpaca's FDIC Bank Sweep, with an explicit tier, when there is one to choose.
  if (tiers && tiers.value.length > 0) {
    const tier = await step("one tier to choose", async () => tierFor(tiers.value));
    if (tier?.value) {
      const name = tier.value;
      const enrolled = await step("sweep enrollment", () =>
        asFunding(() => funding.enrollSweep(accountId, name)),
      );
      if (enrolled) {
        result.created.push("sweep enrollment");
        check("enrollment pending (PENDING_CHANGE)", enrolled.value === "PENDING_CHANGE");
        await keep("account-sweep-pending", seen.last);
      }
    }
  }

  // 9. The other two streams, from today, each opened again from its last event read.
  for (const stream of ["accounts", "trades"] as const) {
    const read = await step(`${stream} stream read`, () => events(stream, wait.stream));
    if (read) {
      check(`${stream} stream read`, true);
      check(`${stream} events seen`, read.value.got.length > 0);
      if (read.value.got.length > 0) await keep(STREAM_FIXTURES[stream], read.value.got);
      await reopened(stream, read.value.last);
    }
  }
  return { ...result, parsed: seen.parsed };
}
