import { describe, expect, it } from "vitest";
import { ALPACA, ALPACA_ADAPTERS } from "@/config/connectors";
import { NoCryptoOrders } from "@/lib/brokerage/partner";
import { HostRefused, guardedFetch } from "../contract/guard";
import { NoGrant, withGrant, type Grant } from "../gate";
import { TEST_KEYS, answer, fakeAlpaca, withIds, type Answer, type Call } from "./__fixtures__";
import {
  AlpacaError,
  IDEMPOTENCY_KEY_MAX,
  accountBody,
  alpacaSandbox,
  orderBody,
  parseAccount,
  parseOrder,
  parseOwnerName,
  parseRelationship,
  parseSweepStatus,
  parseTiers,
  parseTransfer,
  relationshipBody,
  sweepBody,
  transferBody,
  type AgreementSigned,
} from "./api";
import { testIdentity } from "./identity";

// Alpaca's sandbox client (spec step 302): what it sends, what it keeps of an answer, and that every
// call but its two reads works only inside the pipeline's grant for its own adapter, never for a
// trial person, with every refusal made before anything is sent. A stand-in answers for the network.

const ACCOUNT = "b9b19618-22dd-4e80-8432-fc9e1ba0b27d";
const BANK = "c9b420e0-ae4e-4f39-bcbf-649b407c2129";
const TRANSFER = "750d8323-19f6-47d5-8e9a-a34ed4a6f2d2";
const ORDER = "7b08df51-c1ac-453c-99f9-323a5f075f0d";
// Alpaca's answers in the fixtures' shapes, with the ids, statuses and names these tests assert set
// here (the documented examples' own): a founder's recorded run replaces the fixtures' values, and
// fixtures.test.ts reads whatever they hold.
const CREATED = withIds(answer("account-created"), {
  id: ACCOUNT,
  account_number: "935142145",
  status: "APPROVED",
});
const LINKED = withIds(answer("ach-relationship"), { id: BANK, status: "QUEUED" });
const QUEUED = withIds(answer("transfer-queued"), { id: TRANSFER, status: "QUEUED" });
const ACCEPTED = withIds(answer("order-accepted"), {
  id: ORDER,
  client_order_id: "5680c4bc-9ac1-4a12-a44c-df427ba53032",
  status: "accepted",
  filled_qty: "0",
});
const EXTENDED = withIds(answer("account-extended"), {
  identity: { given_name: "Strange", family_name: "Elbakyan" },
});
const ENROLLING = withIds(answer("account-sweep-pending"), {
  cash_interest: { USD: { apr_tier_name: "gold", status: "PENDING_CHANGE" } },
});
const TIERS = { apr_tiers: [{ name: "gold", is_default: false }] };
const RETURNED = { id: "497f6eca-6276-4993-bfeb-53cbbbba6f08", status: "RETURNED" };
const SIGNED: AgreementSigned = {
  agreement: "customer_agreement",
  signedAt: new Date("2026-12-18T10:00:00.000Z"),
  ip: "192.0.2.1",
  revision: "22.2024.08",
};
const zero = () => 0;

const grant = (connectorId: string, userId = "sample-person"): Grant => ({
  connectorId,
  actionId: "move-1",
  userId,
  aiGrantId: null,
});
const inGrant = <T>(connectorId: string, run: () => Promise<T>, userId?: string) =>
  withGrant(grant(connectorId, userId), run);

function client(
  routes: Record<string, Answer | ((call: Call) => Answer)>,
  id: string = ALPACA_ADAPTERS.account,
) {
  const fake = fakeAlpaca(routes);
  return { alpaca: alpacaSandbox(id, { env: TEST_KEYS, send: fake.send }), calls: fake.calls };
}

