import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// ACH at Alpaca's sandbox behind the money-movement interface, on the Dwolla twin's pattern (spec
// step 302), and the vault it keeps Alpaca's ids in, against a real, migrated Postgres: scheduling
// sends nothing, a release outside the grant, or in another person's, is refused before anything
// is sent, a release inside it posts once with its queued ref as the Idempotency-Key (once more
// with the same key when Alpaca made it but never answered), an undo before the release is Jane's
// alone, a close is read back before it counts, and COMPLETE alone is what settles it.

vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});

import { ALPACA_ADAPTERS, ALPACA_VAULT_TRANSFERS } from "@/config/connectors";
import { db } from "@/lib/db";
import type { TransferRequest } from "@/lib/money-movement/partner";
import { systemDb } from "@/lib/system-db";
import { removePeople, samplePerson, trialPerson } from "../__fixtures__/people";
import { NoGrant, withGrant } from "../gate";
import { refOf } from "../sandbox/shared";
import { TEST_KEYS, answer, fakeAlpaca, withIds } from "./__fixtures__";
import { alpacaSandbox } from "./api";
import { NotLinked, alpacaSandboxRail, queuedRef, type Side } from "./rail";
import { EMPTY_VAULT, VaultUnreadable, changeVault, readVault, vaultOwner } from "./vault";

const url = process.env.TEST_DATABASE_URL;
const WHY = "Test: reads what Alpaca's sandbox vault keeps";
const system = () => systemDb(WHY, db);
const KEY = Buffer.alloc(32, 5).toString("base64");

const side: Side = (id) => (id === "bank" ? "bank" : id === "alpaca" ? "alpaca" : null);
const request = (fields: Partial<TransferRequest> = {}): TransferRequest => ({
  fromAccountId: "bank",
  toAccountId: "alpaca",
  toName: "The test account",
  amountCents: 4200,
  runOn: "2026-12-18",
  memo: "",
  ...fields,
});

