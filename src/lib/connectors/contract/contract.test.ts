import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ALPACA, ALPACA_REWIND_MINUTES } from "@/config/connectors";
import {
  TEST_KEYS,
  answer,
  endedStream,
  eventsOf,
  fakeAlpaca,
  fixtureFile,
  sse,
  type Answer,
  type Call,
} from "../alpaca/__fixtures__";
import { rewound, ulidTime } from "../alpaca/events";
import { withGrant } from "../gate";
import { ALPACA_FIXTURES, holdsKey, type FixtureName, type Recording } from "./alpaca";
import { CONTRACT_HOSTS, HostRefused, guardedFetch } from "./guard";
import { NotLocal, formatContract, runContracts } from "./index";
import { cleaned, listOf, optional, shapeMismatches } from "./shape";

// The contract run's rules, against a stand-in for Alpaca's sandbox answering in the fixtures'
// shapes (the run itself is contract.proof.test.ts, local only, with the founders' sandbox keys).
// Restored from b4adeb942 (Lean cut 8, #2473) and cut to Alpaca.

const inGrant = <T>(connectorId: string, run: () => Promise<T>) =>
  withGrant(
    { connectorId, actionId: "contract-run", userId: "contract-run", aiGrantId: null },
    run,
  );
const zero = () => 0;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const MINUTE = 60 * 1000;
// Where the events cron starts a later read, as the run's lines name it.
const BACK = `${ALPACA_REWIND_MINUTES} minutes back`;

// Extra fields an answer might carry that a recording must never keep.
const EXTRA = {
  tax_id: "900-12-0001",
  date_of_birth: "1970-01-01",
  account_rate_bps: 375,
  message: "Alpaca's own words",
};

// What the stand-in answers with, over each fixture's own fields: the ids and statuses set here, so
// what these tests expect holds whatever a founder's recorded run puts in the fixtures.
const IDS = {
  account: "b9b19618-22dd-4e80-8432-fc9e1ba0b27d",
  held: "0d18ae51-3c94-4511-b209-101e1666416b",
  bank: "c9b420e0-ae4e-4f39-bcbf-649b407c2129",
  transfer: "750d8323-19f6-47d5-8e9a-a34ed4a6f2d2",
  order: "7b08df51-c1ac-453c-99f9-323a5f075f0d",
};
const SET: Partial<Record<FixtureName, Record<string, unknown>>> = {
  "apr-tiers": { apr_tiers: [{ name: "gold", is_default: false }] },
  "account-created": { id: IDS.account, status: "APPROVED" },
  "account-action-required": { id: IDS.held, status: "ACTION_REQUIRED" },
  "account-extended": { id: IDS.account, status: "ACTIVE" },
  "ach-relationship": { id: IDS.bank, status: "QUEUED" },
  "transfer-queued": { id: IDS.transfer, status: "QUEUED" },
  "order-accepted": { id: IDS.order, status: "accepted", filled_qty: "0" },
  "account-sweep-pending": {
    id: IDS.account,
    cash_interest: { USD: { apr_tier_name: "gold", status: "PENDING_CHANGE" } },
  },
};
// A fixture's answer as the stand-in gives it: the fixture's fields, with the values set above.
const given = <T extends object = Record<string, unknown>>(name: FixtureName): T =>
  ({ ...answer<object>(name), ...SET[name] }) as T;

