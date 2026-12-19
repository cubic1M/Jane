import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Reading Alpaca's event streams against a real, migrated Postgres (spec step 302): each stream
// from the cursor in its own row, each event applied once (connector_webhook_events) to the
// person's vault and, through the pipeline's applyPartnerEvent, to their move; an event about
// something Jane hasn't stored yet tried again on the next read, and one that isn't Jane's read
// past; never another person's move moved; the read's own deadline and its cap on events closing
// a stream that never ends. Then what /admin/connectors shows of the rail. A stand-in for
// Alpaca's sandbox sends each stream's events and ends, so nothing here waits on a clock.

vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});
const locks = vi.hoisted(() => ({
  core: undefined as unknown,
  events: undefined as number | undefined,
}));
vi.mock("@/config/real-money", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/real-money")>()),
  get PERMISSION_CORE() {
    return locks.core;
  },
}));
// ALPACA_READ_EVENTS as it is, but in the one test of the cap, which makes it small.
vi.mock("@/config/connectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/connectors")>();
  return {
    ...actual,
    get ALPACA_READ_EVENTS() {
      return locks.events ?? actual.ALPACA_READ_EVENTS;
    },
  };
});

import {
  ALPACA,
  ALPACA_ADAPTERS,
  ALPACA_HOLD_MINUTES,
  ALPACA_STREAMS,
  CONNECTOR_STUCK_MINUTES,
  type AlpacaStream,
} from "@/config/connectors";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { systemDb } from "@/lib/system-db";
import { removePeople, samplePerson, trialPerson } from "../__fixtures__/people";
import { refOf } from "../sandbox/shared";
import { connectorStatus } from "../status";
import {
  TEST_KEYS,
  endedStream,
  eventsOf,
  fakeAlpaca,
  openStream,
  sse,
  withIds,
} from "./__fixtures__";
import { EventsUnread, cursorKey, readAlpacaEvents, readStream, rewound } from "./events";
import { alpacaRailStatus } from "./rail-status";
import { changeVault, readVault, sweepRef } from "./vault";

const url = process.env.TEST_DATABASE_URL;
const ON = { production: false, local: true };
const MINUTE = 60 * 1000;
const NOW = new Date();
const WHY = "Test: reads and writes what Alpaca's events change";
const system = () => systemDb(WHY, db);
const { account: ACCOUNT, funding: FUNDING, orders: ORDERS } = ALPACA_ADAPTERS;
const STREAMS = Object.keys(ALPACA_STREAMS) as AlpacaStream[];
const KEYS = STREAMS.map(cursorKey);

// Event ids as Alpaca's are: ULIDs, here made from a counter so each test's are its own.
let counter = 0;
const ulid = () => `01JF${String((counter += 1)).padStart(22, "0")}`;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE).toISOString();

// Alpaca's three streams as the stand-in plays them: each read sends the next text queued for that
// stream, then ends.
function standIn() {
  const queue: Record<AlpacaStream, string[]> = { accounts: [], funding: [], trades: [] };
  const fake = fakeAlpaca({
    "GET /v1/events/accounts/status": () => ({ stream: endedStream(queue.accounts.shift() ?? "") }),
    "GET /v2/events/funding/status": () => ({ stream: endedStream(queue.funding.shift() ?? "") }),
    "GET /v2/events/trades": () => ({ stream: endedStream(queue.trades.shift() ?? "") }),
  });
  return { ...fake, queue };
}