describe("what Jane sends Alpaca", () => {
  it("opens a test identity's account with each agreement's signed_at, ip_address and revision, US stocks only", () => {
    const body = accountBody(testIdentity(zero), [SIGNED], { trueDisclosure: false });
    expect(body.agreements).toEqual([
      {
        agreement: "customer_agreement",
        signed_at: "2026-12-18T10:00:00.000Z",
        ip_address: "192.0.2.1",
        revision: "22.2024.08",
      },
    ]);
    expect(body.enabled_assets).toEqual(["us_equity"]);
    expect(Object.values(body.disclosures)).toEqual([false, false, false, false]);
    expect(body.contact.email_address).toMatch(/^sandbox-\d{12}@example\.com$/);
    expect(body.identity.tax_id).toMatch(/^9\d\d-\d\d-\d{4}$/);
    // No account type and no cash_interest: Alpaca's default account, and the sweep is a move of
    // its own, with the person's yes.
    expect(Object.keys(body).sort()).toEqual([
      "agreements",
      "contact",
      "disclosures",
      "enabled_assets",
      "identity",
    ]);
  });

  it("answers yes to one disclosure question when asked to, Alpaca's way to ACTION_REQUIRED", () => {
    const body = accountBody(testIdentity(zero), [SIGNED], { trueDisclosure: true });
    expect(body.disclosures).toEqual({
      is_control_person: false,
      is_affiliated_exchange_or_finra: false,
      is_politically_exposed: true,
      immediate_family_exposed: false,
    });
  });

  it("refuses an account with no agreement, an IPv6 address, an empty revision or an odd name", () => {
    const identity = testIdentity(zero);
    const no = { trueDisclosure: false };
    expect(() => accountBody(identity, [], no)).toThrow(/NO_AGREEMENTS/);
    for (const bad of [
      { ...SIGNED, ip: "2001:db8::1" },
      { ...SIGNED, ip: "" },
      { ...SIGNED, revision: "" },
      { ...SIGNED, agreement: "Customer Agreement" },
    ]) {
      expect(() => accountBody(identity, [bad], no)).toThrow(/BAD_AGREEMENT/);
    }
  });

  it("links a bank by typed test numbers in the account's own name, never a processor token", () => {
    expect(
      relationshipBody("Avery Sandboxer", { routing: "011000015", account: "123456789012" }),
    ).toEqual({
      account_owner_name: "Avery Sandboxer",
      bank_account_type: "CHECKING",
      bank_account_number: "123456789012",
      bank_routing_number: "011000015",
    });
  });

  it("sends a transfer's amount as dollars and cents, and refuses anything but whole positive cents", () => {
    const move = { relationshipId: BANK, direction: "INCOMING" as const };
    expect(transferBody({ ...move, amountCents: 8412 })).toEqual({
      transfer_type: "ach",
      relationship_id: BANK,
      amount: "84.12",
      direction: "INCOMING",
    });
    expect(transferBody({ ...move, amountCents: 1 }).amount).toBe("0.01");
    for (const amountCents of [0, -100, 12.5, Number.NaN]) {
      expect(() => transferBody({ ...move, amountCents })).toThrow(/BAD_AMOUNT/);
    }
  });

  it("buys by dollar amount, a market order for the day, with Jane's own client_order_id", () => {
    expect(orderBody({ symbol: "AAPL", amountCents: 1234, clientOrderId: "jane_move-1" })).toEqual({
      symbol: "AAPL",
      notional: "12.34",
      side: "buy",
      type: "market",
      time_in_force: "day",
      client_order_id: "jane_move-1",
    });
  });

  it("refuses crypto before anything else about the order", () => {
    // Under $1 and a bad id as well: the crypto refusal comes first.
    expect(() => orderBody({ symbol: "BTC", amountCents: 5, clientOrderId: "not ok!" })).toThrow(
      NoCryptoOrders,
    );
    expect(() => orderBody({ symbol: "AAPL", amountCents: 99, clientOrderId: "jane_1" })).toThrow(
      /BAD_AMOUNT/,
    );
    expect(() => orderBody({ symbol: "aapl!", amountCents: 500, clientOrderId: "jane_1" })).toThrow(
      /BAD_TICKER/,
    );
    expect(() => orderBody({ symbol: "AAPL", amountCents: 500, clientOrderId: "a b" })).toThrow(
      /BAD_ID/,
    );
  });

  it("enrolls in Alpaca's FDIC Bank Sweep by an explicit tier, and no status", () => {
    expect(sweepBody("gold")).toEqual({ cash_interest: { USD: { apr_tier_name: "gold" } } });
  });
});