// Alpaca's sandbox as the stand-in plays it: every call the run makes answered in a fixture's shape
// (and with fields Jane doesn't read), a second bank link refused, a repeated client_order_id
// refused, a transfer replayed for a key it has seen, the first deposit landed once it has been
// listed, a close or a cancel done when asked, and each stream sending its fixture's events and
// then ending, so nothing waits on a clock. Knobs: a deposit that never lands, a repeated
// client_order_id taken as a new order, an order read back without filled_qty, the funding
// stream's events, and what a stream opened again from an id (since_id, since_ulid) or from a time
// (since with a time in it) does: refused, open with nothing in it, or (unset) its events again.
type Reopen = "refused" | "empty";
function sandbox(
  knobs: {
    lands?: boolean;
    repeatTaken?: boolean;
    noFilledQty?: boolean;
    funding?: () => Record<string, unknown>[];
    reopen?: { id?: Reopen; time?: Reopen };
  } = {},
) {
  let links = 0;
  let lists = 0;
  let buys = 0;
  let cancelled = false;
  // By Idempotency-Key: the first gets the id set above, each later one its own.
  const transfers = new Map<string, { id: string; status: string }>();
  const fundingEvents =
    knobs.funding ?? (() => eventsOf("events-funding").map((e) => ({ ...e, ...EXTRA })));
  const stream = (events: () => Record<string, unknown>[]) => (call: Call) => {
    const byId = call.query.has("since_id") || call.query.has("since_ulid");
    const byTime = (call.query.get("since") ?? "").includes("T");
    const how = byId ? knobs.reopen?.id : byTime ? knobs.reopen?.time : undefined;
    if (how === "refused") return { status: 400, json: { code: 40010000, message: "x" } };
    return { stream: endedStream(sse(how === "empty" ? [] : events())) };
  };
  const routes: Record<string, Answer | ((call: Call) => Answer)> = {
    "GET /v1/cash_interest/apr_tiers": {
      json: {
        apr_tiers: given<{ apr_tiers: object[] }>("apr-tiers").apr_tiers.map((tier) => ({
          ...tier,
          rate: 4.5,
        })),
      },
    },
    "POST /v1/accounts": (call) => {
      const held = (call.body as { disclosures: Record<string, boolean> }).disclosures
        .is_politically_exposed;
      return { json: { ...given(held ? "account-action-required" : "account-created"), ...EXTRA } };
    },
    "GET /v1/accounts/:id": () => {
      const extended = given<{ identity: object }>("account-extended");
      return { json: { ...extended, identity: { ...extended.identity, ...EXTRA } } };
    },
    "POST /v1/accounts/:id/ach_relationships": () =>
      (links += 1) === 1
        ? { json: { ...given("ach-relationship"), ...EXTRA } }
        : { status: 409, json: { code: 40910000, message: "x" } },
    "GET /v2/events/funding/status": stream(fundingEvents),
    "POST /v1/accounts/:id/transfers": (call) => {
      const key = call.idempotencyKey!;
      const seen = transfers.get(key);
      if (seen) {
        return {
          json: { ...given("transfer-queued"), ...seen },
          headers: { "idempotency-replayed": "true" },
        };
      }
      const made = { id: transfers.size === 0 ? IDS.transfer : randomUUID(), status: "QUEUED" };
      transfers.set(key, made);
      return { json: { ...given("transfer-queued"), ...made } };
    },
    "GET /v1/accounts/:id/transfers": () => {
      // Listed once as sent; after that the first deposit has landed, unless it never does.
      const [first] = [...transfers.values()];
      if ((lists += 1) > 1 && first && first.status === "QUEUED" && knobs.lands !== false) {
        first.status = "COMPLETE";
      }
      return {
        json: [
          ...[...transfers.values()].map((t) => ({ ...given("transfer-queued"), ...t })),
          ...answer<object[]>("transfers-list"),
        ].map((t, i) => (i === 0 ? { ...t, ...EXTRA } : t)),
      };
    },
    "DELETE /v1/accounts/:id/transfers/:transfer": (call) => {
      for (const t of transfers.values()) if (call.path.endsWith(t.id)) t.status = "CANCELED";
      return { json: {} };
    },
    "POST /v1/trading/accounts/:id/orders": () =>
      (buys += 1) === 1
        ? { json: { ...given("order-accepted"), ...EXTRA } }
        : knobs.repeatTaken
          ? { json: { ...given("order-accepted"), id: randomUUID() } }
          : { status: 422, json: { code: 42210000, message: "x" } },
    "GET /v1/trading/accounts/:id/orders:by_client_order_id": () => ({
      json: {
        ...given("order-accepted"),
        ...(cancelled && { status: "canceled" }),
        ...(knobs.noFilledQty && { filled_qty: undefined }),
      },
    }),
    "DELETE /v1/trading/accounts/:id/orders/:order": (call) => {
      if (call.path.endsWith(IDS.order)) cancelled = true;
      return { status: 204 };
    },
    "PATCH /v1/accounts/:id": { json: given("account-sweep-pending") },
    "GET /v1/events/accounts/status": stream(() => eventsOf("events-accounts")),
    "GET /v2/events/trades": stream(() => eventsOf("events-trades")),
  };
  return fakeAlpaca(routes);
}