describe.runIf(url)("Alpaca's event streams", () => {
  const people: string[] = [];
  let alpaca: ReturnType<typeof standIn>;
  const read = (stream: AlpacaStream, deadline?: AbortSignal, now = NOW) =>
    readStream(stream, { env: TEST_KEYS, send: alpaca.send, client: db, now, deadline });
  const cursor = (stream: AlpacaStream) =>
    system().connectorEventCursor.findUnique({ where: { stream: cursorKey(stream) } });
  const statusOf = async (id: string) =>
    (await system().connectorAction.findUniqueOrThrow({ where: { id } })).status;

  // A sample person whose vault holds a test account, its bank and the transfers given.
  async function person(transfers: Record<string, string> = {}) {
    const userId = await samplePerson(db);
    people.push(userId);
    const ids = { account: randomUUID(), bank: randomUUID() };
    await changeVault(
      userId,
      (v) => ({
        ...v,
        account: { id: ids.account, number: "935142145", status: "APPROVED" },
        bank: { id: ids.bank, status: "APPROVED" },
        transfers: Object.fromEntries(
          Object.entries(transfers).map(([key, id]) => [
            key,
            { id, status: "QUEUED", at: ago(60) },
          ]),
        ),
      }),
      { client: db },
    );
    return { userId, ...ids };
  }
  // A move as the pipeline leaves it once the partner has it.
  const move = (
    userId: string,
    connectorId: string,
    kind: string,
    externalRef: string,
    {
      status = "partner_pending",
      amountCents = 1000,
      runAt = new Date(NOW.getTime() - 2 * MINUTE),
    } = {},
  ) =>
    system().connectorAction.create({
      data: {
        userId,
        connectorId,
        kind,
        status,
        amountCents,
        summary: "A test move",
        steps: [],
        details: { kind },
        fingerprint: "test",
        idempotencyKey: randomUUID(),
        expiresAt: new Date(NOW.getTime() + 60 * MINUTE),
        externalRef,
        runAt,
      },
    });
  // A transfer's event on the funding stream.
  const transferEvent = (accountId: string, transferId: string, statusTo: string, at = ago(1)) => ({
    account_id: accountId,
    at,
    entity_id: transferId,
    entity_type: "Transfer",
    event_id: ulid(),
    status_to: statusTo,
  });

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 5).toString("base64")));
  afterAll(async () => {
    await system().connectorEventCursor.deleteMany({ where: { stream: { in: KEYS } } });
    await system().connectorWebhookEvent.deleteMany({ where: { connectorId: ACCOUNT } });
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(async () => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    vi.stubEnv("CONNECTORS_KILLED", "");
    vi.stubEnv("OPS_SWITCHES", "");
    locks.core = ON;
    alpaca = standIn();
    await system().connectorEventCursor.deleteMany({ where: { stream: { in: KEYS } } });
    await system().connectorWebhookEvent.deleteMany({ where: { connectorId: ACCOUNT } });
  });
  afterEach(() => {
    locks.core = undefined;
    locks.events = undefined;
  });

  describe("transfers", () => {
    it("COMPLETE settles; a RETURNED after it reverses; each read from the stream's own cursor", async () => {
      const transfer = randomUUID();
      const { userId, account } = await person({ jane_move1: transfer });
      const deposit = await move(userId, FUNDING, "deposit", refOf("xfer", transfer));
      const complete = transferEvent(account, transfer, "COMPLETE");
      alpaca.queue.funding.push(sse([complete]));
      await expect(read("funding")).resolves.toMatchObject({ events: 1, applied: 1, failed: null });
      expect(await statusOf(deposit.id)).toBe("succeeded");
      expect((await readVault(userId, { client: db })).transfers.jane_move1?.status).toBe(
        "COMPLETE",
      );
      expect(await cursor("funding")).toMatchObject({
        cursor: complete.event_id,
        eventAt: new Date(complete.at),
        readAt: NOW,
      });
      // The first read starts some days back, by date; the next a few minutes before the stored
      // event id, as Alpaca advises, and the repeat it reads again changes nothing.
      const first = new Date(NOW.getTime() - 7 * 24 * 60 * MINUTE).toISOString().slice(0, 10);
      expect(alpaca.calls[0]!.query.toString()).toBe(`since=${first}`);

      const returned = transferEvent(account, transfer, "RETURNED");
      alpaca.queue.funding.push(sse([complete, returned]));
      await expect(read("funding")).resolves.toMatchObject({ events: 2, applied: 1, repeats: 1 });
      expect(alpaca.calls[1]!.query.toString()).toBe(`since_id=${rewound(complete.event_id)}`);
      const row = await system().connectorAction.findUniqueOrThrow({ where: { id: deposit.id } });
      expect(row).toMatchObject({
        status: "reversed",
        note: "The sandbox transfer came back after it went through.",
      });
      expect((await cursor("funding"))?.cursor).toBe(returned.event_id);
      const seen = await system().connectorWebhookEvent.findMany({
        where: {
          connectorId: ACCOUNT,
          eventId: { in: [`funding:${complete.event_id}`, `funding:${returned.event_id}`] },
        },
      });
      expect(seen).toHaveLength(2);
    });

    it("REJECTED fails one waiting, and so does a RETURNED before COMPLETE; no journals", async () => {
      const [a, b] = [randomUUID(), randomUUID()];
      const { userId, account } = await person({ jane_a: a, jane_b: b });
      const rejected = await move(userId, FUNDING, "deposit", refOf("xfer", a));
      const returned = await move(userId, FUNDING, "withdraw", refOf("xfer", b));
      alpaca.queue.funding.push(
        sse([transferEvent(account, a, "REJECTED"), transferEvent(account, b, "RETURNED")]),
      );
      await expect(read("funding")).resolves.toMatchObject({ applied: 2 });
      for (const id of [rejected.id, returned.id]) {
        expect(await system().connectorAction.findUniqueOrThrow({ where: { id } })).toMatchObject({
          status: "failed",
          reason: "partner_failed",
        });
      }
      expect(alpaca.calls.map((call) => call.path)).toEqual(["/v2/events/funding/status"]);
    });

    it("keeps the cursor before a transfer Jane hasn't stored yet, and applies it on the next read", async () => {
      const transfer = randomUUID();
      const { userId, account } = await person();
      const before = transferEvent(account, randomUUID(), "QUEUED", ago(ALPACA_HOLD_MINUTES + 10));
      const early = transferEvent(account, transfer, "COMPLETE", ago(5));
      alpaca.queue.funding.push(sse([before, early]));
      await expect(read("funding")).resolves.toMatchObject({ held: true, passedOver: 1 });
      // The unknown one older than the hold was passed over; the young one keeps the cursor.
      expect((await cursor("funding"))?.cursor).toBe(before.event_id);
      // The run saves Alpaca's answer, and the next read applies the event.
      await changeVault(
        userId,
        (v) => ({ ...v, transfers: { jane_late: { id: transfer, status: "QUEUED", at: ago(5) } } }),
        { client: db },
      );
      const deposit = await move(userId, FUNDING, "deposit", refOf("xfer", transfer));
      alpaca.queue.funding.push(sse([early]));
      await expect(read("funding")).resolves.toMatchObject({ applied: 1, held: false });
      expect(await statusOf(deposit.id)).toBe("succeeded");
      expect(alpaca.calls[1]!.query.toString()).toBe(`since_id=${rewound(before.event_id)}`);
    });

    it("holds an event while its move is still running, and passes over one too old to wait for", async () => {
      const transfer = randomUUID();
      const { userId, account } = await person({ jane_run: transfer });
      const running = await move(userId, FUNDING, "deposit", refOf("xfer", transfer), {
        status: "running",
      });
      alpaca.queue.funding.push(sse([transferEvent(account, transfer, "COMPLETE", ago(2))]));
      await expect(read("funding")).resolves.toMatchObject({ held: true, applied: 0 });
      expect(await statusOf(running.id)).toBe("running");
      const old = transferEvent(account, transfer, "COMPLETE", ago(ALPACA_HOLD_MINUTES + 5));
      alpaca.queue.funding.push(sse([old]));
      await expect(read("funding")).resolves.toMatchObject({ passedOver: 1, held: false });
      expect((await cursor("funding"))?.cursor).toBe(old.event_id);
    });

    it("reads on past a young event for an account in no vault: not Jane's, counted, never held", async () => {
      const transfer = randomUUID();
      const { userId, account } = await person({ jane_f1: transfer });
      const deposit = await move(userId, FUNDING, "deposit", refOf("xfer", transfer));
      // A firm account's transfer, or another account's under the same keys: the funding stream
      // carries them all.
      const firm = transferEvent(randomUUID(), randomUUID(), "COMPLETE", ago(1));
      const ours = transferEvent(account, transfer, "COMPLETE", ago(1));
      alpaca.queue.funding.push(sse([firm, ours]));
      await expect(read("funding")).resolves.toMatchObject({
        events: 2,
        applied: 1,
        notOurs: 1,
        held: false,
      });
      expect(await statusOf(deposit.id)).toBe("succeeded");
      expect((await cursor("funding"))?.cursor).toBe(ours.event_id);
    });

    it("never moves the cursor back: an event that sorts below it is applied, and the cursor stays", async () => {
      const [early, late] = [randomUUID(), randomUUID()];
      const { userId, account } = await person({ jane_e1: early, jane_e2: late });
      const first = await move(userId, FUNDING, "deposit", refOf("xfer", early));
      const second = await move(userId, FUNDING, "deposit", refOf("xfer", late));
      // Made in this order, so `below` sorts below `last`: Alpaca sends `last` first, and `below`
      // on the next read, which starts a few minutes back.
      const below = transferEvent(account, early, "COMPLETE");
      const last = transferEvent(account, late, "COMPLETE");
      alpaca.queue.funding.push(sse([last]));
      await expect(read("funding")).resolves.toMatchObject({ applied: 1 });
      expect((await cursor("funding"))?.cursor).toBe(last.event_id);
      alpaca.queue.funding.push(sse([last, below]));
      await expect(read("funding")).resolves.toMatchObject({ repeats: 1, applied: 1 });
      expect(await statusOf(first.id)).toBe("succeeded");
      expect(await statusOf(second.id)).toBe("succeeded");
      expect(await cursor("funding")).toMatchObject({
        cursor: last.event_id,
        eventAt: new Date(last.at),
      });
    });

    it("stops where Alpaca dropped events, so the next read starts before them", async () => {
      const transfer = randomUUID();
      const { userId, account } = await person({ jane_d: transfer });
      await move(userId, FUNDING, "deposit", refOf("xfer", transfer));
      const one = transferEvent(account, transfer, "QUEUED");
      const two = transferEvent(account, transfer, "COMPLETE");
      alpaca.queue.funding.push(
        sse([one], { after: ": you are reading too slowly, dropped 10000 messages\n\n" }) +
          sse([two]),
      );
      await expect(read("funding")).resolves.toMatchObject({ cut: true, events: 1, applied: 1 });
      expect((await cursor("funding"))?.cursor).toBe(one.event_id);
    });
  });

  describe("the bank link, the account and the sweep", () => {
    it("applies the funding stream's documented pair once when they share an id, and each once with their own", async () => {
      const { userId, account, bank } = await person();
      await changeVault(userId, (v) => ({ ...v, bank: { id: bank, status: "QUEUED" } }), {
        client: db,
      });
      const link = await move(userId, ACCOUNT, "link_bank", refOf("bank", bank));
      // The pair as the docs' StatusFundingEvent examples show it, a link queued and then rejected
      // under one event id, made here so a founder's recording of the stream can't change it.
      const shared = ulid();
      const linkEvent = { account_id: account, at: ago(1), entity_id: bank };
      const queued = { ...linkEvent, entity_type: "BankRelationship", event_id: shared };
      const rejected = { ...queued, status_from: "QUEUED", status_to: "REJECTED" };
      // One event id for both, so the second is taken for a repeat.
      alpaca.queue.funding.push(sse([{ ...queued, status_to: "QUEUED" }, rejected]));
      await expect(read("funding")).resolves.toMatchObject({ applied: 1, repeats: 1 });
      expect(await statusOf(link.id)).toBe("partner_pending");
      // Each with its own id: the rejection fails the link.
      alpaca.queue.funding.push(sse([{ ...rejected, event_id: ulid() }]));
      await expect(read("funding")).resolves.toMatchObject({ applied: 1 });
      expect(await statusOf(link.id)).toBe("failed");
      expect((await readVault(userId, { client: db })).bank?.status).toBe("REJECTED");
    });

    it("approves the opening, and keeps an enrollment Alpaca made at opening", async () => {
      const { userId, account } = await person();
      await changeVault(
        userId,
        (v) => ({ ...v, account: { ...v.account!, status: "SUBMITTED" } }),
        { client: db },
      );
      const opening = await move(userId, ACCOUNT, "open_account", refOf("acct", account), {
        amountCents: 0,
      });
      // The docs' example, with the status set here so a founder's recording can't change it.
      const [documented] = eventsOf("events-accounts");
      const approved = withIds(documented!, {
        account_id: account,
        at: ago(1),
        event_ulid: ulid(),
        status_to: "APPROVED",
        cash_interest: { status_from: "", status_to: "ACTIVE" },
      });
      alpaca.queue.accounts.push(sse([approved]));
      await expect(read("accounts")).resolves.toMatchObject({ applied: 1 });
      expect(await statusOf(opening.id)).toBe("succeeded");
      const vault = await readVault(userId, { client: db });
      expect(vault.account?.status).toBe("APPROVED");
      expect(vault.sweep).toEqual({ status: "ACTIVE", key: null });
      expect(alpaca.calls[0]!.path).toBe("/v1/events/accounts/status");
    });

    it("moves the sweep's own move on when Alpaca enrolls the account", async () => {
      const { userId, account } = await person();
      const key = "jane_sweep1";
      await changeVault(userId, (v) => ({ ...v, sweep: { status: "PENDING_CHANGE", key } }), {
        client: db,
      });
      const sweep = await move(userId, FUNDING, "enroll_sweep", sweepRef(account, key), {
        amountCents: 0,
      });
      alpaca.queue.accounts.push(
        sse([
          {
            account_id: account,
            at: ago(1),
            event_ulid: ulid(),
            cash_interest: { status_to: "ACTIVE" },
          },
        ]),
      );
      await expect(read("accounts")).resolves.toMatchObject({ applied: 1 });
      expect(await statusOf(sweep.id)).toBe("succeeded");
      expect((await readVault(userId, { client: db })).sweep).toEqual({ status: "ACTIVE", key });
    });

    it("holds an event for an account in no vault while a test account is being opened, and passes it over once too old", async () => {
      const { userId, account } = await person();
      // A run that hasn't stored Alpaca's answer yet: its account is in no vault. (Whether an event
      // for an account in no vault is read past when nothing is being opened is in
      // not-ours.test.ts: every file's moves are in this database, so it can't be said here.)
      const opening = await move(userId, ACCOUNT, "open_account", refOf("acct", randomUUID()), {
        status: "running",
        amountCents: 0,
      });
      const opened = await move(userId, ACCOUNT, "open_account", refOf("acct", account), {
        amountCents: 0,
      });
      const young = {
        account_id: randomUUID(),
        at: ago(1),
        event_ulid: ulid(),
        status_to: "APPROVED",
      };
      alpaca.queue.accounts.push(sse([young]));
      await expect(read("accounts")).resolves.toMatchObject({ events: 1, applied: 0, held: true });
      expect((await cursor("accounts"))?.cursor).toBeNull();
      const old = { ...young, at: ago(ALPACA_HOLD_MINUTES + 5), event_ulid: ulid() };
      const ours = { account_id: account, at: ago(1), event_ulid: ulid(), status_to: "APPROVED" };
      alpaca.queue.accounts.push(sse([old, ours]));
      await expect(read("accounts")).resolves.toMatchObject({
        passedOver: 1,
        applied: 1,
        held: false,
      });
      expect(await statusOf(opened.id)).toBe("succeeded");
      expect((await cursor("accounts"))?.cursor).toBe(ours.event_ulid);
      // Nothing left running for the other files sharing this database.
      await system().connectorAction.delete({ where: { id: opening.id } });
    });
  });

  describe("orders", () => {
    it("a fill moves Jane's buy on; an order Jane didn't place changes nothing", async () => {
      const { userId, account } = await person();
      const buy = await move(userId, ORDERS, "buy", "jane_buy1");
      const theirs = eventsOf("events-trades").map((e) =>
        withIds(e, { account_id: account, event_id: ulid() }),
      );
      const fill = {
        account_id: account,
        at: ago(1),
        event: "fill",
        event_id: ulid(),
        order: { client_order_id: "jane_buy1", status: "filled" },
      };
      alpaca.queue.trades.push(sse([...theirs, fill]));
      // However many the fixture holds (a founder's recording may hold more, or none): only the
      // fill of Jane's own buy is applied.
      await expect(read("trades")).resolves.toMatchObject({
        events: theirs.length + 1,
        applied: 1,
        notOurs: theirs.length,
      });
      expect(await statusOf(buy.id)).toBe("succeeded");
    });

    it("reads on past young orders that aren't Jane's: on an account in no vault, or not placed by Jane", async () => {
      const { userId, account } = await person();
      const buy = await move(userId, ORDERS, "buy", "jane_buy2");
      const order = (accountId: string, clientOrderId: string, event = "new") => ({
        account_id: accountId,
        at: ago(1),
        event,
        event_id: ulid(),
        order: { client_order_id: clientOrderId },
      });
      alpaca.queue.trades.push(
        sse([
          // The founders' contract run, under the same keys, on an account in no vault.
          order(randomUUID(), "contract_1"),
          // One of Jane's order ids on an account in no vault: still not Jane's.
          order(randomUUID(), "jane_buy2"),
          // An order on the person's own account that Jane didn't place.
          order(account, "placed_elsewhere_1"),
          order(account, "jane_buy2", "fill"),
        ]),
      );
      await expect(read("trades")).resolves.toMatchObject({
        events: 4,
        applied: 1,
        notOurs: 3,
        held: false,
      });
      expect(await statusOf(buy.id)).toBe("succeeded");
    });

    it("a buy canceled with part of it filled is done; a fill taken back leaves it be, and the team is told", async () => {
      const { userId, account } = await person();
      const buy = await move(userId, ORDERS, "buy", "jane_part1");
      const warn = vi.spyOn(log, "warn");
      const trade = (event: string, filledQty: string) => ({
        account_id: account,
        at: ago(1),
        event,
        event_id: ulid(),
        order: { client_order_id: "jane_part1", filled_qty: filledQty },
      });
      const done = { status: "succeeded", note: "Alpaca's sandbox filled part of the buy." };
      alpaca.queue.trades.push(sse([trade("canceled", "3")]));
      await expect(read("trades")).resolves.toMatchObject({ applied: 1 });
      expect(
        await system().connectorAction.findUniqueOrThrow({ where: { id: buy.id } }),
      ).toMatchObject(done);
      expect(warn).not.toHaveBeenCalledWith("alpaca_sandbox_trade_bust", expect.anything());
      alpaca.queue.trades.push(sse([trade("trade_bust", "0")]));
      await expect(read("trades")).resolves.toMatchObject({ applied: 1 });
      expect(
        await system().connectorAction.findUniqueOrThrow({ where: { id: buy.id } }),
      ).toMatchObject(done);
      expect(warn).toHaveBeenCalledWith("alpaca_sandbox_trade_bust", { connector: ORDERS });
      // No id of Alpaca's in what is logged.
      expect(JSON.stringify(warn.mock.calls)).not.toContain(account);
    });
  });

  describe("whose it is", () => {
    it("never moves a trial person's move, and never someone else's", async () => {
      const trial = await trialPerson(db);
      people.push(trial);
      const account = randomUUID();
      // A forged vault row for a trial person (changeVault refuses one): its events change nothing.
      await system().connectorCredential.create({
        data: {
          userId: trial,
          connectorId: ACCOUNT,
          secretEncrypted: "not-a-vault",
          linkRef: refOf("acct", account),
        },
      });
      const forged = await move(trial, ACCOUNT, "open_account", refOf("acct", account), {
        amountCents: 0,
      });
      const other = await person();
      const theirs = await move(other.userId, ORDERS, "buy", "jane_other1");
      alpaca.queue.accounts.push(
        sse([{ account_id: account, at: ago(1), event_ulid: ulid(), status_to: "APPROVED" }]),
      );
      alpaca.queue.trades.push(
        sse([
          {
            account_id: account,
            at: ago(1),
            event: "fill",
            event_id: ulid(),
            order: { client_order_id: "jane_other1", status: "filled" },
          },
        ]),
      );
      await expect(read("accounts")).resolves.toMatchObject({ applied: 0, notOurs: 1 });
      await expect(read("trades")).resolves.toMatchObject({ applied: 0, notOurs: 1 });
      expect(await statusOf(forged.id)).toBe("partner_pending");
      expect(await statusOf(theirs.id)).toBe("partner_pending");
    });

    it("never moves another person's move from a person's own account: held, then passed over", async () => {
      const a = await person();
      const b = await person();
      const theirs = await move(b.userId, ORDERS, "buy", "jane_b1");
      const errors = vi.spyOn(log, "error");
      // From A's own account, naming B's buy.
      const fill = (at: string) => ({
        account_id: a.account,
        at,
        event: "fill",
        event_id: ulid(),
        order: { client_order_id: "jane_b1" },
      });
      alpaca.queue.trades.push(sse([fill(ago(1))]));
      await expect(read("trades")).resolves.toMatchObject({ events: 1, applied: 0, held: true });
      expect(await statusOf(theirs.id)).toBe("partner_pending");
      alpaca.queue.trades.push(sse([fill(ago(ALPACA_HOLD_MINUTES + 5))]));
      await expect(read("trades")).resolves.toMatchObject({
        applied: 0,
        passedOver: 1,
        held: false,
      });
      expect(await statusOf(theirs.id)).toBe("partner_pending");
      expect(errors).toHaveBeenCalledWith(
        "A partner's event named a move that isn't its account's",
        { connectorId: ORDERS },
      );
    });
  });

  describe("reading", () => {
    it("closes a stream that never ends at the read's own deadline, and keeps what it applied", async () => {
      const transfer = randomUUID();
      const { userId, account } = await person({ jane_open: transfer });
      const deposit = await move(userId, FUNDING, "deposit", refOf("xfer", transfer));
      const deadline = new AbortController();
      const event = transferEvent(account, transfer, "COMPLETE");
      const body = openStream(sse([event], { after: ": heartbeat\n\n" }), () => deadline.abort());
      const fake = fakeAlpaca({ "GET /v2/events/funding/status": { stream: body } });
      const summary = await readStream("funding", {
        env: TEST_KEYS,
        send: fake.send,
        client: db,
        now: NOW,
        deadline: deadline.signal,
      });
      expect(summary).toMatchObject({ applied: 1, failed: null });
      expect(body.state.cancelled).toBe(true);
      expect(await statusOf(deposit.id)).toBe("succeeded");
      expect((await cursor("funding"))?.cursor).toBe(event.event_id);
    });

    it("passes over an event whose id isn't a ULID: nothing applied from it, and no cursor kept at it", async () => {
      const transfer = randomUUID();
      const { userId, account } = await person({ jane_badid: transfer });
      const deposit = await move(userId, FUNDING, "deposit", refOf("xfer", transfer));
      const complete = transferEvent(account, transfer, "COMPLETE");
      const { event_id: _id, ...unnamed } = complete;
      alpaca.queue.funding.push(sse([{ ...complete, event_id: "1 OR 1" }, unnamed]));
      await expect(read("funding")).resolves.toMatchObject({
        events: 2,
        applied: 0,
        passedOver: 2,
        held: false,
      });
      expect(await statusOf(deposit.id)).toBe("partner_pending");
      expect((await cursor("funding"))?.cursor).toBeNull();
      alpaca.queue.funding.push(sse([complete]));
      await expect(read("funding")).resolves.toMatchObject({ applied: 1 });
      expect(await statusOf(deposit.id)).toBe("succeeded");
      expect((await cursor("funding"))?.cursor).toBe(complete.event_id);
    });

    it("stops after ALPACA_READ_EVENTS new events with the cursor at the last one read; repeats don't count", async () => {
      locks.events = 2;
      const transfers = [randomUUID(), randomUUID(), randomUUID()];
      const { userId, account } = await person({
        jane_c1: transfers[0]!,
        jane_c2: transfers[1]!,
        jane_c3: transfers[2]!,
      });
      const deposits = [];
      for (const t of transfers)
        deposits.push(await move(userId, FUNDING, "deposit", refOf("xfer", t)));
      const events = transfers.map((t) => transferEvent(account, t, "COMPLETE"));
      alpaca.queue.funding.push(sse(events));
      await expect(read("funding")).resolves.toMatchObject({ events: 2, applied: 2 });
      expect((await cursor("funding"))?.cursor).toBe(events[1]!.event_id);
      expect(await statusOf(deposits[2]!.id)).toBe("partner_pending");
      // The next read starts a few minutes back and meets the first two again: repeats, so it
      // reads on to the third.
      alpaca.queue.funding.push(sse(events));
      await expect(read("funding")).resolves.toMatchObject({ events: 3, repeats: 2, applied: 1 });
      expect(await statusOf(deposits[2]!.id)).toBe("succeeded");
      expect((await cursor("funding"))?.cursor).toBe(events[2]!.event_id);
    });

    it("reads every stream, and a stream Alpaca won't open fails the run with the others' cursors saved", async () => {
      const fake = fakeAlpaca({
        "GET /v1/events/accounts/status": () => ({ stream: endedStream("") }),
        "GET /v2/events/funding/status": () => ({ stream: endedStream("") }),
        "GET /v2/events/trades": { status: 500, json: { code: 50010000, message: "x" } },
      });
      const error = await readAlpacaEvents({
        env: TEST_KEYS,
        send: fake.send,
        client: db,
        now: NOW,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(EventsUnread);
      expect((error as EventsUnread).streams.map((s) => [s.stream, s.failed])).toEqual([
        ["accounts", null],
        ["funding", null],
        ["trades", "500"],
      ]);
      expect((error as Error).message).not.toMatch(/x"|code/);
      for (const stream of STREAMS) expect((await cursor(stream))?.readAt).toEqual(NOW);
    });

    it("does nothing at all while the core is off, a key is missing or Alpaca is stopped", async () => {
      const run = (env: Record<string, string>) =>
        readAlpacaEvents({ env, send: alpaca.send, client: db, now: NOW });
      locks.core = undefined;
      await expect(run(TEST_KEYS)).resolves.toEqual({ ran: false, why: "off" });
      locks.core = ON;
      await expect(run({ [ALPACA.keyEnv]: "k" })).resolves.toEqual({ ran: false, why: "keys" });
      vi.stubEnv("KILL_CONNECTORS", "1");
      await expect(run(TEST_KEYS)).resolves.toEqual({ ran: false, why: "killed" });
      vi.stubEnv("KILL_CONNECTORS", "");
      await expect(run({ ...TEST_KEYS, CONNECTORS_KILLED: FUNDING })).resolves.toEqual({
        ran: false,
        why: "killed",
      });
      expect(alpaca.calls).toEqual([]);
      expect(await system().connectorEventCursor.count({ where: { stream: { in: KEYS } } })).toBe(
        0,
      );
      await expect(run(TEST_KEYS)).resolves.toMatchObject({ ran: true });
      expect(alpaca.calls.map((call) => call.path)).toEqual(
        STREAMS.map((s) => ALPACA_STREAMS[s].path),
      );
    });
  });

  describe("on /admin/connectors", () => {
    it("shows the keys by name, each stream's last read, moves stuck or waiting, and transfers that failed or came back", async () => {
      const [a, b] = [randomUUID(), randomUUID()];
      const { userId, account } = await person({ jane_r1: a, jane_r2: b });
      const reversed = await move(userId, FUNDING, "deposit", refOf("xfer", a), {
        status: "succeeded",
      });
      const failed = await move(userId, FUNDING, "withdraw", refOf("xfer", b), {
        amountCents: 2500,
      });
      // Refused when released (the act failed): a transfer is listed, a buy isn't.
      const refused = await move(userId, FUNDING, "deposit", refOf("xfer", randomUUID()), {
        status: "failed",
      });
      const buyRefused = await move(userId, ORDERS, "buy", "jane_refused1", { status: "failed" });
      await system().connectorAction.updateMany({
        where: { id: { in: [refused.id, buyRefused.id] } },
        data: { reason: "act_failed" },
      });
      const stuck = await move(userId, ORDERS, "buy", "jane_stuck1", {
        status: "running",
        runAt: new Date(NOW.getTime() - (CONNECTOR_STUCK_MINUTES + 5) * MINUTE),
      });
      await system().connectorAction.update({
        where: { id: stuck.id },
        data: { updatedAt: new Date(NOW.getTime() - (CONNECTOR_STUCK_MINUTES + 5) * MINUTE) },
      });
      const trial = await trialPerson(db);
      people.push(trial);
      const trialMove = await move(trial, FUNDING, "deposit", refOf("xfer", randomUUID()), {
        status: "reversed",
      });
      alpaca.queue.funding.push(
        sse([transferEvent(account, a, "RETURNED"), transferEvent(account, b, "REJECTED")]),
      );
      await read("funding", undefined, new Date(NOW.getTime() - 3 * MINUTE));

      const env = { [ALPACA.keyEnv]: "a-value-never-shown", [ALPACA.secretEnv]: " " };
      const rail = await alpacaRailStatus({ client: db, env, now: NOW });
      expect(rail.keys).toEqual([
        { name: "ALPACA_BROKER_KEY_ID", set: true },
        { name: "ALPACA_BROKER_SECRET_KEY", set: false },
      ]);
      expect(rail.streams.map((s) => [s.stream, s.minutesSinceRead])).toEqual([
        ["accounts", null],
        ["funding", 3],
        ["trades", null],
      ]);
      expect(rail.stuck).toBeGreaterThanOrEqual(1);
      // Stuck only past CONNECTOR_STUCK_MINUTES: seen from before any move was made, none is.
      expect((await alpacaRailStatus({ client: db, env, now: new Date(0) })).stuck).toBe(0);
      expect(rail.waiting).toBeGreaterThanOrEqual(0);
      const mine = (x: { id: string }) =>
        [reversed.id, failed.id, trialMove.id, refused.id, buyRefused.id].includes(x.id);
      const bounced = rail.bounced.filter(mine);
      expect(bounced.map((x) => [x.id, x.status]).sort()).toEqual(
        [
          [reversed.id, "reversed"],
          [failed.id, "failed"],
          [refused.id, "failed"],
        ].sort(),
      );
      // Ids, amounts, times and Jane's own notes: never an id of Alpaca's.
      expect(JSON.stringify(rail)).not.toContain(a);
      expect(JSON.stringify(rail)).not.toContain(account);
      expect(JSON.stringify(rail)).not.toContain("a-value-never-shown");
      // The page shows what connectorStatus carries: this rail, as it is. (Its counts are
      // everyone's in this shared database, so the parts compared are this test's own.)
      const view = await connectorStatus({ client: db, env, now: NOW });
      expect(view.alpaca.keys).toEqual(rail.keys);
      expect(view.alpaca.streams).toEqual(rail.streams);
      expect(view.alpaca.bounced.filter(mine)).toEqual(bounced);
    });
  });
});
