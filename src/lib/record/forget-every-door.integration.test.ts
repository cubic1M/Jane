import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import type { PlaidApi } from "plaid";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
// The ops alarm: what is raised is checked here, and nothing is emailed.
vi.mock("@/lib/ops-alerts", () => ({ recordOpsEvent: vi.fn() }));
// The audit log is a separate system table; the store test checks what is handed to it.
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
// A forget refreshes the chat's numbers in the background: not needed here.
vi.mock("@/lib/jane-agent/primer-store", () => ({ markPrimerStale: vi.fn() }));
// The real forget, wrapped so a test can make it fail once.
vi.mock("@/lib/record/forget", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/record/forget")>();
  return {
    ...real,
    forgetRecordFacts: vi.fn(real.forgetRecordFacts),
    forgetOrphanedBankFacts: vi.fn(real.forgetOrphanedBankFacts),
  };
});

import { RECORD_KEYS_OF_TOLD } from "@/config/record-facts";
import { normalizeMerchant } from "@/data-sources/merchant";
import { deleteAllData } from "@/lib/account-deletion";
import { encrypt } from "@/lib/crypto";
import { exportUserData } from "@/lib/data-export";
import { deletePreference, listPreferences, savePreference } from "@/lib/jane-agent/preferences";
import { forgetEverything, forgetFact, listFacts, recordFact } from "@/lib/memory/facts";
import { removePlaidItem } from "@/lib/plaid/remove";
import { forgetOrphanedRecordFacts, removeAllOrphans } from "@/lib/evidence/orphans";
import { recordOpsEvent } from "@/lib/ops-alerts";
import { logAudit } from "@/lib/audit";
import { forgetMerchantFactsNotIn, forgetOrphanedBankFacts, forgetRecordFacts } from "./forget";
import { moveBankFacts } from "./rekey";
import { recordLockKey } from "./subject";
import { writeRecordFact, type RecordSubject } from "./store";

// Forget means gone, in every door. A merchant row and a bank row are seeded, then each door (Settings
// Forget, Delete all memory, removing the bank, a merchant with nothing left behind it, deleting the
// account) is walked and the table is read afterwards: zero rows of what the door covers. A failed
// delete throws, and the caller fails with it.

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-12-01T15:00:00Z");
const STREAMFLIX = normalizeMerchant("Streamflix")!.key;
const HULU = normalizeMerchant("Hulu")!.key;