describe("what Jane keeps of an answer", () => {
  it("reads ids and statuses only", () => {
    expect(parseAccount(CREATED)).toEqual({
      id: ACCOUNT,
      number: "935142145",
      status: "APPROVED",
    });
    expect(parseAccount(answer("account-action-required")).status).toBe("ACTION_REQUIRED");
    expect(parseRelationship(LINKED)).toEqual({ id: BANK, status: "QUEUED" });
    expect(parseTransfer(QUEUED)).toEqual({ id: TRANSFER, status: "QUEUED" });
    expect(parseOrder(ACCEPTED)).toEqual({
      id: ORDER,
      clientOrderId: "5680c4bc-9ac1-4a12-a44c-df427ba53032",
      status: "accepted",
      filledQty: 0,
    });
    expect(parseOwnerName(EXTENDED)).toBe("Strange Elbakyan");
    expect(parseSweepStatus(ENROLLING)).toBe("PENDING_CHANGE");
    expect(parseSweepStatus(CREATED)).toBeNull();
  });

  it("reads how much of a buy filled as the order schema types it, a decimal string, and anything else as not known", () => {
    const filled = (filledQty: unknown) =>
      parseOrder({ ...ACCEPTED, filled_qty: filledQty }).filledQty;
    expect(filled("0")).toBe(0);
    expect(filled("2")).toBe(2);
    expect(filled("0.0123")).toBe(0.0123);
    const unknown = [undefined, null, "", " 1", "-1", "1e3", "0x10", "1.", ".5", "1,000", "NaN"];
    for (const value of [...unknown, 0, 2, true, {}]) {
      expect(filled(value), String(value)).toBeNull();
    }
  });

  it("refuses an answer without an id that is a UUID, or without a status", () => {
    for (const bad of [
      null,
      [],
      {},
      { id: "1", status: "APPROVED" },
      { id: ACCOUNT },
      { id: ACCOUNT, status: "" },
    ]) {
      expect(() => parseAccount(bad)).toThrow(/BAD_RESPONSE/);
    }
    expect(() => parseOwnerName({ identity: { given_name: "Avery" } })).toThrow(/BAD_RESPONSE/);
  });

  it("reads the tiers by name only, and none whatever shape none takes", () => {
    expect(parseTiers(TIERS)).toEqual([{ name: "gold", isDefault: false }]);
    // The docs show no answer with no tiers: an empty list, null and no list all read as none.
    for (const none of [{ apr_tiers: [] }, { apr_tiers: null }, {}, null, []]) {
      expect(parseTiers(none)).toEqual([]);
    }
    const tiers = parseTiers({
      apr_tiers: [{ name: "a", is_default: true, rate: 4.5 }, { rate: 1 }],
    });
    expect(tiers).toEqual([{ name: "a", isDefault: true }]);
    expect(JSON.stringify(tiers)).not.toMatch(/rate|4\.5/);
  });
});

