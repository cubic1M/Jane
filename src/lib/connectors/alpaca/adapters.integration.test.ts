import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Alpaca's three sandbox adapters through step 309's pipeline, against a real, migrated Postgres
// and a stand-in for Alpaca's sandbox (spec step 302): a sample person's test account opened with
// the agreements on record, its bank linked in the account's own name, ACH in and out on the Dwolla
// pattern, Alpaca's FDIC Bank Sweep by tier, and buys by dollar amount. Every refusal comes before
// any call to Alpaca; Alpaca's ids stay in the vault; with the core's switch off nothing is open and
// everyone keeps the simulated seams.

vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});
const locks = vi.hoisted(() => ({ core: undefined as unknown }));
vi.mock("@/config/real-money", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/real-money")>()),
  get PERMISSION_CORE() {
    return locks.core;
  },
}));

import {
  ALPACA_ADAPTERS,
  CONNECTOR_ACTION_CAP_CENTS,
  CONNECTOR_HOLD_MINUTES,
} from "@/config/connectors";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { STAND_IN_PARTNER } from "@/config/money-movement";
import { brokeragePartner, simulatedBrokerage } from "@/lib/brokerage/partner";
import { db } from "@/lib/db";
import { moneyPartnerFor } from "@/lib/money-movement/partner";
import { systemDb } from "@/lib/system-db";
import { realPerson, removePeople, samplePerson, trialPerson } from "../__fixtures__/people";
import { grantAccess, grantConsent } from "../consent";
import { moveOn } from "../events";
import { NoGrant, withGrant } from "../gate";
import {
  answerAction,
  cancelAction,
  executeAction,
  planAction,
  type PlannedAction,
} from "../pipeline";
import { connectorById, useConnectorsForTests, whyUnavailable } from "../registry";
import { SIMULATED, refOf } from "../sandbox/shared";
import type { ActionDetails } from "../types";
import { TEST_KEYS, answer, fakeAlpaca, withIds } from "./__fixtures__";
import type { AccountBody, sweepBody } from "./api";
import { NO_ANSWER_NOTE, alpacaSandboxAdapters } from "./connector";
import { tradeMeaning } from "./events";
import { isTestSsn, routingNumberValid } from "./identity";
import { SWEEP_NAME } from "./sweep";
import { changeVault, readVault } from "./vault";

const url = process.env.TEST_DATABASE_URL;
const ON = { production: false, local: true };
const MINUTE = 60 * 1000;
type SweepBody = ReturnType<typeof sweepBody>;
// The account number the stand-in gives every account it opens: set here, not read from the
// fixture, which a founder's recording replaces (and Alpaca's Account schema allows null).
const NUMBER = "935142145";
const T0 = new Date(Date.now() - 3 * 24 * 60 * MINUTE);
const afterHold = new Date(T0.getTime() + (CONNECTOR_HOLD_MINUTES.money + 1) * MINUTE);
const WHY = "Test: reads and writes what Alpaca's sandbox adapters keep";
const system = () => systemDb(WHY, db);
const { account: ACCOUNT, funding: FUNDING, orders: ORDERS } = ALPACA_ADAPTERS;