describe("the contract run's guard", () => {
  it("calls Alpaca's sandbox only, never its production host or anything else", async () => {
    let sent = 0;
    const guarded = guardedFetch((async () => {
      sent += 1;
      return new Response(null);
    }) as typeof fetch);
    await guarded(`${ALPACA.sandbox}/v1/accounts`);
    const production = ALPACA.sandbox.replaceAll(".sandbox.", ".");
    for (const url of [
      `${production}/v1/accounts`,
      "https://paper-api.alpaca.markets/v2/orders",
      "https://data.alpaca.markets/v2/stocks/bars",
      "https://example.com/",
      `${ALPACA.sandbox}.example.com/v1/accounts`,
    ]) {
      await expect(guarded(url), url).rejects.toBeInstanceOf(HostRefused);
    }
    expect(sent).toBe(1);
    // The Broker API's sandbox host and its sandbox auth host (client-credentials.test.ts).
    expect(CONTRACT_HOSTS).toEqual([ALPACA.sandbox, ALPACA.authSandbox]);
  });

  it("is local only: refused under CI before anything is sent", async () => {
    const fake = sandbox();
    for (const CI of ["true", "1"]) {
      await expect(
        runContracts({ CI, ...TEST_KEYS }, { send: fake.send, inGrant }),
      ).rejects.toBeInstanceOf(NotLocal);
    }
    expect(fake.calls).toEqual([]);
  });

  it("says which keys are missing and sends nothing without them", async () => {
    const fake = sandbox();
    const [result] = await runContracts({}, { send: fake.send, inGrant });
    expect(fake.calls).toEqual([]);
    expect(formatContract(result!)).toBe(
      "Alpaca Broker API (sandbox): reachable not tried, parsed not tried, no mismatches. " +
        "ALPACA_BROKER_KEY_ID and ALPACA_BROKER_SECRET_KEY not set: nothing was sent",
    );
    const [one] = await runContracts({ [ALPACA.keyEnv]: "k" }, { send: fake.send, inGrant });
    expect(one!.note).toBe("ALPACA_BROKER_SECRET_KEY not set: nothing was sent");
    expect(fake.calls).toEqual([]);
  });
});