describe("the client", () => {
  it("sends nothing with a key missing or blank", async () => {
    for (const env of [{}, { ...TEST_KEYS, [ALPACA.keyEnv]: " " }, { [ALPACA.keyEnv]: "k" }]) {
      const fake = fakeAlpaca({});
      const alpaca = alpacaSandbox(ALPACA_ADAPTERS.funding, { env, send: fake.send });
      await expect(alpaca.aprTiers()).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
      expect(fake.calls).toEqual([]);
    }
  });

  it("calls the sandbox host only, with Basic auth, asking for JSON", async () => {
    const urls: string[] = [];
    const fake = fakeAlpaca({ "GET /v1/cash_interest/apr_tiers": { json: TIERS } });
    const send = (async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(input));
      expect(init?.redirect).toBe("error");
      return fake.send(input, init);
    }) as typeof fetch;
    const alpaca = alpacaSandbox(ALPACA_ADAPTERS.funding, { env: TEST_KEYS, send });
    await expect(alpaca.aprTiers()).resolves.toEqual([{ name: "gold", isDefault: false }]);
    expect(urls).toEqual([`${ALPACA.sandbox}/v1/cash_interest/apr_tiers`]);
    expect(fake.calls[0]).toMatchObject({ basicAuth: true, accept: "application/json" });
  });

  it("refuses any host but the sandbox's before the request leaves", async () => {
    let sent = 0;
    const send = guardedFetch((async () => {
      sent += 1;
      return new Response("{}");
    }) as typeof fetch);
    // Alpaca's production host, made here rather than written: it is in no file under src/.
    const production = ALPACA.sandbox.replaceAll(".sandbox.", ".");
    for (const url of [`${production}/v1/accounts`, "https://example.com/v1/accounts"]) {
      await expect(send(url)).rejects.toThrow(HostRefused);
    }
    expect(sent).toBe(0);
  });

  it("acts only inside a grant naming its own adapter, never for a trial person, and sends nothing otherwise", async () => {
    const { alpaca, calls } = client({ "POST /v1/accounts": { json: CREATED } });
    const body = accountBody(testIdentity(zero), [SIGNED], { trueDisclosure: false });
    await expect(alpaca.openAccount(body)).rejects.toThrow(NoGrant);
    await expect(inGrant(ALPACA_ADAPTERS.funding, () => alpaca.openAccount(body))).rejects.toThrow(
      NoGrant,
    );
    await expect(inGrant("alpaca", () => alpaca.openAccount(body))).rejects.toThrow(NoGrant);
    await expect(
      inGrant(ALPACA_ADAPTERS.account, () => alpaca.openAccount(body), "trial_someone"),
    ).rejects.toThrow(NoGrant);
    expect(calls).toEqual([]);
    await expect(inGrant(ALPACA_ADAPTERS.account, () => alpaca.openAccount(body))).resolves.toEqual(
      {
        id: ACCOUNT,
        number: "935142145",
        status: "APPROVED",
      },
    );
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /v1/accounts"]);
  });

  it("shuts every acting call outside its grant: bank, transfers, sweep, orders", async () => {
    const { alpaca, calls } = client({});
    const transfer = transferBody({
      relationshipId: BANK,
      amountCents: 100,
      direction: "INCOMING",
    });
    const order = orderBody({ symbol: "AAPL", amountCents: 100, clientOrderId: "jane_1" });
    const acting = [
      () => alpaca.accountOwnerName(ACCOUNT),
      () => alpaca.accountStatus(ACCOUNT),
      () =>
        alpaca.linkBank(ACCOUNT, relationshipBody("A B", { routing: "011000015", account: "1" })),
      () => alpaca.releaseTransfer(ACCOUNT, transfer, "jane_1"),
      () => alpaca.transferStatus(ACCOUNT, TRANSFER),
      () => alpaca.cancelTransfer(ACCOUNT, TRANSFER),
      () => alpaca.enrollSweep(ACCOUNT, "gold"),
      () => alpaca.placeOrder(ACCOUNT, order),
      () => alpaca.orderByClientId(ACCOUNT, "jane_1"),
      () => alpaca.cancelOrder(ACCOUNT, ORDER),
    ];
    for (const call of acting) await expect(call()).rejects.toThrow(NoGrant);
    expect(Object.keys(alpaca).sort()).toEqual([
      "accountOwnerName",
      "accountStatus",
      "aprTiers",
      "cancelOrder",
      "cancelTransfer",
      "enrollSweep",
      "linkBank",
      "openAccount",
      "openStream",
      "orderByClientId",
      "placeOrder",
      "releaseTransfer",
      "transferStatus",
    ]);
    expect(calls).toEqual([]);
  });

  it("answers a second bank link with Alpaca's 409 as already linked", async () => {
    const { alpaca } = client({
      "POST /v1/accounts/:id/ach_relationships": {
        status: 409,
        json: { code: 40910000, message: "x" },
      },
    });
    const body = relationshipBody("A B", { routing: "011000015", account: "123" });
    await expect(
      inGrant(ALPACA_ADAPTERS.account, () => alpaca.linkBank(ACCOUNT, body)),
    ).rejects.toMatchObject({
      status: 409,
      code: "ALREADY_LINKED",
    });
  });

  it("keeps Alpaca's status and number on a refusal, never its message", async () => {
    const { alpaca } = client({
      "POST /v1/accounts": {
        status: 422,
        json: { code: 42210000, message: "tax_id 123-45-6789 is invalid" },
      },
    });
    const body = accountBody(testIdentity(zero), [SIGNED], { trueDisclosure: false });
    const error = await inGrant(ALPACA_ADAPTERS.account, () => alpaca.openAccount(body)).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(AlpacaError);
    expect(error).toMatchObject({ status: 422, code: "REFUSED", partnerCode: 42210000 });
    expect(String((error as Error).message)).not.toMatch(/tax_id|6789/);
  });

  it("releases a transfer with an Idempotency-Key of at most 36 characters, and says when Alpaca replayed it", async () => {
    const { alpaca, calls } = client(
      {
        "POST /v1/accounts/:id/transfers": {
          json: QUEUED,
          headers: { "idempotency-replayed": "true" },
        },
      },
      ALPACA_ADAPTERS.funding,
    );
    const body = transferBody({ relationshipId: BANK, amountCents: 8412, direction: "INCOMING" });
    const key = `jane_${"c".repeat(25)}`;
    const release = (k: string) =>
      inGrant(ALPACA_ADAPTERS.funding, () => alpaca.releaseTransfer(ACCOUNT, body, k));
    for (const bad of ["", "x".repeat(IDEMPOTENCY_KEY_MAX + 1), `${key}_cancel`]) {
      await expect(release(bad)).rejects.toMatchObject({ code: "BAD_KEY" });
    }
    expect(calls).toEqual([]);
    await expect(release(key)).resolves.toEqual({ id: TRANSFER, status: "QUEUED", replayed: true });
    expect(calls[0]).toMatchObject({
      path: `/v1/accounts/${ACCOUNT}/transfers`,
      idempotencyKey: key,
      body: { transfer_type: "ach", relationship_id: BANK, amount: "84.12", direction: "INCOMING" },
    });
    expect(IDEMPOTENCY_KEY_MAX).toBe(36);
  });

  it("refuses ids that aren't UUIDs before anything is sent", async () => {
    const { alpaca, calls } = client({}, ALPACA_ADAPTERS.funding);
    await expect(
      inGrant(ALPACA_ADAPTERS.funding, () => alpaca.cancelTransfer("../accounts", TRANSFER)),
    ).rejects.toMatchObject({ code: "BAD_ID" });
    await expect(
      inGrant(ALPACA_ADAPTERS.funding, () => alpaca.enrollSweep(`${ACCOUNT}?x=1`, "gold")),
    ).rejects.toMatchObject({ code: "BAD_ID" });
    expect(calls).toEqual([]);
  });

  it("reads a transfer's status from the account's list, and closes one", async () => {
    const { alpaca, calls } = client(
      {
        // A list that pages as limit and offset ask.
        "GET /v1/accounts/:id/transfers": (call) => ({
          json: [RETURNED].slice(Number(call.query.get("offset") ?? 0)),
        }),
        "DELETE /v1/accounts/:id/transfers/:transfer": { status: 200, json: {} },
      },
      ALPACA_ADAPTERS.funding,
    );
    const returned = RETURNED.id;
    const run = <T>(f: () => Promise<T>) => inGrant(ALPACA_ADAPTERS.funding, f);
    await expect(run(() => alpaca.transferStatus(ACCOUNT, returned))).resolves.toBe("RETURNED");
    await expect(run(() => alpaca.transferStatus(ACCOUNT, TRANSFER))).resolves.toBeNull();
    await expect(run(() => alpaca.cancelTransfer(ACCOUNT, TRANSFER))).resolves.toBe(true);
    // Not on the first page: the next one, from where it ended, comes back empty.
    expect(calls.map((c) => `${c.method} ${c.path}?${c.query}`)).toEqual([
      `GET /v1/accounts/${ACCOUNT}/transfers?limit=100`,
      `GET /v1/accounts/${ACCOUNT}/transfers?limit=100`,
      `GET /v1/accounts/${ACCOUNT}/transfers?limit=100&offset=1`,
      `DELETE /v1/accounts/${ACCOUNT}/transfers/${TRANSFER}?`,
    ]);
  });

  it("enrolls with the tier by name and reads back PENDING_CHANGE", async () => {
    const { alpaca, calls } = client(
      { "PATCH /v1/accounts/:id": { json: ENROLLING } },
      ALPACA_ADAPTERS.funding,
    );
    await expect(
      inGrant(ALPACA_ADAPTERS.funding, () => alpaca.enrollSweep(ACCOUNT, "gold")),
    ).resolves.toBe("PENDING_CHANGE");
    expect(calls[0]!.body).toEqual({ cash_interest: { USD: { apr_tier_name: "gold" } } });
  });

  it("finds an order by Jane's id, cancels it, and tells a 422 from a failure", async () => {
    let cancel: Answer = { status: 204 };
    const { alpaca, calls } = client(
      {
        "GET /v1/trading/accounts/:id/orders:by_client_order_id": (call) =>
          call.query.get("client_order_id") === "jane_1"
            ? { json: ACCEPTED }
            : { status: 404, json: { code: 40410000, message: "x" } },
        "DELETE /v1/trading/accounts/:id/orders/:order": () => cancel,
      },
      ALPACA_ADAPTERS.orders,
    );
    const run = <T>(f: () => Promise<T>) => inGrant(ALPACA_ADAPTERS.orders, f);
    await expect(run(() => alpaca.orderByClientId(ACCOUNT, "jane_1"))).resolves.toMatchObject({
      id: ORDER,
      status: "accepted",
    });
    await expect(run(() => alpaca.orderByClientId(ACCOUNT, "jane_2"))).resolves.toBeNull();
    await expect(run(() => alpaca.cancelOrder(ACCOUNT, ORDER))).resolves.toBe(true);
    cancel = { status: 422, json: { code: 42210000, message: "x" } };
    await expect(run(() => alpaca.cancelOrder(ACCOUNT, ORDER))).resolves.toBe(false);
    cancel = { status: 500, json: { code: 50010000, message: "x" } };
    await expect(run(() => alpaca.cancelOrder(ACCOUNT, ORDER))).rejects.toMatchObject({
      status: 500,
    });
    expect(calls).toHaveLength(5);
  });

  it("never sends a buy twice: with no answer it reads the order back by Jane's id", async () => {
    let posts = 0;
    const fake = fakeAlpaca({
      "GET /v1/trading/accounts/:id/orders:by_client_order_id": { json: ACCEPTED },
    });
    const send = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts += 1;
        throw new DOMException("The operation timed out.", "TimeoutError");
      }
      return fake.send(input, init);
    }) as typeof fetch;
    const alpaca = alpacaSandbox(ALPACA_ADAPTERS.orders, { env: TEST_KEYS, send });
    const order = orderBody({ symbol: "AAPL", amountCents: 100, clientOrderId: "jane_1" });
    await expect(
      inGrant(ALPACA_ADAPTERS.orders, () => alpaca.placeOrder(ACCOUNT, order)),
    ).resolves.toMatchObject({ id: ORDER });
    expect(posts).toBe(1);
    expect(fake.calls.map((c) => c.query.get("client_order_id"))).toEqual(["jane_1"]);
  });

  it("takes Alpaca's refusal of a buy as no order, without reading it back", async () => {
    const { alpaca, calls } = client(
      {
        "POST /v1/trading/accounts/:id/orders": {
          status: 422,
          json: { code: 42210000, message: "x" },
        },
      },
      ALPACA_ADAPTERS.orders,
    );
    const order = orderBody({ symbol: "AAPL", amountCents: 100, clientOrderId: "jane_1" });
    await expect(
      inGrant(ALPACA_ADAPTERS.orders, () => alpaca.placeOrder(ACCOUNT, order)),
    ).rejects.toMatchObject({ status: 422 });
    expect(calls.map((c) => c.method)).toEqual(["POST"]);
  });

  it("opens a stream from an event id by its own parameter, from a time, or from a day, with no grant", async () => {
    const body = () => ({ stream: new ReadableStream<Uint8Array>({ start: (c) => c.close() }) });
    const fake = fakeAlpaca({
      "GET /v1/events/accounts/status": body,
      "GET /v2/events/funding/status": body,
      "GET /v2/events/trades": body,
    });
    const alpaca = alpacaSandbox(ALPACA_ADAPTERS.account, { env: TEST_KEYS, send: fake.send });
    const signal = new AbortController().signal;
    const ulid = "01F84ZC0H0Q1QN7XPNWX44HF5J";
    await alpaca.openStream("accounts", { cursor: ulid }, signal);
    await alpaca.openStream("funding", { cursor: ulid }, signal);
    await alpaca.openStream("trades", { day: "2026-12-11" }, signal);
    // A time as SSE Events reads since: RFC3339 in UTC, to the second, rounded down.
    await alpaca.openStream("accounts", { time: new Date("2026-12-19T01:55:00.999Z") }, signal);
    await alpaca.openStream("trades", { time: new Date("2026-12-19T09:30:00+05:00") }, signal);
    expect(fake.calls.map((c) => `${c.path}?${c.query}`)).toEqual([
      `/v1/events/accounts/status?since_ulid=${ulid}`,
      `/v2/events/funding/status?since_id=${ulid}`,
      "/v2/events/trades?since=2026-12-11",
      "/v1/events/accounts/status?since=2026-12-19T01%3A55%3A00Z",
      "/v2/events/trades?since=2026-12-19T04%3A30%3A00Z",
    ]);
    // As sent: "Z", never a "+" a query reads as a space.
    expect(fake.calls.slice(3).map((c) => c.query.get("since"))).toEqual([
      "2026-12-19T01:55:00Z",
      "2026-12-19T04:30:00Z",
    ]);
    expect(fake.calls.every((c) => c.accept === "text/event-stream")).toBe(true);
    await expect(alpaca.openStream("trades", { cursor: "1 OR 1" }, signal)).rejects.toMatchObject({
      code: "BAD_ID",
    });
    await expect(alpaca.openStream("trades", { day: "today" }, signal)).rejects.toMatchObject({
      code: "BAD_DAY",
    });
    for (const time of [new Date("not a time"), new Date("+010000-01-01T00:00:00Z")]) {
      await expect(alpaca.openStream("trades", { time }, signal)).rejects.toMatchObject({
        code: "BAD_TIME",
      });
    }
    expect(fake.calls).toHaveLength(5);
  });

  it("refuses a stream Alpaca won't open, with its status", async () => {
    const fake = fakeAlpaca({
      "GET /v2/events/trades": { status: 410, json: { code: 41010000, message: "x" } },
    });
    const alpaca = alpacaSandbox(ALPACA_ADAPTERS.account, { env: TEST_KEYS, send: fake.send });
    await expect(
      alpaca.openStream("trades", { day: "2026-12-11" }, new AbortController().signal),
    ).rejects.toMatchObject({ status: 410, code: "REFUSED" });
  });
});
