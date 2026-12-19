import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Alpaca's sandbox behind Jane's brokerage interface, called as a partner is (spec step 302, item
// 3), against a real, migrated Postgres and a stand-in for Alpaca: crypto refused before anything
// else, a deposit or a sell refused as no order, a grant for someone else's move refused, each
// before any call; and a buy Alpaca takes comes back pending under Jane's own id.

vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});

import { ALPACA_ADAPTERS } from "@/config/connectors";
import { NoCryptoOrders, type OrderRequest } from "@/lib/brokerage/partner";
import { db } from "@/lib/db";
import { removePeople, samplePerson } from "../__fixtures__/people";
import { NoGrant, withGrant } from "../gate";
import { TEST_KEYS, answer, fakeAlpaca, withIds } from "./__fixtures__";
import { alpacaSandbox } from "./api";
import { NotAnOrder, alpacaSandboxBrokerage } from "./brokerage";
import { changeVault } from "./vault";

const url = process.env.TEST_DATABASE_URL;
const KEY = Buffer.alloc(32, 5).toString("base64");
const ORDERS = ALPACA_ADAPTERS.orders;
const NOW = new Date("2026-12-18T15:00:00.000Z");

const order = (fields: Partial<OrderRequest> = {}): OrderRequest => ({
  accountId: "jane-account",
  ticker: "AAPL",
  securityName: "Apple",
  side: "buy",
  amountCents: 500,
  ...fields,
});

describe.runIf(url)("Alpaca's sandbox brokerage", () => {
  const people: string[] = [];
  let alpaca: ReturnType<typeof fakeAlpaca>;
  // What Alpaca says of each order it takes.
  const answers = { status: "accepted" };

  async function withAccount() {
    const userId = await samplePerson(db);
    people.push(userId);
    const account = randomUUID();
    await changeVault(
      userId,
      (v) => ({ ...v, account: { id: account, number: null, status: "ACTIVE" } }),
      { client: db },
    );
    return { userId, account };
  }
  const brokerage = () =>
    alpacaSandboxBrokerage({
      alpaca: alpacaSandbox(ORDERS, { env: TEST_KEYS, send: alpaca.send }),
      client: db,
    });
  const batch = (orders: OrderRequest[]) => ({ batchId: "batch-1", reason: "test", orders });
  // Inside the orders adapter's grant, as the pipeline opens it, for whoever's move it names.
  const place = (userId: string, orders: OrderRequest[], grantFor = userId, actionId = "move-1") =>
    withGrant({ connectorId: ORDERS, actionId, userId: grantFor, aiGrantId: null }, () =>
      brokerage().placeOrders(userId, batch(orders), { client: db, now: NOW }),
    );

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", KEY));
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", KEY);
    answers.status = "accepted";
    alpaca = fakeAlpaca({
      "POST /v1/trading/accounts/:id/orders": (call) => ({
        json: withIds(answer("order-accepted"), {
          id: randomUUID(),
          client_order_id: (call.body as { client_order_id: string }).client_order_id,
          status: answers.status,
        }),
      }),
    });
  });

  it("refuses crypto first, whatever else is wrong with the batch, before any call", async () => {
    const { userId } = await withAccount();
    // A deposit in the batch and a grant for someone else: crypto is refused before either.
    await expect(
      place(userId, [order({ ticker: "BTC" }), order({ side: "deposit" })], "someone-else"),
    ).rejects.toThrow(NoCryptoOrders);
    expect(alpaca.calls).toEqual([]);
  });

  it("refuses a deposit or a sell sent as an order, before any call", async () => {
    const { userId } = await withAccount();
    for (const side of ["deposit", "sell"] as const) {
      await expect(place(userId, [order(), order({ ticker: "CASH", side })]), side).rejects.toThrow(
        NotAnOrder,
      );
    }
    expect(alpaca.calls).toEqual([]);
  });

  it("refuses a grant for someone else's move, or no grant, before any call", async () => {
    const { userId } = await withAccount();
    const other = await withAccount();
    await expect(place(userId, [order()], other.userId)).rejects.toThrow(NoGrant);
    await expect(
      brokerage().placeOrders(userId, batch([order()]), { client: db, now: NOW }),
    ).rejects.toThrow(NoGrant);
    expect(alpaca.calls).toEqual([]);
  });

  it("buys by dollar amount under Jane's own id, pending until the trade stream says", async () => {
    const { userId, account } = await withAccount();
    const [one] = await place(userId, [order()], userId, "move-7");
    expect(one).toEqual({
      ...order(),
      orderId: "jane_move-7",
      status: "pending",
      quantity: 0,
      priceCents: 0,
      confirmation: null,
      filledAt: null,
    });
    expect(alpaca.calls).toHaveLength(1);
    expect(alpaca.calls[0]).toMatchObject({
      method: "POST",
      path: `/v1/trading/accounts/${account}/orders`,
      body: {
        symbol: "AAPL",
        notional: "5.00",
        side: "buy",
        type: "market",
        time_in_force: "day",
        client_order_id: "jane_move-7",
      },
    });
    // Two in one move: each its own id under the move's.
    const two = await place(userId, [order(), order({ ticker: "MSFT" })], userId, "move-8");
    expect(two.map((c) => [c.orderId, c.status])).toEqual([
      ["jane_move-8_0", "pending"],
      ["jane_move-8_1", "pending"],
    ]);
  });

  it("says rejected when Alpaca rejects the order", async () => {
    const { userId } = await withAccount();
    answers.status = "rejected";
    const [one] = await place(userId, [order()]);
    expect(one!.status).toBe("rejected");
  });
});
