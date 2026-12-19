import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

// Whose an event on Alpaca's streams is, when its account is in no vault (spec step 302): the
// streams carry every account under the founders' keys (firm accounts, the contract run's), so
// such an event holds a read only on the account stream and only while a test account is being
// opened (the run stores the account once Alpaca has answered); otherwise it isn't Jane's, and is
// counted and read past. An order Jane didn't place is passed by before anything is looked up. A
// stand-in database answers here, so whether an account is being opened is the test's to say: in
// the shared test database, another file's run could be opening one at that moment.

vi.mock("@/lib/db", () => ({ db: {} }));

import { ALPACA_ADAPTERS, ALPACA_STREAMS, type AlpacaStream } from "@/config/connectors";
import type { PrismaClient } from "@/generated/prisma/client";
import { TEST_KEYS, endedStream, fakeAlpaca, sse } from "./__fixtures__";
import { readStream } from "./events";

const NOW = new Date("2026-12-18T20:00:00Z");
const MINUTE = 60 * 1000;
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE).toISOString();

let counter = 0;
const ulid = () => `01JF${String((counter += 1)).padStart(22, "0")}`;

type Where = Record<string, unknown>;

// What a read asks of the database, answered from memory: no vault holds any account, and
// `opening` test accounts are being opened.
function database(opening: number) {
  const recorded = new Set<string>();
  const asked = { owners: 0, opening: [] as Where[], saved: [] as { cursor: string | null }[] };
  const client = {
    connectorEventCursor: {
      findUnique: async () => null,
      upsert: async ({ create }: { create: { cursor: string | null } }) => {
        asked.saved.push({ cursor: create.cursor });
        return create;
      },
    },
    connectorWebhookEvent: {
      createMany: async ({ data }: { data: { eventId: string }[] }) => {
        const fresh = data.filter((row) => !recorded.has(row.eventId));
        for (const row of fresh) recorded.add(row.eventId);
        return { count: fresh.length };
      },
      deleteMany: async ({ where }: { where: { eventId?: string } }) => {
        if (where.eventId) recorded.delete(where.eventId);
        return { count: 0 };
      },
    },
    connectorCredential: {
      findUnique: async () => {
        asked.owners += 1;
        return null;
      },
    },
    connectorAction: {
      count: async ({ where }: { where: Where }) => {
        asked.opening.push(where);
        return opening;
      },
    },
  };
  return { client: client as unknown as PrismaClient, asked };
}

async function read(stream: AlpacaStream, events: unknown[], opening: number) {
  const { client, asked } = database(opening);
  const alpaca = fakeAlpaca({
    [`GET ${ALPACA_STREAMS[stream].path}`]: () => ({ stream: endedStream(sse(events)) }),
  });
  const summary = await readStream(stream, {
    env: TEST_KEYS,
    send: alpaca.send,
    client,
    now: NOW,
    deadline: new AbortController().signal,
  });
  return { summary, asked };
}

const accountEvent = () => ({
  account_id: randomUUID(),
  at: minutesAgo(1),
  event_ulid: ulid(),
  status_to: "APPROVED",
});
const transferEvent = () => ({
  account_id: randomUUID(),
  at: minutesAgo(1),
  entity_id: randomUUID(),
  entity_type: "Transfer",
  event_id: ulid(),
  status_to: "COMPLETE",
});
const orderEvent = (clientOrderId: string) => ({
  account_id: randomUUID(),
  at: minutesAgo(1),
  event: "fill",
  event_id: ulid(),
  order: { client_order_id: clientOrderId },
});

describe("a young event for an account in no vault", () => {
  it("holds the account stream while a test account is being opened", async () => {
    const { summary, asked } = await read("accounts", [accountEvent()], 1);
    expect(summary).toMatchObject({ events: 1, held: true, applied: 0, notOurs: 0 });
    expect(asked.saved).toEqual([{ cursor: null }]);
    expect(asked.opening).toEqual([
      { connectorId: ALPACA_ADAPTERS.account, kind: "open_account", status: "running" },
    ]);
  });

  it("isn't Jane's on the account stream when none is being opened: counted, and read past", async () => {
    const events = [accountEvent(), accountEvent()];
    const { summary, asked } = await read("accounts", events, 0);
    expect(summary).toMatchObject({ events: 2, notOurs: 2, held: false, passedOver: 0 });
    expect(asked.saved).toEqual([{ cursor: events[1]!.event_ulid }]);
  });

  it("is never Jane's on the funding stream, opening or not: a test account is stored before any transfer", async () => {
    const events = [transferEvent(), transferEvent()];
    const { summary, asked } = await read("funding", events, 1);
    expect(summary).toMatchObject({ events: 2, notOurs: 2, held: false });
    expect(asked.saved).toEqual([{ cursor: events[1]!.event_id }]);
    expect(asked.opening).toEqual([]);
  });

  it("is never Jane's on the trade stream; an order Jane didn't place is passed by before any look-up", async () => {
    const contract = await read("trades", [orderEvent("contract_1")], 1);
    expect(contract.summary).toMatchObject({ events: 1, notOurs: 1, held: false });
    expect(contract.asked).toMatchObject({ owners: 0, opening: [] });
    const janes = await read("trades", [orderEvent("jane_move1")], 1);
    expect(janes.summary).toMatchObject({ events: 1, notOurs: 1, held: false });
    expect(janes.asked).toMatchObject({ owners: 1, opening: [] });
  });
});