describe.runIf(url)("Alpaca's sandbox rail and vault", () => {
  const people: string[] = [];
  let transfers: Map<string, { id: string; status: string }>;
  let alpaca: ReturnType<typeof fakeAlpaca>;
  // What a close Alpaca took leaves the transfer at, as its list reads back; and how many releases
  // Alpaca makes but never answers.
  const closes = { to: "CANCELED" as string | null };
  const drops = { next: 0 };

  async function linked() {
    const userId = await samplePerson(db);
    people.push(userId);
    const ids = { account: randomUUID(), bank: randomUUID() };
    await changeVault(
      userId,
      (v) => ({
        ...v,
        account: { id: ids.account, number: "935142145", status: "APPROVED" },
        bank: { id: ids.bank, status: "APPROVED" },
      }),
      { client: db },
    );
    return { userId, ...ids };
  }
  const railFor = (userId: string) =>
    alpacaSandboxRail({
      alpaca: alpacaSandbox(ALPACA_ADAPTERS.funding, { env: TEST_KEYS, send: alpaca.send }),
      userId,
      side,
      client: db,
    });
  const inGrant = <T>(userId: string, run: () => Promise<T>) =>
    withGrant(
      { connectorId: ALPACA_ADAPTERS.funding, actionId: "transfer", userId, aiGrantId: null },
      run,
    );

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", KEY));
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", KEY);
    transfers = new Map();
    closes.to = "CANCELED";
    drops.next = 0;
    alpaca = fakeAlpaca({
      "POST /v1/accounts/:id/transfers": (call) => {
        const made = transfers.get(call.idempotencyKey!) ?? { id: randomUUID(), status: "QUEUED" };
        transfers.set(call.idempotencyKey!, made);
        if (drops.next > 0) {
          drops.next -= 1;
          throw new TypeError("fetch failed");
        }
        return { json: withIds(answer("transfer-queued"), made) };
      },
      "DELETE /v1/accounts/:id/transfers/:transfer": (call) => {
        const id = call.path.split("/")[5];
        for (const t of transfers.values()) if (t.id === id && closes.to) t.status = closes.to;
        return { json: {} };
      },
      "GET /v1/accounts/:id/transfers": () => ({ json: [...transfers.values()] }),
    });
  });

  describe("the rail", () => {
    it("schedules without sending anything, and refuses a move it could never release", async () => {
      const { userId } = await linked();
      const rail = railFor(userId);
      expect(rail).toMatchObject({ name: "Alpaca sandbox", simulated: true });
      const { partnerRef } = await rail.schedule(request());
      expect(partnerRef).toMatch(/^jq_[0-9a-f]{32}$/);
      expect(partnerRef.length).toBeLessThanOrEqual(36);
      await expect(rail.schedule(request({ toAccountId: "elsewhere" }))).rejects.toThrow(
        /only moves money/,
      );
      await expect(
        rail.schedule(request({ fromAccountId: "alpaca", toAccountId: "alpaca" })),
      ).rejects.toThrow();
      expect(alpaca.calls).toEqual([]);
    });

    it("an undo before the release is Jane's alone", async () => {
      const { userId } = await linked();
      const rail = railFor(userId);
      const { partnerRef } = await rail.schedule(request());
      await expect(rail.cancel(partnerRef)).resolves.toBe(true);
      expect(alpaca.calls).toEqual([]);
    });

    it("refuses a release outside the grant, before anything is sent", async () => {
      const { userId } = await linked();
      const rail = railFor(userId);
      const { partnerRef } = await rail.schedule(request());
      await expect(rail.release!(partnerRef, request())).rejects.toThrow(NoGrant);
      // Nor in the grant of another adapter.
      await expect(
        withGrant(
          { connectorId: ALPACA_ADAPTERS.orders, actionId: "x", userId, aiGrantId: null },
          () => rail.release!(partnerRef, request()),
        ),
      ).rejects.toThrow(NoGrant);
      expect(alpaca.calls).toEqual([]);
    });

    it("releases once with its queued ref as the key, and a retried release sends nothing more", async () => {
      const { userId, account, bank } = await linked();
      const rail = railFor(userId);
      const { partnerRef } = await rail.schedule(request());
      await expect(inGrant(userId, () => rail.release!(partnerRef, request()))).resolves.toEqual({
        partnerRef,
      });
      await expect(inGrant(userId, () => rail.release!(partnerRef, request()))).resolves.toEqual({
        partnerRef,
      });
      expect(alpaca.calls).toHaveLength(1);
      expect(alpaca.calls[0]).toMatchObject({
        path: `/v1/accounts/${account}/transfers`,
        idempotencyKey: partnerRef,
        body: {
          transfer_type: "ach",
          relationship_id: bank,
          amount: "42.00",
          direction: "INCOMING",
        },
      });
      const withdrawal = await rail.schedule(
        request({ fromAccountId: "alpaca", toAccountId: "bank" }),
      );
      await inGrant(userId, () =>
        rail.release!(
          withdrawal.partnerRef,
          request({ fromAccountId: "alpaca", toAccountId: "bank" }),
        ),
      );
      expect(alpaca.calls[1]!.body).toMatchObject({ direction: "OUTGOING" });
    });

    it("settles only on COMPLETE, and after the release asks Alpaca to close it", async () => {
      const { userId } = await linked();
      const rail = railFor(userId);
      const { partnerRef } = await rail.schedule(request());
      expect(await rail.settled({ runOn: "2026-12-18", partnerRef }, "2026-12-19")).toBe(false);
      await inGrant(userId, () => rail.release!(partnerRef, request()));
      expect(await rail.settled({ runOn: "2026-12-18", partnerRef }, "2026-12-19")).toBe(false);
      await changeVault(
        userId,
        (v) => ({
          ...v,
          transfers: { [partnerRef]: { ...v.transfers[partnerRef]!, status: "COMPLETE" } },
        }),
        { client: db },
      );
      expect(await rail.settled({ runOn: "2026-12-18", partnerRef }, "2026-12-19")).toBe(true);
      expect(await rail.settled({ runOn: "2026-12-18", partnerRef: null }, "2026-12-19")).toBe(
        false,
      );
      // A finished transfer can't be closed, and nothing is asked.
      const calls = alpaca.calls.length;
      await expect(inGrant(userId, () => rail.cancel(partnerRef))).resolves.toBe(false);
      expect(alpaca.calls).toHaveLength(calls);
    });

    it("closes a released transfer once Alpaca reads it back closed, and a second ask is answered from the vault", async () => {
      const { userId } = await linked();
      const rail = railFor(userId);
      const { partnerRef } = await rail.schedule(request());
      await inGrant(userId, () => rail.release!(partnerRef, request()));
      await expect(inGrant(userId, () => rail.cancel(partnerRef))).resolves.toBe(true);
      await expect(inGrant(userId, () => rail.cancel(partnerRef))).resolves.toBe(true);
      expect(alpaca.calls.map((call) => call.method)).toEqual(["POST", "DELETE", "GET"]);
      expect((await readVault(userId, { client: db })).transfers[partnerRef]?.status).toBe(
        "CANCELED",
      );
    });

    it("acts only for the person it was made for: another person's grant releases and closes nothing", async () => {
      const { userId } = await linked();
      const other = await linked();
      const rail = railFor(userId);
      const { partnerRef } = await rail.schedule(request());
      await expect(
        inGrant(other.userId, () => rail.release!(partnerRef, request())),
      ).rejects.toThrow(NoGrant);
      expect(alpaca.calls).toEqual([]);
      await inGrant(userId, () => rail.release!(partnerRef, request()));
      expect(alpaca.calls).toHaveLength(1);
      // Once it is at Alpaca, a close needs this person's grant too: no other's, and not none.
      await expect(inGrant(other.userId, () => rail.cancel(partnerRef))).rejects.toThrow(NoGrant);
      await expect(rail.cancel(partnerRef)).rejects.toThrow(NoGrant);
      expect(alpaca.calls).toHaveLength(1);
      expect((await readVault(userId, { client: db })).transfers[partnerRef]?.status).toBe(
        "QUEUED",
      );
    });

    it("never settles a transfer Alpaca returned, rejected or closed", async () => {
      const { userId } = await linked();
      const rail = railFor(userId);
      const { partnerRef } = await rail.schedule(request());
      await inGrant(userId, () => rail.release!(partnerRef, request()));
      for (const status of ["RETURNED", "REJECTED", "CANCELED"]) {
        await changeVault(
          userId,
          (v) => ({
            ...v,
            transfers: { [partnerRef]: { ...v.transfers[partnerRef]!, status } },
          }),
          { client: db },
        );
        expect(await rail.settled({ runOn: "2026-12-18", partnerRef }, "2026-12-19"), status).toBe(
          false,
        );
      }
    });

    it("sends a release Alpaca made but never answered once more, with the same key: one transfer", async () => {
      const { userId } = await linked();
      const rail = railFor(userId);
      const { partnerRef } = await rail.schedule(request());
      drops.next = 1;
      await expect(inGrant(userId, () => rail.release!(partnerRef, request()))).resolves.toEqual({
        partnerRef,
      });
      expect(alpaca.calls.map((call) => call.idempotencyKey)).toEqual([partnerRef, partnerRef]);
      expect(transfers.size).toBe(1);
      expect((await readVault(userId, { client: db })).transfers[partnerRef]?.status).toBe(
        "QUEUED",
      );
    });

    it("takes a close Alpaca took but still reads back QUEUED for no close", async () => {
      const { userId } = await linked();
      const rail = railFor(userId);
      const { partnerRef } = await rail.schedule(request());
      await inGrant(userId, () => rail.release!(partnerRef, request()));
      closes.to = null;
      await expect(inGrant(userId, () => rail.cancel(partnerRef))).resolves.toBe(false);
      expect(alpaca.calls.map((call) => call.method)).toEqual(["POST", "DELETE", "GET"]);
      expect((await readVault(userId, { client: db })).transfers[partnerRef]?.status).toBe(
        "QUEUED",
      );
    });

    it("says what's missing for a person with no test account or bank", async () => {
      const userId = await samplePerson(db);
      people.push(userId);
      const rail = railFor(userId);
      const { partnerRef } = await rail.schedule(request());
      await expect(inGrant(userId, () => rail.release!(partnerRef, request()))).rejects.toThrow(
        NotLinked,
      );
      expect(alpaca.calls).toEqual([]);
    });
  });

  describe("the vault", () => {
    it("keeps Alpaca's ids encrypted, under a digest of the account id, with an audit row naming no id", async () => {
      const userId = await samplePerson(db);
      people.push(userId);
      const account = randomUUID();
      await changeVault(
        userId,
        (v) => ({ ...v, account: { id: account, number: "935142145", status: "APPROVED" } }),
        { client: db, stored: "account" },
      );
      const row = await system().connectorCredential.findFirstOrThrow({
        where: { userId, connectorId: ALPACA_ADAPTERS.account },
      });
      expect(row.linkRef).toBe(refOf("acct", account));
      expect(row.secretEncrypted).not.toContain(account);
      expect(row.secretEncrypted).not.toContain("935142145");
      expect(await vaultOwner(account, { client: db })).toBe(userId);
      expect(await vaultOwner(randomUUID(), { client: db })).toBeNull();
      const audits = await system().auditLog.findMany({
        where: { targetId: userId, event: "connector_credential_stored" },
      });
      expect(audits.map((a) => a.metadata)).toEqual([
        { connector: ALPACA_ADAPTERS.account, holds: "account" },
      ]);
      expect(JSON.stringify(audits)).not.toContain(account);
    });

    it("can't be read with another key, and says nothing of what's in it", async () => {
      const userId = await samplePerson(db);
      people.push(userId);
      await changeVault(userId, (v) => ({ ...v, bank: { id: randomUUID(), status: "QUEUED" } }), {
        client: db,
      });
      vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 9).toString("base64"));
      const error = await readVault(userId, { client: db }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(VaultUnreadable);
      expect((error as Error).message).toBe("Alpaca's sandbox vault can't be read");
    });

    it("is empty for someone with none, and never for a trial person", async () => {
      const userId = await samplePerson(db);
      const trial = await trialPerson(db);
      people.push(userId, trial);
      expect(await readVault(userId, { client: db })).toEqual(EMPTY_VAULT);
      await expect(changeVault(trial, (v) => v, { client: db })).rejects.toThrow(/trial person/);
      expect(await system().connectorCredential.count({ where: { userId: trial } })).toBe(0);
    });

    it("keeps the newest transfers past its limit, dropping only finished ones", async () => {
      const userId = await samplePerson(db);
      people.push(userId);
      const day = (i: number) => new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
      const many = Object.fromEntries(
        Array.from({ length: ALPACA_VAULT_TRANSFERS + 5 }, (_, i) => [
          queuedRef(),
          { id: randomUUID(), status: i === 0 ? "QUEUED" : "COMPLETE", at: day(i) },
        ]),
      );
      const oldestWaiting = Object.keys(many)[0]!;
      await changeVault(userId, (v) => ({ ...v, transfers: many }), { client: db });
      const kept = (await readVault(userId, { client: db })).transfers;
      expect(Object.keys(kept)).toHaveLength(ALPACA_VAULT_TRANSFERS);
      expect(kept[oldestWaiting]?.status).toBe("QUEUED");
      const keys = Object.keys(many);
      for (const gone of keys.slice(1, 6)) expect(kept[gone]).toBeUndefined();
    });

    it("lets one writer at a time change a person's vault", async () => {
      const userId = await samplePerson(db);
      people.push(userId);
      const refs = Array.from({ length: 8 }, () => queuedRef());
      await Promise.all(
        refs.map((ref) =>
          changeVault(
            userId,
            (v) => ({
              ...v,
              transfers: {
                ...v.transfers,
                [ref]: { id: randomUUID(), status: "QUEUED", at: new Date().toISOString() },
              },
            }),
            { client: db },
          ),
        ),
      );
      expect(Object.keys((await readVault(userId, { client: db })).transfers).sort()).toEqual(
        refs.sort(),
      );
    });
  });
});