// Alpaca's sandbox as the stand-in plays it: fresh ids for everything it makes, the account's name
// as it was sent, a transfer replayed for a key it has seen, and knobs for the statuses it answers:
// what a close or a cancel it took leaves the transfer or order at (null: as it was), and how much
// of the buy a cancel leaves filled (null: as it was; every order starts with nothing filled, set
// here, not read from the fixture), a first answer to a transfer or an order that never comes
// back, though it was made, and an order that never got there at all.
function alpacaStandIn() {
  const knobs = {
    account: "APPROVED",
    bank: "QUEUED",
    transfer: "QUEUED",
    tiers: answer("apr-tiers") as unknown,
    close: 200,
    closeTo: "CANCELED" as string | null,
    cancelTo: "canceled" as string | null,
    filledAtCancel: null as string | null,
    dropTransfer: 0,
    dropOrder: 0,
    loseOrder: 0,
  };
  const names = new Map<string, unknown>();
  const transfers = new Map<string, { id: string; status: string }>();
  const orders = new Map<string, { id: string; status: string; filled_qty?: string }>();
  const idIn = (path: string, at: number) => path.split("/")[at]!;
  const fake = fakeAlpaca({
    "GET /v1/cash_interest/apr_tiers": () => ({ json: knobs.tiers }),
    "POST /v1/accounts": (call) => {
      const body = call.body as AccountBody;
      const id = randomUUID();
      names.set(id, {
        given_name: body.identity.given_name,
        family_name: body.identity.family_name,
      });
      const status = body.disclosures.is_politically_exposed ? "ACTION_REQUIRED" : knobs.account;
      return { json: withIds(answer("account-created"), { id, account_number: NUMBER, status }) };
    },
    "GET /v1/accounts/:id": (call) => ({
      json: withIds(answer("account-extended"), {
        id: idIn(call.path, 3),
        identity: names.get(idIn(call.path, 3)),
      }),
    }),
    "POST /v1/accounts/:id/ach_relationships": () => ({
      json: withIds(answer("ach-relationship"), { id: randomUUID(), status: knobs.bank }),
    }),
    "POST /v1/accounts/:id/transfers": (call) => {
      const key = call.idempotencyKey ?? "";
      const seen = transfers.get(key);
      const made = seen ?? { id: randomUUID(), status: knobs.transfer };
      transfers.set(key, made);
      if (knobs.dropTransfer > 0) {
        knobs.dropTransfer -= 1;
        throw new TypeError("fetch failed");
      }
      return seen
        ? {
            json: withIds(answer("transfer-queued"), seen),
            headers: { "idempotency-replayed": "true" },
          }
        : { json: withIds(answer("transfer-queued"), made) };
    },
    "GET /v1/accounts/:id/transfers": () => ({ json: [...transfers.values()] }),
    "DELETE /v1/accounts/:id/transfers/:transfer": (call) => {
      if (knobs.close !== 200)
        return { status: knobs.close, json: { code: 42210000, message: "x" } };
      for (const t of transfers.values()) {
        if (t.id === idIn(call.path, 5) && knobs.closeTo) t.status = knobs.closeTo;
      }
      return { json: {} };
    },
    // The tier sent, at the status Update an Account documents after any change: set here, so a
    // founder's recording of one enrollment can't change what these tests expect.
    "PATCH /v1/accounts/:id": (call) => ({
      json: withIds(answer("account-sweep-pending"), {
        id: idIn(call.path, 3),
        cash_interest: {
          USD: {
            apr_tier_name: (call.body as SweepBody).cash_interest.USD.apr_tier_name,
            status: "PENDING_CHANGE",
          },
        },
      }),
    }),
    "POST /v1/trading/accounts/:id/orders": (call) => {
      const clientOrderId = (call.body as { client_order_id: string }).client_order_id;
      if (knobs.loseOrder > 0) {
        knobs.loseOrder -= 1;
        throw new TypeError("fetch failed");
      }
      const made = { id: randomUUID(), status: "accepted", filled_qty: "0" };
      orders.set(clientOrderId, made);
      if (knobs.dropOrder > 0) {
        knobs.dropOrder -= 1;
        throw new TypeError("fetch failed");
      }
      return {
        json: withIds(answer("order-accepted"), { ...made, client_order_id: clientOrderId }),
      };
    },
    "GET /v1/trading/accounts/:id/orders:by_client_order_id": (call) => {
      const clientOrderId = call.query.get("client_order_id") ?? "";
      const found = orders.get(clientOrderId);
      return found
        ? { json: withIds(answer("order-accepted"), { ...found, client_order_id: clientOrderId }) }
        : { status: 404, json: { code: 40410000, message: "x" } };
    },
    "DELETE /v1/trading/accounts/:id/orders/:order": (call) => {
      for (const o of orders.values()) {
        if (o.id !== idIn(call.path, 6)) continue;
        if (knobs.cancelTo) o.status = knobs.cancelTo;
        if (knobs.filledAtCancel !== null) o.filled_qty = knobs.filledAtCancel;
      }
      return { status: 204 };
    },
  });
  return { ...fake, knobs, transfers, orders };
}