describe.runIf(url)("forgetting the record, door by door", () => {
  let client: PrismaClient;
  const made: string[] = [];
  const itemRemove = vi.fn();
  const api = { itemRemove } as unknown as PlaidApi;

  beforeAll(() => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: made } } });
    await client.$disconnect();
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    vi.mocked(logAudit).mockReset();
    vi.mocked(recordOpsEvent).mockReset().mockResolvedValue({ recorded: true, emailed: true });
    itemRemove.mockReset().mockResolvedValue({ data: { request_id: "r" } });
  });

  const rows = (userId: string) => client.recordFact.findMany({ where: { userId } });

  // A real person with one bank (not the demo bank) and a charge from each merchant.
  async function personWithBank(merchants: string[] = ["Streamflix"]) {
    const suffix = crypto.randomUUID();
    const user = await client.user.create({ data: { email: `door-${suffix}@example.com` } });
    made.push(user.id);
    const item = await client.plaidItem.create({
      data: {
        userId: user.id,
        plaidItemId: `item-${suffix}`,
        accessTokenEncrypted: encrypt(`access-sandbox-${suffix}`),
      },
    });
    const account = await client.account.create({
      data: {
        userId: user.id,
        source: "plaid",
        itemId: item.id,
        plaidAccountId: `acc-${suffix}`,
        name: "Checking",
        type: "depository",
        subtype: "checking",
      },
    });
    for (const [i, name] of merchants.entries()) {
      await client.transaction.create({
        data: {
          userId: user.id,
          accountId: account.id,
          source: "plaid",
          plaidTransactionId: `t-${suffix}-${i}`,
          date: new Date("2026-11-03T00:00:00Z"),
          amountCents: 1549,
          description: name,
          merchantName: name,
        },
      });
    }
    return { userId: user.id, itemId: item.id };
  }

  // One row about a merchant, one about the bank, one about the person.
  async function seed(userId: string, itemId: string, merchant = STREAMFLIX) {
    const put = async (key: string, subject: RecordSubject, value: string) =>
      expect(
        await writeRecordFact(
          userId,
          { key, subject, value, origin: "told" },
          { client, now: NOW },
        ),
      ).toMatchObject({ ok: true });
    await put("merchant.account_email", { kind: "merchant", key: merchant }, "priya@example.com");
    await put("bank.support_email", { kind: "bank", key: itemId }, "help@bank.example.com");
    await put("contact.full_name", { kind: "self" }, "Priya Raman");
    expect(await rows(userId)).toHaveLength(3);
  }

  it("Delete all memory leaves zero rows, and fails when the delete fails", async () => {
    const { userId, itemId } = await personWithBank();
    await seed(userId, itemId);

    vi.mocked(forgetRecordFacts).mockRejectedValueOnce(new Error("record delete failed"));
    await expect(forgetEverything(userId, { client })).rejects.toThrow("record delete failed");
    // Not reported as done: the rows are still there for the retry to find.
    expect(await rows(userId)).toHaveLength(3);

    await forgetEverything(userId, { client });
    expect(await rows(userId)).toEqual([]);
  });

  it("a delete that fails in the database throws and leaves the rows", async () => {
    const { userId, itemId } = await personWithBank();
    await seed(userId, itemId);
    const broken = new Proxy(client, {
      get: (target, name, receiver) =>
        name === "$transaction"
          ? () => Promise.reject(new Error("db down"))
          : Reflect.get(target, name, receiver),
    });
    await expect(forgetRecordFacts(userId, { subject: "all" }, { client: broken })).rejects.toThrow(
      "record store failed",
    );
    expect(await rows(userId)).toHaveLength(3);
  });

  it("refuses an empty scope, so nothing is deleted by accident", async () => {
    const { userId, itemId } = await personWithBank();
    await seed(userId, itemId);
    await expect(forgetRecordFacts(userId, {}, { client })).rejects.toThrow();
    await expect(forgetRecordFacts(userId, { keys: [] }, { client })).rejects.toThrow();
    expect(await rows(userId)).toHaveLength(3);
  });

  it("Delete all memory removes only that person's rows", async () => {
    const [a, b] = [await personWithBank(), await personWithBank()];
    await seed(a.userId, a.itemId);
    await seed(b.userId, b.itemId);
    await forgetEverything(a.userId, { client });
    expect(await rows(a.userId)).toEqual([]);
    expect(await rows(b.userId)).toHaveLength(3);
  });

  describe("Settings Forget (a told fact that has a copy in the record)", () => {
    const toldKeys = RECORD_KEYS_OF_TOLD as Record<string, readonly string[]>;
    beforeEach(() => {
      // v1 maps nothing; the wiring is proved with a mapping set for the test.
      toldKeys.main_bank = ["merchant.account_email", "bank.support_email"];
      toldKeys.payday = ["contact.full_name"];
    });
    afterAll(() => {
      delete toldKeys.main_bank;
      delete toldKeys.payday;
    });

    it("forgetFact deletes the keys mapped to that fact, for every subject, and no others", async () => {
      const { userId, itemId } = await personWithBank(["Streamflix", "Hulu"]);
      await seed(userId, itemId, STREAMFLIX);
      await writeRecordFact(
        userId,
        {
          key: "merchant.account_email",
          subject: { kind: "merchant", key: HULU },
          value: "h@example.com",
          origin: "told",
        },
        { client, now: NOW },
      );
      await recordFact(
        userId,
        {
          key: "main_bank",
          value: "Chase",
          label: "Your main bank is Chase",
          source: "answer",
          sourceRef: "t",
        },
        { client, now: NOW },
      );
      const [fact] = await listFacts(userId, { client });
      expect(await forgetFact(userId, fact.id, { client, now: NOW })).toBe(true);
      // Both merchants' emails and the bank's are gone; the person's own name stays.
      expect((await rows(userId)).map((r) => r.key)).toEqual(["contact.full_name"]);
    });

    it("forgetFact fails when the record delete fails", async () => {
      const { userId, itemId } = await personWithBank();
      await seed(userId, itemId);
      await recordFact(
        userId,
        {
          key: "main_bank",
          value: "Chase",
          label: "Your main bank is Chase",
          source: "answer",
          sourceRef: "t",
        },
        { client, now: NOW },
      );
      const [fact] = await listFacts(userId, { client });
      vi.mocked(forgetRecordFacts).mockRejectedValueOnce(new Error("record delete failed"));
      await expect(forgetFact(userId, fact.id, { client, now: NOW })).rejects.toThrow(
        "record delete failed",
      );
      // Nothing was taken: the told fact is still there, and so are the rows.
      expect(await rows(userId)).toHaveLength(3);
      expect(await listFacts(userId, { client })).toHaveLength(1);
      // The person's retry does the whole thing again: zero rows of both.
      expect(await forgetFact(userId, fact.id, { client, now: NOW })).toBe(true);
      expect(await listFacts(userId, { client })).toEqual([]);
      expect((await rows(userId)).map((r) => r.key)).toEqual(["contact.full_name"]);
    });

    it("deletePreference, the one door for a told preference, deletes them too", async () => {
      const { userId, itemId } = await personWithBank();
      await seed(userId, itemId);
      await savePreference(
        userId,
        { kind: "fact", key: "profile:payday", value: { value: "1,15" }, label: "Payday 1 and 15" },
        { client },
      );
      const [pref] = await listPreferences(userId, { client });
      await deletePreference(userId, pref.id, { client });
      expect((await rows(userId)).map((r) => r.key).sort()).toEqual([
        "bank.support_email",
        "merchant.account_email",
      ]);
    });

    it("deletePreference fails when the record delete fails", async () => {
      const { userId, itemId } = await personWithBank();
      await seed(userId, itemId);
      await savePreference(
        userId,
        { kind: "fact", key: "profile:payday", value: { value: "1,15" }, label: "Payday 1 and 15" },
        { client },
      );
      const [pref] = await listPreferences(userId, { client });
      vi.mocked(forgetRecordFacts).mockRejectedValueOnce(new Error("record delete failed"));
      await expect(deletePreference(userId, pref.id, { client })).rejects.toThrow(
        "record delete failed",
      );
      // Nothing was taken: the preference is still there, and so are the rows.
      expect(await rows(userId)).toHaveLength(3);
      expect(await listPreferences(userId, { client })).toHaveLength(1);
      // The person's retry does the whole thing again: zero rows of both.
      expect(await deletePreference(userId, pref.id, { client })).toBe(true);
      expect(await listPreferences(userId, { client })).toEqual([]);
      expect((await rows(userId)).map((r) => r.key).sort()).toEqual([
        "bank.support_email",
        "merchant.account_email",
      ]);
    });

    it("a told fact with no mapping leaves the record alone, as in v1", async () => {
      const { userId, itemId } = await personWithBank();
      await seed(userId, itemId);
      await recordFact(
        userId,
        {
          key: "housing",
          value: "own",
          label: "You own your home",
          source: "answer",
          sourceRef: "t",
        },
        { client, now: NOW },
      );
      const [fact] = await listFacts(userId, { client });
      await forgetFact(userId, fact.id, { client, now: NOW });
      expect(await rows(userId)).toHaveLength(3);
    });
  });

  describe("removing a bank", () => {
    it("deletes the rows about that bank and about a merchant nothing names any more", async () => {
      const { userId, itemId } = await personWithBank(["Streamflix"]);
      await seed(userId, itemId);
      await removePlaidItem(userId, itemId, "user_disconnected", { client, api });
      // Only what is about the person stays.
      expect((await rows(userId)).map((r) => r.key)).toEqual(["contact.full_name"]);
    });

    it("keeps a merchant still named by another bank's charges", async () => {
      const first = await personWithBank(["Streamflix"]);
      const second = await client.plaidItem.create({
        data: {
          userId: first.userId,
          plaidItemId: `item-${crypto.randomUUID()}`,
          accessTokenEncrypted: encrypt("access-sandbox-two"),
        },
      });
      const account = await client.account.create({
        data: {
          userId: first.userId,
          source: "plaid",
          itemId: second.id,
          plaidAccountId: `acc-${crypto.randomUUID()}`,
          name: "Card",
          type: "credit",
          subtype: "credit card",
        },
      });
      await client.transaction.create({
        data: {
          userId: first.userId,
          accountId: account.id,
          source: "plaid",
          plaidTransactionId: `t-${crypto.randomUUID()}`,
          date: new Date("2026-11-04T00:00:00Z"),
          amountCents: 1549,
          description: "Streamflix",
          merchantName: "Streamflix",
        },
      });
      await seed(first.userId, first.itemId, STREAMFLIX);
      await removePlaidItem(first.userId, first.itemId, "user_disconnected", { client, api });
      expect((await rows(first.userId)).map((r) => r.key).sort()).toEqual([
        "contact.full_name",
        "merchant.account_email",
      ]);
    });

    it("fails, with the bank still linked, when the bank's rows cannot be deleted", async () => {
      const { userId, itemId } = await personWithBank();
      await seed(userId, itemId);
      vi.mocked(forgetRecordFacts).mockRejectedValueOnce(new Error("record delete failed"));
      await expect(
        removePlaidItem(userId, itemId, "user_disconnected", { client, api }),
      ).rejects.toThrow("record delete failed");
      expect(await client.plaidItem.count({ where: { id: itemId } })).toBe(1);
      expect(await rows(userId)).toHaveLength(3);
      // The retry finds the bank still there and finishes.
      await removePlaidItem(userId, itemId, "user_disconnected", { client, api });
      expect((await rows(userId)).map((r) => r.key)).toEqual(["contact.full_name"]);
    });
  });

  describe("the orphans sweep", () => {
    it("deletes rows about a merchant with no transaction or stream left, and only those", async () => {
      const { userId, itemId } = await personWithBank(["Hulu"]);
      await seed(userId, itemId, STREAMFLIX);
      await writeRecordFact(
        userId,
        {
          key: "merchant.support_email",
          subject: { kind: "merchant", key: HULU },
          value: "h@example.com",
          origin: "told",
        },
        { client, now: NOW },
      );
      expect(await forgetOrphanedRecordFacts(userId, { client })).toBe(1);
      const left = await rows(userId);
      expect(left.map((r) => `${r.subjectKey}:${r.key}`).sort()).toEqual(
        [
          ":contact.full_name",
          `${itemId}:bank.support_email`,
          `${HULU}:merchant.support_email`,
        ].sort(),
      );
      // Nothing left to do the second time.
      expect(await forgetOrphanedRecordFacts(userId, { client })).toBe(0);
    });

    it("deletes rows about a bank that is no longer linked, and keeps the linked one's", async () => {
      const { userId, itemId } = await personWithBank(["Streamflix"]);
      await seed(userId, itemId, STREAMFLIX);
      await client.recordFact.create({
        data: {
          userId,
          area: "bank",
          subjectKind: "bank",
          subjectKey: "an-old-item",
          key: "bank.support_email",
          value: { v: "old@bank.example.com" },
          origin: "told",
          asOf: new Date("2026-12-01T00:00:00Z"),
          confidence: 100,
        },
      });
      expect(await forgetOrphanedRecordFacts(userId, { client })).toBe(1);
      expect((await rows(userId)).some((r) => r.subjectKey === "an-old-item")).toBe(false);
      expect((await rows(userId)).some((r) => r.subjectKey === itemId)).toBe(true);
    });

    it("runs in the nightly orphans job, even for a person with nothing else derived", async () => {
      const { userId, itemId } = await personWithBank(["Hulu"]);
      await seed(userId, itemId, STREAMFLIX);
      const result = await removeAllOrphans({ client, userIds: [userId] });
      expect(result).toMatchObject({ users: 1, failed: 0 });
      expect((await rows(userId)).map((r) => r.key).sort()).toEqual([
        "bank.support_email",
        "contact.full_name",
      ]);
    });

    it("counts a recurring stream as the merchant still being there", async () => {
      const { userId, itemId } = await personWithBank(["Hulu"]);
      await seed(userId, itemId, STREAMFLIX);
      const account = await client.account.findFirstOrThrow({ where: { userId } });
      await client.recurringStream.create({
        data: {
          userId,
          accountId: account.id,
          plaidStreamId: `s-${crypto.randomUUID()}`,
          merchantName: "Streamflix",
          frequency: "MONTHLY",
          lastAmountCents: 1549,
          averageAmountCents: 1549,
          status: "MATURE",
        },
      });
      expect(await forgetOrphanedRecordFacts(userId, { client })).toBe(0);
    });

    it("throws when the delete fails, so the next sweep tries again", async () => {
      const { userId, itemId } = await personWithBank(["Hulu"]);
      await seed(userId, itemId, STREAMFLIX);
      const broken = new Proxy(client, {
        get: (target, name, receiver) =>
          name === "$transaction"
            ? () => Promise.reject(new Error("db down"))
            : Reflect.get(target, name, receiver),
      });
      await expect(forgetOrphanedRecordFacts(userId, { client: broken })).rejects.toThrow();
      expect(await forgetOrphanedRecordFacts(userId, { client })).toBe(1);
    });
  });

  describe("the nightly sweep that cannot finish", () => {
    it("raises the urgent alert once for a failing person, and the next night tries again", async () => {
      const { userId, itemId } = await personWithBank(["Hulu"]);
      await seed(userId, itemId, STREAMFLIX);
      vi.mocked(forgetOrphanedBankFacts).mockRejectedValueOnce(new Error("sweep failed"));

      const first = await removeAllOrphans({ client, userIds: [userId] });
      expect(first).toMatchObject({ users: 1, failed: 1, recordFailed: 1 });
      expect(recordOpsEvent).toHaveBeenCalledTimes(1);
      expect(vi.mocked(recordOpsEvent).mock.calls[0][0]).toBe("record_sweep_failed");
      // Nothing about the person, the merchant or a value is in what it was given.
      expect(
        JSON.stringify(vi.mocked(recordOpsEvent).mock.calls.map((call) => call[0])),
      ).not.toMatch(/streamflix|priya/i);
      // The rows are still there (it could not clean up) ...
      expect(await rows(userId)).toHaveLength(3);

      // ... and the next night finishes, with no second alarm.
      const second = await removeAllOrphans({ client, userIds: [userId] });
      expect(second).toMatchObject({ users: 1, failed: 0, recordFailed: 0 });
      expect(recordOpsEvent).toHaveBeenCalledTimes(1);
      expect((await rows(userId)).map((r) => r.key).sort()).toEqual([
        "bank.support_email",
        "contact.full_name",
      ]);
    });
  });

  it("keeps a merchant seen only in a pending charge, or dated later", async () => {
    const { userId, itemId } = await personWithBank(["Hulu"]);
    const account = await client.account.findFirstOrThrow({ where: { userId } });
    await client.transaction.create({
      data: {
        userId,
        accountId: account.id,
        source: "plaid",
        plaidTransactionId: `pending-${crypto.randomUUID()}`,
        date: new Date("2026-12-02T00:00:00Z"),
        amountCents: 1549,
        description: "Streamflix",
        merchantName: "Streamflix",
        pending: true,
      },
    });
    await seed(userId, itemId, STREAMFLIX);
    expect(await forgetOrphanedRecordFacts(userId, { client })).toBe(0);
    expect(await rows(userId)).toHaveLength(3);
  });

  describe("a replaced bank", () => {
    it("keeps what was told about it, under the new item id", async () => {
      const { userId, itemId } = await personWithBank();
      await seed(userId, itemId);
      const next = await client.plaidItem.create({
        data: {
          userId,
          plaidItemId: `item-${crypto.randomUUID()}`,
          accessTokenEncrypted: encrypt("access-sandbox-new"),
        },
      });
      expect(await moveBankFacts(userId, itemId, next.id, { client })).toBe(1);
      const bank = (await rows(userId)).filter((r) => r.subjectKind === "bank");
      expect(bank.map((r) => r.subjectKey)).toEqual([next.id]);
      // Nothing left under the old id, and the person's other rows were not touched.
      expect(await rows(userId)).toHaveLength(3);
      // Moving again, or onto itself, changes nothing.
      expect(await moveBankFacts(userId, itemId, next.id, { client })).toBe(0);
      expect(await moveBankFacts(userId, next.id, next.id, { client })).toBe(0);
    });

    it("leaves the new item's own answer, and the old copy goes with the old item", async () => {
      const { userId, itemId } = await personWithBank();
      await seed(userId, itemId);
      const next = await client.plaidItem.create({
        data: {
          userId,
          plaidItemId: `item-${crypto.randomUUID()}`,
          accessTokenEncrypted: encrypt("access-sandbox-new"),
        },
      });
      await writeRecordFact(
        userId,
        {
          key: "bank.support_email",
          subject: { kind: "bank", key: next.id },
          value: "new@bank.example.com",
          origin: "told",
        },
        { client, now: NOW },
      );
      expect(await moveBankFacts(userId, itemId, next.id, { client })).toBe(0);
      const kept = await client.recordFact.findFirstOrThrow({
        where: { userId, subjectKey: next.id },
      });
      expect(kept.value).toEqual({ v: "new@bank.example.com" });
      // The old item's copy is swept as a bank no longer linked once it is removed (and the
      // merchant, whose only charge went with that item).
      await client.plaidItem.delete({ where: { id: itemId } });
      expect(await forgetOrphanedRecordFacts(userId, { client })).toBe(2);
    });
  });

  it("waits for a write in flight, so Delete all cannot leave a row behind", async () => {
    const { userId, itemId } = await personWithBank();
    await seed(userId, itemId);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => (locked = resolve));
    // A write that has taken the person's lock and not yet committed; it says so once it holds it.
    const writer = client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${recordLockKey(userId)}, 0))`;
      locked();
      await held;
    });
    await ready;
    let done = false;
    const forgetting = forgetRecordFacts(userId, { subject: "all" }, { client }).then((n) => {
      done = true;
      return n;
    });
    // Blocked for as long as the lock is held (the wait only shows it stays blocked).
    await new Promise((r) => setTimeout(r, 400));
    expect(done).toBe(false);
    release();
    await writer;
    expect(await forgetting).toBe(3);
    expect(await rows(userId)).toEqual([]);
  });

  it("a forget and its audit entries commit together: a failed entry rolls the delete back", async () => {
    const { userId, itemId } = await personWithBank();
    await seed(userId, itemId);
    vi.mocked(logAudit).mockRejectedValueOnce(new Error("audit log down"));
    await expect(forgetRecordFacts(userId, { subject: "all" }, { client })).rejects.toThrow(
      "record store failed",
    );
    // Nothing is gone without its entry: all three rows are still there.
    expect(await rows(userId)).toHaveLength(3);
    vi.mocked(logAudit).mockClear();
    // The retry deletes them and writes one entry per key, key and area only.
    expect(await forgetRecordFacts(userId, { subject: "all" }, { client })).toBe(3);
    expect(await rows(userId)).toEqual([]);
    const entries = vi
      .mocked(logAudit)
      .mock.calls.map((c) => ({ event: c[1], ...(c[3] as { key: string; area: string }) }))
      .sort((x, y) => x.key.localeCompare(y.key));
    expect(entries).toEqual([
      { event: "record_fact_forgotten", key: "bank.support_email", area: "bank" },
      { event: "record_fact_forgotten", key: "contact.full_name", area: "contact" },
      { event: "record_fact_forgotten", key: "merchant.account_email", area: "merchant" },
    ]);
  });

  describe("the sweep, one key per merchant, checked again under the lock", () => {
    it("keeps the rows of a merchant that a sync adds between the first look and the delete", async () => {
      const { userId, itemId } = await personWithBank(["Hulu"]);
      await seed(userId, itemId, STREAMFLIX);
      const account = await client.account.findFirstOrThrow({ where: { userId } });
      let looks = 0;
      const seenNow = async () => {
        looks += 1;
        // The first look finds the merchant gone; before the delete, a sync brings it back.
        if (looks === 1) return new Set<string>();
        await client.transaction.create({
          data: {
            userId,
            accountId: account.id,
            source: "plaid",
            plaidTransactionId: `back-${crypto.randomUUID()}`,
            date: new Date("2026-12-02T00:00:00Z"),
            amountCents: 1549,
            description: "Streamflix",
            merchantName: "Streamflix",
          },
        });
        return new Set([STREAMFLIX]);
      };
      expect(await forgetMerchantFactsNotIn(userId, seenNow, { client })).toBe(0);
      expect(looks).toBe(2);
      expect(await rows(userId)).toHaveLength(3);
    });

    it("still deletes the rows of a merchant that is gone on both looks", async () => {
      const { userId, itemId } = await personWithBank(["Hulu"]);
      await seed(userId, itemId, STREAMFLIX);
      expect(await forgetMerchantFactsNotIn(userId, async () => new Set(), { client })).toBe(1);
      expect((await rows(userId)).map((r) => r.key).sort()).toEqual([
        "bank.support_email",
        "contact.full_name",
      ]);
    });

    // A merchant the directory knows by another name: the pending charge and the stream are named by
    // the directory first, as the posted ones are, so they are the same merchant.
    const aliased = async (where: "pending" | "stream") => {
      const { userId, itemId } = await personWithBank(["Hulu"]);
      const tag = crypto.randomUUID().slice(0, 8).replace(/\d/g, "q");
      const key = `zqplay ${tag}`;
      await client.merchant.create({
        data: { key, name: `Zqplay ${tag}`, aliases: [`zqp digital ${tag}`] },
      });
      try {
        await seed(userId, itemId, key);
        const account = await client.account.findFirstOrThrow({ where: { userId } });
        if (where === "pending") {
          await client.transaction.create({
            data: {
              userId,
              accountId: account.id,
              source: "plaid",
              plaidTransactionId: `pend-${crypto.randomUUID()}`,
              date: new Date("2026-12-02T00:00:00Z"),
              amountCents: 1549,
              description: `ZQP DIGITAL ${tag.toUpperCase()}`,
              pending: true,
            },
          });
        } else {
          await client.recurringStream.create({
            data: {
              userId,
              accountId: account.id,
              plaidStreamId: `s-${crypto.randomUUID()}`,
              merchantName: `ZQP DIGITAL ${tag.toUpperCase()}`,
              frequency: "MONTHLY",
              lastAmountCents: 1549,
              averageAmountCents: 1549,
              status: "MATURE",
            },
          });
        }
        expect(await forgetOrphanedRecordFacts(userId, { client })).toBe(0);
        expect(await rows(userId)).toHaveLength(3);
      } finally {
        await client.merchant.deleteMany({ where: { key } });
      }
    };
    it("names a pending charge through the directory", () => aliased("pending"));
    it("names a recurring stream through the directory", () => aliased("stream"));
  });

  it("deleting the account leaves zero rows, and the download held them first", async () => {
    const { userId, itemId } = await personWithBank();
    await seed(userId, itemId);
    const file = JSON.stringify(await exportUserData(userId, { client }));
    expect(file).toContain("priya@example.com");
    expect(file).toContain("help@bank.example.com");
    expect(file).toContain("Priya Raman");

    await deleteAllData(userId, { client, api });
    expect(await client.user.count({ where: { id: userId } })).toBe(0);
    expect(await rows(userId)).toEqual([]);
  });
});