describe("a run against the stand-in", () => {
  it("walks every step through the adapter's own calls, inside the grant, and prints names and yes or no only", async () => {
    const fake = sandbox();
    const recorded = new Map<FixtureName, Recording>();
    const [result] = await runContracts(TEST_KEYS, {
      send: fake.send,
      inGrant,
      pick: zero,
      record: (name, recording) => {
        recorded.set(name, recording);
      },
    });
    expect(result).toMatchObject({ reachable: true, parsed: true, mismatches: [] });
    expect(result!.created).toEqual([
      "account",
      "account (true disclosure)",
      "bank link",
      "transfer",
      "order",
      "transfer (to close)",
      "sweep enrollment",
    ]);
    expect(result!.checks).toEqual([
      "tiers exist: yes",
      "account opened: yes",
      "approved at once: yes",
      "ACTION_REQUIRED for a true disclosure: yes",
      "owner name read: yes",
      "a sweep set at opening: no",
      "bank linked: yes",
      "a second link refused: yes (HTTP 409)",
      // The fixture's funding events are about another link: the run read to the stream's end.
      "bank link approved on the funding stream: no",
      // Opened again where the events cron would start a later read: the stand-in sends its
      // events again.
      `funding stream reopened from an id ${BACK}: yes`,
      "funding event sent again from an id: yes",
      `funding stream reopened from a time ${BACK}: yes`,
      "funding event sent again from a time: yes",
      "transfer sent: yes",
      "a replay gives the same transfer: yes",
      "a replay is marked replayed: yes",
      "transfer listed: yes",
      // The buy waits for the deposit it needs, and the account it trades in.
      "deposit complete: yes",
      "account active: yes",
      "buy placed: yes",
      "found by client_order_id: yes",
      "a repeated client_order_id refused: yes (HTTP 422)",
      "cancel taken: yes",
      "buy canceled when read back: yes",
      "filled_qty read back: yes",
      // A second deposit for the close, read back after Alpaca took the request.
      "close taken: yes",
      "transfer closed when asked: yes",
      "enrollment pending (PENDING_CHANGE): yes",
      "accounts stream read: yes",
      "accounts events seen: yes",
      `accounts stream reopened from an id ${BACK}: yes`,
      "accounts event sent again from an id: yes",
      `accounts stream reopened from a time ${BACK}: yes`,
      "accounts event sent again from a time: yes",
      "trades stream read: yes",
      "trades events seen: yes",
      `trades stream reopened from an id ${BACK}: yes`,
      "trades event sent again from an id: yes",
      `trades stream reopened from a time ${BACK}: yes`,
      "trades event sent again from a time: yes",
    ]);
    const printed = formatContract(result!);
    expect(printed).not.toMatch(UUID);
    expect(printed).not.toMatch(/\d{3}-\d\d-\d{4}|@|gold|AAPL|account_rate|4\.5/);
    for (const key of Object.values(TEST_KEYS)) expect(printed).not.toContain(key);
    // The acting calls were the adapter's own, each with Basic auth, at the sandbox only.
    expect(fake.calls.every((call) => call.basicAuth)).toBe(true);
    expect(fake.calls.filter((call) => call.method === "POST").map((call) => call.path)).toEqual([
      "/v1/accounts",
      "/v1/accounts",
      `/v1/accounts/${IDS.account}/ach_relationships`,
      `/v1/accounts/${IDS.account}/ach_relationships`,
      `/v1/accounts/${IDS.account}/transfers`,
      `/v1/accounts/${IDS.account}/transfers`,
      `/v1/trading/accounts/${IDS.account}/orders`,
      `/v1/trading/accounts/${IDS.account}/orders`,
      `/v1/accounts/${IDS.account}/transfers`,
    ]);
    // Each test transfer's key fits Alpaca's limit; the replay sent the first one's again.
    const keys = fake.calls
      .filter((call) => call.idempotencyKey)
      .map((call) => call.idempotencyKey!);
    expect(keys).toHaveLength(3);
    expect(keys[1]).toBe(keys[0]);
    expect(new Set(keys).size).toBe(2);
    for (const key of keys) expect(key.length).toBeLessThanOrEqual(36);
    // A recording keeps only what Jane reads: each one written is what the stand-in answered in
    // the fixture's shape, without a field more.
    expect([...recorded.keys()].sort()).toEqual(Object.keys(ALPACA_FIXTURES).sort());
    for (const [name, recording] of recorded) {
      const text = JSON.stringify(recording);
      expect(text, name).not.toMatch(/tax_id|date_of_birth|account_rate|rate|message|900-12/);
      expect(holdsKey(recording, TEST_KEYS), name).toBe(false);
      if (name === "transfers-list") continue;
      const { events } = fixtureFile(name);
      expect(recording, name).toEqual(events ? { events } : { response: given(name) });
    }
    expect(recorded.get("transfers-list")).toEqual({
      response: [{ id: IDS.transfer, status: "QUEUED" }, ...answer<object[]>("transfers-list")],
    });
  });

  it("stops at a refused key with one request, and says to check the keys", async () => {
    const fake = fakeAlpaca({
      "GET /v1/cash_interest/apr_tiers": { status: 401, json: { code: 40110000 } },
    });
    const [result] = await runContracts(TEST_KEYS, { send: fake.send, inGrant });
    expect(result).toMatchObject({ reachable: false, note: "HTTP 401: check the two keys" });
    expect(fake.calls).toHaveLength(1);
  });

  it("says when there are no tiers, by the answer's field names, and enrolls in nothing", async () => {
    const fake = sandbox();
    const routes = fakeAlpaca({ "GET /v1/cash_interest/apr_tiers": { json: { apr_tiers: [] } } });
    const send = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith("/apr_tiers")
        ? routes.send(input, init)
        : fake.send(input, init)) as typeof fetch;
    const [result] = await runContracts(TEST_KEYS, { send, inGrant, pick: zero });
    expect(result!.checks).toContain("tiers exist: no");
    expect(result!.note).toBe("no tiers; the answer's fields: apr_tiers");
    expect(result!.created).not.toContain("sweep enrollment");
    expect(fake.calls.some((call) => call.method === "PATCH")).toBe(false);
  });

  it("skips the buy while the deposit hasn't landed, says so, and still tries the close", async () => {
    const fake = sandbox({ lands: false });
    const [result] = await runContracts(TEST_KEYS, {
      send: fake.send,
      inGrant,
      pick: zero,
      waitSeconds: { bank: 1, stream: 1, ready: 0 },
    });
    expect(result!.checks).toEqual(
      expect.arrayContaining([
        "deposit complete: no",
        "account active: yes",
        "buy placed: no (not ready in 0 minutes: skipped)",
        "close taken: yes",
        "transfer closed when asked: yes",
      ]),
    );
    expect(result!.created).not.toContain("order");
    expect(fake.calls.some((call) => call.path.includes("/trading/"))).toBe(false);
  });

  it("cancels an order Alpaca took for a repeated client_order_id too", async () => {
    const fake = sandbox({ repeatTaken: true });
    const [result] = await runContracts(TEST_KEYS, { send: fake.send, inGrant, pick: zero });
    expect(result!.checks).toContain("a repeated client_order_id refused: no");
    expect(result!.created).toContain("order (repeated client_order_id)");
    const cancels = fake.calls.filter(
      (call) => call.method === "DELETE" && call.path.includes("/orders/"),
    );
    expect(cancels).toHaveLength(2);
    expect(new Set(cancels.map((call) => call.path)).size).toBe(2);
  });

  it("reads the funding stream past other accounts' events to the link's own approval", async () => {
    const link = IDS.bank;
    const [documented] = eventsOf("events-funding");
    const others = Array.from({ length: 25 }, () => ({
      ...documented,
      account_id: randomUUID(),
      entity_id: randomUUID(),
    }));
    const fake = sandbox({
      funding: () => [...others, { ...documented, entity_id: link, status_to: "APPROVED" }],
    });
    const recorded = new Map<FixtureName, Recording>();
    const [result] = await runContracts(TEST_KEYS, {
      send: fake.send,
      inGrant,
      pick: zero,
      record: (name, recording) => {
        recorded.set(name, recording);
      },
    });
    expect(result!.checks).toContain("bank link approved on the funding stream: yes");
    // What is kept of the stream stays small: the first events, never all of them.
    const kept = recorded.get("events-funding") as { events: unknown[] };
    expect(kept.events.length).toBeLessThanOrEqual(5);
  });

  it("opens each stream again where the events cron would start a later read, and says whether Alpaca answered and sent the event again", async () => {
    const fake = sandbox({ reopen: { id: "refused", time: "empty" } });
    const now = new Date("2026-12-19T12:00:00.000Z");
    const [result] = await runContracts(TEST_KEYS, {
      send: fake.send,
      inGrant,
      pick: zero,
      now: () => now,
    });
    for (const stream of ["funding", "accounts", "trades"]) {
      expect(result!.checks, stream).toEqual(
        expect.arrayContaining([
          `${stream} stream reopened from an id ${BACK}: no (HTTP 400)`,
          `${stream} event sent again from an id: no`,
          `${stream} stream reopened from a time ${BACK}: yes`,
          `${stream} event sent again from a time: no`,
        ]),
      );
    }
    // Opened from today; then from the last event's id, ALPACA_REWIND_MINUTES back with a random
    // part of zeros, by the stream's own parameter; then as a time, RFC3339 in UTC to the second,
    // ALPACA_REWIND_MINUTES before the earlier of the event's at and its id's time.
    const opened = (path: string) =>
      fake.calls
        .filter((call) => call.path === path)
        .map((call) => [...call.query].map(([key, value]) => `${key}=${value}`).join("&"));
    const back = (event: Record<string, unknown>, id: string) =>
      new Date(
        Math.min(ulidTime(id), Date.parse(event.at as string)) - ALPACA_REWIND_MINUTES * MINUTE,
      )
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z");
    const streams = [
      ["/v2/events/funding/status", "events-funding", "event_id", "since_id"],
      ["/v1/events/accounts/status", "events-accounts", "event_ulid", "since_ulid"],
      ["/v2/events/trades", "events-trades", "event_id", "since_id"],
    ] as const;
    for (const [path, fixture, field, since] of streams) {
      const event = eventsOf(fixture).at(-1)!;
      const last = event[field] as string;
      expect(opened(path), path).toEqual([
        "since=2026-12-19",
        `${since}=${rewound(last)}`,
        `since=${back(event, last)}`,
      ]);
    }
  });

  it("starts the time from the event's own at when that is earlier than its id's time", async () => {
    const [documented] = eventsOf("events-funding");
    const id = documented!.event_id as string;
    const at = new Date(ulidTime(id) - 60 * MINUTE).toISOString();
    const fake = sandbox({ funding: () => [{ ...documented, at }] });
    await runContracts(TEST_KEYS, { send: fake.send, inGrant, pick: zero });
    const times = fake.calls
      .filter((call) => call.path === "/v2/events/funding/status")
      .map((call) => call.query.get("since"))
      .filter((since) => since?.includes("T"));
    const expected = new Date(Date.parse(at) - ALPACA_REWIND_MINUTES * MINUTE).toISOString();
    expect(times).toEqual([`${expected.slice(0, 19)}Z`]);
  });

  it("says so when a stream gave no event to start again from, or one whose id isn't a ULID", async () => {
    const [documented] = eventsOf("events-funding");
    for (const events of [[], [{ ...documented, event_id: "1 OR 1" }]]) {
      const fake = sandbox({ funding: () => events });
      const [result] = await runContracts(TEST_KEYS, { send: fake.send, inGrant, pick: zero });
      expect(result!.checks).toContain("funding stream reopened: no (no event id to start from)");
      const reads = fake.calls.filter((call) => call.path === "/v2/events/funding/status");
      expect(reads).toHaveLength(1);
    }
  });

  it("says when a buy read back doesn't say how much of it filled", async () => {
    const fake = sandbox({ noFilledQty: true });
    const [result] = await runContracts(TEST_KEYS, { send: fake.send, inGrant, pick: zero });
    expect(result!.checks).toEqual(
      expect.arrayContaining(["buy canceled when read back: yes", "filled_qty read back: no"]),
    );
  });

  it("never writes a recording that holds a key, and stops", async () => {
    const fake = fakeAlpaca({
      "GET /v1/cash_interest/apr_tiers": {
        json: { apr_tiers: [{ name: TEST_KEYS[ALPACA.keyEnv], is_default: false }] },
      },
    });
    const written: string[] = [];
    const [result] = await runContracts(TEST_KEYS, {
      send: fake.send,
      inGrant,
      record: (name) => {
        written.push(name);
      },
    });
    expect(written).toEqual([]);
    expect(result!.note).toBe("stopped: Error");
  });
});

