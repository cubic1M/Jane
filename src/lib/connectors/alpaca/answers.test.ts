import { describe, expect, it } from "vitest";
import { ALPACA_ADAPTERS } from "@/config/connectors";
import { withGrant } from "../gate";
import { TEST_KEYS, answer, fakeAlpaca, withIds } from "./__fixtures__";
import {
  AlpacaError,
  accountBody,
  alpacaSandbox,
  orderBody,
  relationshipBody,
  revisionValid,
  unanswered,
  type AgreementSigned,
} from "./api";
import { testIdentity } from "./identity";

// Alpaca's sandbox client (spec step 302), on the answers it can't take at face value: which
// failures may still have been done (Alpaca says a transfer is safely sent again under its key
// "on timeouts, network errors, or 5xx responses", and an order is never sent again), a buy with
// no answer and no order under Jane's id yet, a body left unread, an agreement revision in the
// form Alpaca documents (XX.YYYY.MM), and which adapters' ids its client takes. A stand-in answers
// for the network.

const ACCOUNT = "b9b19618-22dd-4e80-8432-fc9e1ba0b27d";
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const inGrant = <T>(connectorId: string, run: () => Promise<T>) =>
  withGrant({ connectorId, actionId: "move-1", userId: "sample-person", aiGrantId: null }, run);

describe("an answer Jane can't read", () => {
  it("is a timeout, a dropped connection, a 5xx or a body that isn't Alpaca's; a refusal is an answer", () => {
    for (const error of [
      new TypeError("fetch failed"),
      new DOMException("The operation timed out.", "TimeoutError"),
      new DOMException("This operation was aborted", "AbortError"),
      new AlpacaError(500, "REFUSED"),
      new AlpacaError(503, "REFUSED"),
      new AlpacaError(null, "BAD_RESPONSE"),
    ]) {
      expect(unanswered(error), String(error)).toBe(true);
    }
    for (const error of [
      new AlpacaError(400, "REFUSED"),
      new AlpacaError(404, "REFUSED"),
      new AlpacaError(422, "REFUSED"),
      new AlpacaError(409, "ALREADY_LINKED"),
      new AlpacaError(null, "NOT_CONFIGURED"),
      new AlpacaError(null, "BAD_ID"),
      new AlpacaError(null, "NO_ANSWER"),
      new Error("something else"),
      new DOMException("x", "SyntaxError"),
      null,
    ]) {
      expect(unanswered(error), String(error)).toBe(false);
    }
  });

  it("keeps a buy with no answer and no order under Jane's id yet as NO_ANSWER, never sent again", async () => {
    let posts = 0;
    const fake = fakeAlpaca({
      "GET /v1/trading/accounts/:id/orders:by_client_order_id": {
        status: 404,
        json: { code: 40410000, message: "x" },
      },
    });
    const send = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts += 1;
        return json(503, { code: 50310000, message: "x" });
      }
      return fake.send(input, init);
    }) as typeof fetch;
    const alpaca = alpacaSandbox(ALPACA_ADAPTERS.orders, { env: TEST_KEYS, send });
    const order = orderBody({ symbol: "AAPL", amountCents: 100, clientOrderId: "jane_1" });
    await expect(
      inGrant(ALPACA_ADAPTERS.orders, () => alpaca.placeOrder(ACCOUNT, order)),
    ).rejects.toMatchObject({ status: null, code: "NO_ANSWER" });
    expect(posts).toBe(1);
    expect(fake.calls.map((c) => c.query.get("client_order_id"))).toEqual(["jane_1"]);
  });

  it("closes the body of a 409 it doesn't read", async () => {
    const body = { cancelled: false };
    const send = (async () =>
      new Response(
        new ReadableStream({
          cancel() {
            body.cancelled = true;
          },
        }),
        { status: 409 },
      )) as typeof fetch;
    const alpaca = alpacaSandbox(ALPACA_ADAPTERS.account, { env: TEST_KEYS, send });
    const relationship = relationshipBody("A B", { routing: "011000015", account: "123" });
    await expect(
      inGrant(ALPACA_ADAPTERS.account, () => alpaca.linkBank(ACCOUNT, relationship)),
    ).rejects.toMatchObject({ status: 409, code: "ALREADY_LINKED" });
    expect(body.cancelled).toBe(true);
  });
});

describe("what Jane sends and reads", () => {
  it("sends an agreement's revision only in the form Alpaca documents, XX.YYYY.MM", () => {
    for (const good of ["22.2024.08", "01.2026.12", "99.2027.01"]) {
      expect(revisionValid(good), good).toBe(true);
    }
    for (const bad of [
      "",
      "22.2024.8",
      "2.2024.08",
      "22.24.08",
      "22.2024.00",
      "22.2024.13",
      "22-2024-08",
      " 22.2024.08",
      "22.2024.08\n",
    ]) {
      expect(revisionValid(bad), JSON.stringify(bad)).toBe(false);
    }
    const signed: AgreementSigned = {
      agreement: "customer_agreement",
      signedAt: new Date("2026-12-18T10:00:00.000Z"),
      ip: "192.0.2.1",
      revision: "22.2024.8",
    };
    expect(() =>
      accountBody(
        testIdentity(() => 0),
        [signed],
        { trueDisclosure: false },
      ),
    ).toThrow(/BAD_AGREEMENT/);
  });

  it("reads a test account's status (how the contract run waits for ACTIVE), by a UUID only", async () => {
    const fake = fakeAlpaca({
      "GET /v1/accounts/:id": {
        json: withIds(answer("account-created"), { id: ACCOUNT, status: "ACTIVE" }),
      },
    });
    const alpaca = alpacaSandbox(ALPACA_ADAPTERS.account, { env: TEST_KEYS, send: fake.send });
    const run = <T>(f: () => Promise<T>) => inGrant(ALPACA_ADAPTERS.account, f);
    await expect(run(() => alpaca.accountStatus(ACCOUNT))).resolves.toBe("ACTIVE");
    await expect(run(() => alpaca.accountStatus("not-a-uuid"))).rejects.toMatchObject({
      code: "BAD_ID",
    });
    expect(fake.calls.map((c) => `${c.method} ${c.path}`)).toEqual([`GET /v1/accounts/${ACCOUNT}`]);
  });

  it("makes a client under Alpaca's three adapters' ids only", () => {
    for (const id of Object.values(ALPACA_ADAPTERS)) {
      expect(() => alpacaSandbox(id, { env: TEST_KEYS })).not.toThrow();
    }
    for (const id of ["practice_twin", "alpaca", "ALPACA_SANDBOX", "", "alpaca_sandbox "]) {
      expect(() => alpacaSandbox(id, { env: TEST_KEYS }), JSON.stringify(id)).toThrow(
        /Not one of Alpaca's sandbox adapters/,
      );
    }
  });
});