describe.runIf(url)("Alpaca's sandbox adapters through the pipeline", () => {
  const people: string[] = [];
  let alpaca: ReturnType<typeof alpacaStandIn>;
  const logged: string[] = [];

  const plan = (userId: string, connectorId: string, request: ActionDetails, now = T0) =>
    planAction(userId, connectorId, request, { idempotencyKey: randomUUID(), now });
  const yes = (userId: string, planned: PlannedAction, now = T0) =>
    answerAction(
      userId,
      planned.id,
      { yes: true, amountCents: planned.amountCents, fingerprint: planned.fingerprint },
      { now },
    );
  const row = (id: string) => system().connectorAction.findUniqueOrThrow({ where: { id } });
  const sent = () => alpaca.calls.map((call) => `${call.method} ${call.path}`);

  async function sample() {
    const id = await samplePerson(db);
    people.push(id);
    await grantConsent(id, ACCOUNT, ["open_accounts"], { now: T0 });
    await grantConsent(id, FUNDING, ["move_own_money"], { now: T0 });
    await grantConsent(id, ORDERS, ["place_orders"], { now: T0 });
    return id;
  }
  // A test row of the person's agreement with Alpaca, as step 309's consent record keeps one.
  const agreed = (userId: string, fields: Record<string, unknown> = {}) =>
    system().connectorConsent.create({
      data: {
        userId,
        connectorId: ACCOUNT,
        kind: "agreement",
        scopes: [],
        agreement: "customer_agreement",
        ip: "192.0.2.1",
        agreementRevision: "22.2024.08",
        shownText: "A test agreement row: Alpaca's sandbox, test identities only.",
        textVersion: "test",
        grantedAt: T0,
        ...fields,
      },
    });
  // A vault as opening the test account and linking its bank leaves it.
  async function opened(userId: string, bankStatus = "APPROVED") {
    const ids = { account: randomUUID(), bank: randomUUID() };
    await changeVault(
      userId,
      (v) => ({
        ...v,
        account: { id: ids.account, number: NUMBER, status: "APPROVED" },
        bank: { id: ids.bank, status: bankStatus },
      }),
      { client: db },
    );
    return ids;
  }
  // Nothing of Alpaca's ids in any row about the person but the vault's, or in any log line.
  async function nowhereBut(userId: string, ids: string[]) {
    const [moves, audits, events, consents, vault] = await Promise.all([
      system().connectorAction.findMany({ where: { userId } }),
      system().auditLog.findMany({ where: { OR: [{ targetId: userId }, { actorId: userId }] } }),
      system().analyticsEvent.findMany({ where: { userId } }),
      system().connectorConsent.findMany({ where: { userId } }),
      system().connectorCredential.findMany({ where: { userId } }),
    ]);
    expect(moves.length).toBeGreaterThan(0);
    const text = JSON.stringify([moves, audits, events, consents, vault, logged]);
    for (const id of ids) expect(text).not.toContain(id);
  }

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 5).toString("base64")));
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    vi.stubEnv("CONNECTORS_KILLED", "");
    locks.core = ON;
    alpaca = alpacaStandIn();
    useConnectorsForTests(alpacaSandboxAdapters({ env: TEST_KEYS, send: alpaca.send, client: db }));
    logged.length = 0;
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      });
    }
  });
  afterEach(() => {
    useConnectorsForTests(null);
    vi.restoreAllMocks();
  });

  describe("the test account", () => {
    it("asks Alpaca nothing before the yes and the hold, then opens it with the agreements on record", async () => {
      const userId = await sample();
      await agreed(userId);
      const planned = await plan(userId, ACCOUNT, { kind: "open_account" });
      expect(planned.summary).toBe("Open a test account at Alpaca's sandbox");
      await yes(userId, planned);
      await expect(executeAction(userId, planned.id, { now: T0 })).resolves.toBe("skipped");
      expect(alpaca.calls).toEqual([]);
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe(
        "succeeded",
      );
      expect(sent()).toEqual(["POST /v1/accounts"]);
      const body = alpaca.calls[0]!.body as AccountBody;
      expect(body.agreements).toEqual([
        {
          agreement: "customer_agreement",
          signed_at: T0.toISOString(),
          ip_address: "192.0.2.1",
          revision: "22.2024.08",
        },
      ]);
      expect(body.enabled_assets).toEqual(["us_equity"]);
      expect(body.disclosures.is_politically_exposed).toBe(false);
      // A test identity, never the sample person's own details.
      expect(body.contact.email_address).toMatch(/^sandbox-\d{12}@example\.com$/);
      expect(isTestSsn(body.identity.tax_id)).toBe(true);
      const person = await system().user.findUniqueOrThrow({ where: { id: userId } });
      expect(JSON.stringify(body)).not.toContain(person.email!);

      const vault = await readVault(userId, { client: db });
      expect(vault.account).toMatchObject({ number: NUMBER, status: "APPROVED" });
      const move = await row(planned.id);
      expect(move).toMatchObject({
        status: "succeeded",
        externalRef: refOf("acct", vault.account!.id),
        note: "Alpaca's sandbox approved the test account.",
        simulated: true,
      });
      // Never a key, a tax id, a date of birth or the identity's name, anywhere Jane keeps.
      await nowhereBut(userId, [
        vault.account!.id,
        NUMBER,
        body.identity.tax_id,
        body.identity.date_of_birth,
        body.contact.email_address,
        TEST_KEYS.ALPACA_BROKER_SECRET_KEY,
      ]);
      const stored = await system().auditLog.findMany({
        where: { targetId: userId, event: "connector_credential_stored" },
      });
      expect(stored.map((a) => a.metadata)).toEqual([{ connector: ACCOUNT, holds: "account" }]);
    });

    it("answers yes to a disclosure question when asked, and waits on ACTION_REQUIRED", async () => {
      const userId = await sample();
      await agreed(userId);
      const planned = await plan(userId, ACCOUNT, { kind: "open_account", trueDisclosure: true });
      await yes(userId, planned);
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe(
        "partner_pending",
      );
      expect((alpaca.calls[0]!.body as AccountBody).disclosures.is_politically_exposed).toBe(true);
      expect((await readVault(userId, { client: db })).account?.status).toBe("ACTION_REQUIRED");
      expect((await row(planned.id)).note).toBe(
        "Alpaca's sandbox needs more before it approves the test account.",
      );
    });

    it("refuses without a customer agreement on record, or one Alpaca can't take, before any call", async () => {
      const userId = await sample();
      await expect(plan(userId, ACCOUNT, { kind: "open_account" })).rejects.toMatchObject({
        reason: "check_failed",
      });
      await agreed(userId, { ip: "2001:db8::1" });
      await expect(plan(userId, ACCOUNT, { kind: "open_account" })).rejects.toMatchObject({
        reason: "check_failed",
      });
      // A revision not in Alpaca's documented form (XX.YYYY.MM) is refused at the plan too, not
      // with a 422 at the run.
      const other = await sample();
      await agreed(other, { agreementRevision: "22.2024.8" });
      await expect(plan(other, ACCOUNT, { kind: "open_account" })).rejects.toMatchObject({
        reason: "check_failed",
      });
      expect(alpaca.calls).toEqual([]);
    });

    it("opens one test account per person", async () => {
      const userId = await sample();
      await agreed(userId);
      await opened(userId);
      await expect(plan(userId, ACCOUNT, { kind: "open_account" })).rejects.toMatchObject({
        reason: "check_failed",
      });
      expect(alpaca.calls).toEqual([]);
    });
  });

  describe("the test bank", () => {
    it("links typed test numbers in the account's own name, once", async () => {
      const userId = await sample();
      await agreed(userId);
      const opening = await plan(userId, ACCOUNT, { kind: "open_account" });
      await yes(userId, opening);
      await executeAction(userId, opening.id, { now: afterHold });
      const identity = (alpaca.calls[0]!.body as AccountBody).identity;

      const link = await plan(userId, ACCOUNT, { kind: "link_bank" }, afterHold);
      await yes(userId, link, afterHold);
      const later = new Date(afterHold.getTime() + CONNECTOR_HOLD_MINUTES.money * MINUTE);
      await expect(executeAction(userId, link.id, { now: later })).resolves.toBe("partner_pending");
      const accountId = (await readVault(userId, { client: db })).account!.id;
      expect(sent().slice(1)).toEqual([
        `GET /v1/accounts/${accountId}`,
        `POST /v1/accounts/${accountId}/ach_relationships`,
      ]);
      const body = alpaca.calls[2]!.body as Record<string, string>;
      expect(body.account_owner_name).toBe(`${identity.given_name} ${identity.family_name}`);
      expect(body.bank_account_type).toBe("CHECKING");
      expect(routingNumberValid(body.bank_routing_number!)).toBe(true);
      expect(body.bank_account_number).toMatch(/^\d{12}$/);
      expect(Object.keys(body).sort()).toEqual([
        "account_owner_name",
        "bank_account_number",
        "bank_account_type",
        "bank_routing_number",
      ]);
      const vault = await readVault(userId, { client: db });
      expect(vault.bank).toMatchObject({ status: "QUEUED" });
      expect((await row(link.id)).externalRef).toBe(refOf("bank", vault.bank!.id));
      // One relationship per account: a second link is refused before Alpaca's 409.
      const calls = alpaca.calls.length;
      await expect(plan(userId, ACCOUNT, { kind: "link_bank" }, later)).rejects.toMatchObject({
        reason: "check_failed",
      });
      expect(alpaca.calls).toHaveLength(calls);
      await nowhereBut(userId, [
        vault.bank!.id,
        body.bank_account_number!,
        body.bank_routing_number!,
      ]);
    });
  });

  describe("money in and out", () => {
    it("sends nothing until the hold is over, then releases once with a key from the move's id", async () => {
      const userId = await sample();
      await opened(userId);
      const planned = await plan(userId, FUNDING, { kind: "deposit", amountCents: 8412 });
      expect(planned.summary).toBe(
        "Move $84.12 from the test bank to the test account at Alpaca's sandbox",
      );
      await yes(userId, planned);
      await expect(executeAction(userId, planned.id, { now: T0 })).resolves.toBe("skipped");
      expect(alpaca.calls).toEqual([]);
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe(
        "partner_pending",
      );
      expect(alpaca.calls).toHaveLength(1);
      const release = alpaca.calls[0]!;
      expect(release.idempotencyKey).toBe(`jane_${planned.id}`);
      expect(release.idempotencyKey!.length).toBeLessThanOrEqual(36);
      expect(release.body).toMatchObject({
        transfer_type: "ach",
        amount: "84.12",
        direction: "INCOMING",
      });
      const vault = await readVault(userId, { client: db });
      const transfer = vault.transfers[`jane_${planned.id}`]!;
      expect(transfer.status).toBe("QUEUED");
      const move = await row(planned.id);
      expect(move.externalRef).toBe(refOf("xfer", transfer.id));
      expect(move.cancelUntil!.getTime()).toBeGreaterThan(afterHold.getTime());
      await nowhereBut(userId, [transfer.id]);
    });

    it("withdraws to the test bank the same way", async () => {
      const userId = await sample();
      await opened(userId);
      const planned = await plan(userId, FUNDING, { kind: "withdraw", amountCents: 2500 });
      await yes(userId, planned);
      await executeAction(userId, planned.id, { now: afterHold });
      expect(alpaca.calls[0]!.body).toMatchObject({ amount: "25.00", direction: "OUTGOING" });
    });

    it("a cancel before the release is Jane's alone", async () => {
      const userId = await sample();
      await opened(userId);
      const planned = await plan(userId, FUNDING, { kind: "deposit", amountCents: 1000 });
      await yes(userId, planned);
      await expect(cancelAction(userId, planned.id, { now: T0 })).resolves.toBe(true);
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe("skipped");
      expect(alpaca.calls).toEqual([]);
      expect((await row(planned.id)).status).toBe("cancelled");
    });

    it("after the release asks Alpaca to close it, best effort, and asking twice is safe", async () => {
      const userId = await sample();
      await opened(userId);
      const planned = await plan(userId, FUNDING, { kind: "deposit", amountCents: 1000 });
      await yes(userId, planned);
      await executeAction(userId, planned.id, { now: afterHold });
      const asks = await Promise.all([
        cancelAction(userId, planned.id, { now: afterHold }),
        cancelAction(userId, planned.id, { now: afterHold }),
      ]);
      expect(asks.filter(Boolean)).toEqual([true]);
      expect((await row(planned.id)).status).toBe("cancelled");
      const vault = await readVault(userId, { client: db });
      expect(vault.transfers[`jane_${planned.id}`]?.status).toBe("CANCELED");
      const deletes = alpaca.calls.filter((call) => call.method === "DELETE");
      expect(deletes.length).toBeGreaterThanOrEqual(1);
      expect(deletes.length).toBeLessThanOrEqual(2);
      await expect(cancelAction(userId, planned.id, { now: afterHold })).resolves.toBe(false);
    });

    it("a close Alpaca won't take leaves the move waiting on Alpaca", async () => {
      const userId = await sample();
      await opened(userId);
      const planned = await plan(userId, FUNDING, { kind: "deposit", amountCents: 1000 });
      await yes(userId, planned);
      await executeAction(userId, planned.id, { now: afterHold });
      alpaca.knobs.close = 422;
      await expect(cancelAction(userId, planned.id, { now: afterHold })).resolves.toBe(false);
      expect((await row(planned.id)).status).toBe("partner_pending");
      // The answer it got was read back from the list: still QUEUED, so not closed.
      expect(sent().slice(-2)).toEqual([
        expect.stringMatching(/^DELETE \/v1\/accounts\/.+\/transfers\/.+$/),
        expect.stringMatching(/^GET \/v1\/accounts\/.+\/transfers$/),
      ]);
    });

    it("refuses a move with no approved bank, before any call", async () => {
      const userId = await sample();
      await opened(userId, "QUEUED");
      await expect(
        plan(userId, FUNDING, { kind: "deposit", amountCents: 1000 }),
      ).rejects.toMatchObject({
        reason: "check_failed",
      });
      const nobody = await sample();
      await expect(
        plan(nobody, FUNDING, { kind: "deposit", amountCents: 1000 }),
      ).rejects.toMatchObject({
        reason: "check_failed",
      });
      expect(alpaca.calls).toEqual([]);
    });
  });

  describe("Alpaca's FDIC Bank Sweep", () => {
    it("asks Alpaca nothing before the run, then reads the tiers and enrolls by an explicit tier", async () => {
      const userId = await sample();
      const { account } = await opened(userId);
      // One tier, set here rather than read from the fixture a founder's recording replaces.
      alpaca.knobs.tiers = { apr_tiers: [{ name: "gold", is_default: false }] };
      const planned = await plan(userId, FUNDING, { kind: "enroll_sweep" });
      // Not even the tier list before the yes: it is read when the move runs, inside the grant.
      expect(alpaca.calls).toEqual([]);
      expect(planned.summary).toBe(`${SWEEP_NAME}: the test account`);
      await yes(userId, planned);
      expect(alpaca.calls).toEqual([]);
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe(
        "partner_pending",
      );
      expect(sent()).toEqual(["GET /v1/cash_interest/apr_tiers", `PATCH /v1/accounts/${account}`]);
      expect(alpaca.calls[1]).toMatchObject({
        method: "PATCH",
        path: `/v1/accounts/${account}`,
        body: { cash_interest: { USD: { apr_tier_name: "gold" } } },
      });
      expect((await readVault(userId, { client: db })).sweep).toEqual({
        status: "PENDING_CHANGE",
        key: `jane_${planned.id}`,
      });
      expect((await row(planned.id)).note).toBe("Alpaca's sandbox is enrolling the test account.");
    });

    it("stays simulated with no tier, sends nothing and shows no rate", async () => {
      const userId = await sample();
      await opened(userId);
      alpaca.knobs.tiers = { apr_tiers: [] };
      const planned = await plan(userId, FUNDING, { kind: "enroll_sweep" });
      expect(planned.summary).toBe(`${SWEEP_NAME}: the test account`);
      expect(planned.steps).toEqual([
        { label: "Program", value: SWEEP_NAME },
        { label: "Account", value: "The test account at Alpaca's sandbox" },
      ]);
      expect(alpaca.calls).toEqual([]);
      await yes(userId, planned);
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe(
        "succeeded",
      );
      expect(sent()).toEqual(["GET /v1/cash_interest/apr_tiers"]);
      expect((await row(planned.id)).note).toBe(SIMULATED);
      expect(JSON.stringify([planned.summary, planned.steps])).not.toMatch(/%|APY|APR|rate/i);
    });

    it("leaves several tiers with no single default to the founders, and enrolls nobody twice", async () => {
      const userId = await sample();
      await opened(userId);
      alpaca.knobs.tiers = {
        apr_tiers: [
          { name: "gold", is_default: false },
          { name: "silver", is_default: false },
        ],
      };
      // Which tier is read when it runs: then it fails, with nothing sent but the read.
      const planned = await plan(userId, FUNDING, { kind: "enroll_sweep" });
      await yes(userId, planned);
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe("failed");
      expect(await row(planned.id)).toMatchObject({ status: "failed", reason: "act_failed" });
      expect(sent()).toEqual(["GET /v1/cash_interest/apr_tiers"]);
      await changeVault(userId, (v) => ({ ...v, sweep: { status: "ACTIVE", key: null } }), {
        client: db,
      });
      const calls = alpaca.calls.length;
      await expect(plan(userId, FUNDING, { kind: "enroll_sweep" })).rejects.toMatchObject({
        reason: "check_failed",
      });
      expect(alpaca.calls).toHaveLength(calls);
    });
  });

  describe("buys", () => {
    it("buys by dollar amount with Jane's own client_order_id, pending until the trade stream says", async () => {
      const userId = await sample();
      const { account } = await opened(userId);
      const planned = await plan(userId, ORDERS, { kind: "buy", ticker: "aapl", amountCents: 500 });
      expect(planned.summary).toBe("Buy $5.00 of AAPL in the test account at Alpaca's sandbox");
      await yes(userId, planned);
      expect(alpaca.calls).toEqual([]);
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe(
        "partner_pending",
      );
      expect(alpaca.calls[0]).toMatchObject({
        method: "POST",
        path: `/v1/trading/accounts/${account}/orders`,
        body: {
          symbol: "AAPL",
          notional: "5.00",
          side: "buy",
          type: "market",
          time_in_force: "day",
          client_order_id: `jane_${planned.id}`,
        },
      });
      expect(await row(planned.id)).toMatchObject({ externalRef: `jane_${planned.id}` });
      // Nothing written to the simulated partner's own rows.
      expect(await system().brokerageOrder.count({ where: { userId } })).toBe(0);
      const orderId = [...alpaca.orders.values()][0]!.id;
      await nowhereBut(userId, [orderId]);

      await expect(cancelAction(userId, planned.id, { now: afterHold })).resolves.toBe(true);
      // Read back after Alpaca took the cancel: only canceled is cancelled.
      expect(sent().slice(1)).toEqual([
        `GET /v1/trading/accounts/${account}/orders:by_client_order_id`,
        `DELETE /v1/trading/accounts/${account}/orders/${orderId}`,
        `GET /v1/trading/accounts/${account}/orders:by_client_order_id`,
      ]);
    });
  });

  describe("when Alpaca doesn't answer, or says no", () => {
    // A move ready to run: planned, said yes to, its hold over.
    async function ready(request: ActionDetails, connectorId: string = FUNDING) {
      const userId = await sample();
      const ids = await opened(userId);
      const planned = await plan(userId, connectorId, request);
      await yes(userId, planned);
      return { userId, planned, ...ids };
    }
    const posts = () => alpaca.calls.filter((call) => call.method === "POST");

    it("sends a release Alpaca made but never answered once more, with the same key: one transfer", async () => {
      const { userId, planned } = await ready({ kind: "deposit", amountCents: 1000 });
      alpaca.knobs.dropTransfer = 1;
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe(
        "partner_pending",
      );
      expect(posts().map((call) => call.idempotencyKey)).toEqual([
        `jane_${planned.id}`,
        `jane_${planned.id}`,
      ]);
      expect(alpaca.transfers.size).toBe(1);
      const vault = await readVault(userId, { client: db });
      expect(vault.transfers[`jane_${planned.id}`]?.status).toBe("QUEUED");
    });

    it("fails a release that gets no answer twice, and never tries a third time", async () => {
      const { userId, planned } = await ready({ kind: "deposit", amountCents: 1000 });
      alpaca.knobs.dropTransfer = 2;
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe("failed");
      expect(await row(planned.id)).toMatchObject({ status: "failed", reason: "act_failed" });
      expect(posts()).toHaveLength(2);
    });

    it("fails a release Alpaca answers REJECTED at once, with nothing left waiting on Alpaca", async () => {
      const { userId, planned } = await ready({ kind: "withdraw", amountCents: 1000 });
      alpaca.knobs.transfer = "REJECTED";
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe("failed");
      expect(await row(planned.id)).toMatchObject({ status: "failed", reason: "act_failed" });
      expect(posts()).toHaveLength(1);
    });

    it("never sends a buy twice: one Alpaca made but never answered is found by Jane's id", async () => {
      const { userId, planned, account } = await ready(
        { kind: "buy", ticker: "AAPL", amountCents: 500 },
        ORDERS,
      );
      alpaca.knobs.dropOrder = 1;
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe(
        "partner_pending",
      );
      expect(sent()).toEqual([
        `POST /v1/trading/accounts/${account}/orders`,
        `GET /v1/trading/accounts/${account}/orders:by_client_order_id`,
      ]);
      const move = await row(planned.id);
      expect(move).toMatchObject({ externalRef: `jane_${planned.id}` });
      expect(move.note).not.toBe(NO_ANSWER_NOTE);
    });

    it("keeps a buy with no answer and no order under Jane's id waiting on the trade stream, never sent again", async () => {
      const { userId, planned } = await ready(
        { kind: "buy", ticker: "AAPL", amountCents: 500 },
        ORDERS,
      );
      alpaca.knobs.loseOrder = 1;
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe(
        "partner_pending",
      );
      expect(posts()).toHaveLength(1);
      expect(await row(planned.id)).toMatchObject({
        status: "partner_pending",
        externalRef: `jane_${planned.id}`,
        note: NO_ANSWER_NOTE,
      });
    });

    it("takes a cancel Alpaca hasn't finished for no cancel: the buy waits on Alpaca", async () => {
      const { userId, planned, account } = await ready(
        { kind: "buy", ticker: "AAPL", amountCents: 500 },
        ORDERS,
      );
      await executeAction(userId, planned.id, { now: afterHold });
      alpaca.knobs.cancelTo = "pending_cancel";
      await expect(cancelAction(userId, planned.id, { now: afterHold })).resolves.toBe(false);
      expect((await row(planned.id)).status).toBe("partner_pending");
      expect(sent().slice(1)).toEqual([
        `GET /v1/trading/accounts/${account}/orders:by_client_order_id`,
        expect.stringMatching(/^DELETE \/v1\/trading\/accounts\/.+\/orders\/.+$/),
        `GET /v1/trading/accounts/${account}/orders:by_client_order_id`,
      ]);
    });

    it("takes a buy canceled with part of it filled for no cancel: it waits, and the trade stream's canceled settles it as done", async () => {
      const { userId, planned, account } = await ready(
        { kind: "buy", ticker: "AAPL", amountCents: 500 },
        ORDERS,
      );
      await executeAction(userId, planned.id, { now: afterHold });
      // Alpaca's sandbox filled part of the buy before the cancel took (Orders at Alpaca).
      alpaca.knobs.filledAtCancel = "0.0123";
      await expect(cancelAction(userId, planned.id, { now: afterHold })).resolves.toBe(false);
      expect(await row(planned.id)).toMatchObject({ status: "partner_pending", finishedAt: null });
      expect(sent().slice(1)).toEqual([
        `GET /v1/trading/accounts/${account}/orders:by_client_order_id`,
        expect.stringMatching(/^DELETE \/v1\/trading\/accounts\/.+\/orders\/.+$/),
        `GET /v1/trading/accounts/${account}/orders:by_client_order_id`,
      ]);
      // The trade stream's canceled event with shares filled, as ./events.ts applies it: the move
      // is done, as it could not be once marked cancelled.
      const externalRef = `jane_${planned.id}`;
      const filled = tradeMeaning("canceled", Number("0.0123"))!;
      const event = { eventId: "01JF0000000000000000000302", externalRef, ...filled };
      await expect(
        moveOn(ORDERS, externalRef, () => event, { client: db, now: afterHold, owner: userId }),
      ).resolves.toBe("applied");
      expect(await row(planned.id)).toMatchObject({
        status: "succeeded",
        note: "Alpaca's sandbox filled part of the buy.",
      });
    });

    it("takes a buy Alpaca already reads back canceled for no cancel when shares were filled, or it doesn't say, and asks nothing more", async () => {
      for (const filled of ["2", undefined]) {
        alpaca.calls.length = 0;
        const { userId, planned, account } = await ready(
          { kind: "buy", ticker: "AAPL", amountCents: 500 },
          ORDERS,
        );
        await executeAction(userId, planned.id, { now: afterHold });
        const order = alpaca.orders.get(`jane_${planned.id}`)!;
        order.status = "canceled";
        order.filled_qty = filled;
        await expect(cancelAction(userId, planned.id, { now: afterHold })).resolves.toBe(false);
        expect((await row(planned.id)).status).toBe("partner_pending");
        expect(sent().slice(1)).toEqual([
          `GET /v1/trading/accounts/${account}/orders:by_client_order_id`,
        ]);
      }
    });

    it("holds money the full day, not the ten minutes other moves wait", async () => {
      expect(connectorById(FUNDING)?.movesMoney).toBe(true);
      const { userId, planned } = await ready({ kind: "deposit", amountCents: 1000 });
      const pastShortHold = new Date(T0.getTime() + (CONNECTOR_HOLD_MINUTES.other + 1) * MINUTE);
      await expect(executeAction(userId, planned.id, { now: pastShortHold })).resolves.toBe(
        "skipped",
      );
      expect(alpaca.calls).toEqual([]);
    });

    it("refuses an AI's sweep over its grant's limits before any call to Alpaca", async () => {
      const userId = await sample();
      await opened(userId);
      // Test only: the grant screen's words are Cameron's (step 307).
      const words = {
        version: "test-302",
        text: "TEST ONLY: stand-in for the grant screen's words.",
      };
      const grant = await grantAccess(
        userId,
        {
          grantee: "claude.ai",
          scopes: ["move_own_money"],
          maxMoveCents: null,
          maxDayCents: null,
          maxMovesPerDay: 0,
          expiresAt: new Date(T0.getTime() + 30 * 24 * 60 * MINUTE),
        },
        words,
        { now: T0 },
      );
      await expect(
        planAction(
          userId,
          FUNDING,
          { kind: "enroll_sweep" },
          { idempotencyKey: randomUUID(), now: T0, grant: { id: grant, grantee: "claude.ai" } },
        ),
      ).rejects.toMatchObject({ reason: "over_grant" });
      expect(alpaca.calls).toEqual([]);
    });
  });

  describe("refusals, each before any call to Alpaca", () => {
    it("crypto, a deposit sent as an order, a sell, under $1, over the cap", async () => {
      const userId = await sample();
      await opened(userId);
      // The adapter's check refuses each one, from what was asked alone (crypto first of all).
      const refused: ActionDetails[] = [
        { kind: "buy", ticker: "BTC", amountCents: 500 },
        { kind: "buy", ticker: "eth", amountCents: 50 },
        { kind: "deposit", amountCents: 500 },
        { kind: "buy", side: "deposit", ticker: "AAPL", amountCents: 500 },
        { kind: "sell", ticker: "AAPL", amountCents: 500 },
        { kind: "buy", ticker: "AAPL", amountCents: 99 },
      ];
      for (const request of refused) {
        await expect(plan(userId, ORDERS, request), JSON.stringify(request)).rejects.toMatchObject({
          reason: "check_failed",
        });
      }
      await expect(
        plan(userId, FUNDING, { kind: "deposit", amountCents: CONNECTOR_ACTION_CAP_CENTS + 1 }),
      ).rejects.toMatchObject({ reason: "over_cap" });
      expect(alpaca.calls).toEqual([]);
    });

    it("a missing grant: an adapter, its brokerage or its client called outside the pipeline", async () => {
      const userId = await sample();
      await opened(userId);
      const context = {
        userId,
        actionId: "forged",
        idempotencyKey: "jane_forged",
        now: afterHold,
        today: "2026-12-18",
        aiGrantId: null,
      };
      const funding = connectorById(FUNDING)!;
      const draft = {
        kind: "deposit",
        amountCents: 100,
        summary: "x",
        steps: [],
        details: { kind: "deposit", amountCents: 100 },
      };
      await expect(funding.act!(draft, context)).rejects.toThrow(NoGrant);
      await expect(funding.cancel!("xfer_x", context)).rejects.toThrow(NoGrant);
      // The orders adapter's act needs its own grant: one for the funding adapter won't do.
      const orders = connectorById(ORDERS)!;
      const buy = {
        kind: "buy",
        amountCents: 500,
        summary: "x",
        steps: [],
        details: { kind: "buy", ticker: "AAPL", amountCents: 500 },
      };
      await expect(
        withGrant({ connectorId: FUNDING, actionId: "forged", userId, aiGrantId: null }, () =>
          orders.act!(buy, context),
        ),
      ).rejects.toThrow(NoGrant);
      expect(alpaca.calls).toEqual([]);
    });

    it("a trial person, a real person, and anyone while the core's switch is off", async () => {
      const trial = await trialPerson(db);
      const real = await realPerson(db);
      people.push(trial, real);
      await expect(
        plan(trial, FUNDING, { kind: "deposit", amountCents: 100 }),
      ).rejects.toMatchObject({
        reason: "trial",
      });
      await expect(
        plan(real, FUNDING, { kind: "deposit", amountCents: 100 }),
      ).rejects.toMatchObject({
        reason: "sandbox_for_samples",
      });
      // A grant can't open Alpaca to a trial person either: the lock refuses it.
      const context = {
        userId: trial,
        actionId: "forged",
        idempotencyKey: "jane_forged",
        now: afterHold,
        today: "2026-12-18",
        aiGrantId: null,
      };
      const draft = {
        kind: "enroll_sweep",
        amountCents: 0,
        summary: "x",
        steps: [],
        details: { kind: "enroll_sweep" },
      };
      await expect(
        withGrant(
          { connectorId: FUNDING, actionId: "forged", userId: trial, aiGrantId: null },
          () => connectorById(FUNDING)!.act!(draft, context),
        ),
      ).rejects.toThrow(NoGrant);
      await expect(changeVault(trial, (v) => v, { client: db })).rejects.toThrow();
      const userId = await sample();
      await opened(userId);
      locks.core = undefined;
      for (const id of Object.values(ALPACA_ADAPTERS)) {
        await expect(plan(userId, id, { kind: "deposit", amountCents: 100 })).rejects.toMatchObject(
          {
            reason: "off",
          },
        );
      }
      expect(alpaca.calls).toEqual([]);
    });
  });

  describe("the simulated seams", () => {
    it("are everyone's with the core's switch off, and still with it on: never Alpaca's", async () => {
      const userId = await sample();
      const real = await realPerson(db);
      people.push(real);
      for (const core of [undefined, ON]) {
        locks.core = core;
        expect(brokeragePartner()).toBe(simulatedBrokerage);
        const partner = await moneyPartnerFor(userId, { client: db });
        expect(partner?.name).toBe(STAND_IN_PARTNER);
        expect(await moneyPartnerFor(real, { client: db })).toBeNull();
      }
      locks.core = undefined;
      for (const id of Object.values(ALPACA_ADAPTERS)) {
        const adapter = connectorById(id)!;
        expect(whyUnavailable(adapter, { userId, sampleData: true })).toBe("off");
      }
      expect(alpaca.calls).toEqual([]);
    });
  });
});