describe("what the contract run reports", () => {
  it("names a missing field or another shape, never a value", () => {
    expect(
      shapeMismatches(
        { id: 7, update: { source: "direct" }, tiers: [{ name: 1 }, { name: 2 }], extra: null },
        {
          id: "string",
          name: "string?",
          update: { type: "string" },
          tiers: listOf({ name: "string" }),
          extra: optional({ x: "string" }),
        },
      ),
    ).toEqual([
      "id: expected string, got number",
      "update.type: missing",
      "tiers[].name: expected string, got number",
    ]);
    expect(shapeMismatches({ tiers: null }, { tiers: listOf({ name: "string" }) })).toEqual([
      "tiers: expected array, got null",
    ]);
    const line = formatContract({
      connector: "x",
      reachable: true,
      parsed: true,
      created: ["account"],
      mismatches: ["a.b: missing"],
      checks: ["tiers exist: no"],
      note: "",
    });
    expect(line).toBe(
      "x: reachable yes, parsed yes, made test account, mismatches: a.b: missing\n  tiers exist: no",
    );
  });

  it("keeps only the fields a spec names, and only plain values in them", () => {
    expect(
      cleaned(
        {
          id: "a",
          status: { nested: "no" },
          identity: { given_name: "A", tax_id: "900-12-0001" },
          list: [{ name: "n", rate: 1 }],
          gone: "x",
        },
        {
          id: "string",
          status: "string",
          identity: { given_name: "string" },
          list: listOf({ name: "string" }),
        },
      ),
    ).toEqual({ id: "a", identity: { given_name: "A" }, list: [{ name: "n" }] });
    expect(
      cleaned({ cash_interest: null }, { cash_interest: optional({ USD: "string" }) }),
    ).toEqual({
      cash_interest: null,
    });
  });
});
