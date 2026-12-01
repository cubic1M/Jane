import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
// The audit log is a separate system table; what is handed to it is what is checked here.
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import { RECORD_LIMITS } from "@/config/record-facts";
import { TRIAL_ID_PREFIX, STATEMENT_TRIAL_ID_PREFIX } from "@/config/trial";
import { logAudit } from "@/lib/audit";
import { exportUserData } from "@/lib/data-export";
import { DEMO_ITEM_PREFIX } from "@/lib/plaid/demo-ids";
import { readRecordFact, readRecordFacts, writeRecordFact } from "./store";

// The record's store against a real, migrated Postgres: what is read (what the person told beats
// what came from their account), what a write does (replaces the one row in place), what it
// refuses, and what the audit log learns.

const url = process.env.TEST_DATABASE_URL;
// "a", "b" ... "z", "ba" ...: letters only, so a key made of them is a merchant key.
const label = (n: number): string => {
  let out = "";
  let rest = n;
  do {
    out = String.fromCharCode(97 + (rest % 26)) + out;
    rest = Math.floor(rest / 26);
  } while (rest > 0);
  return out;
};
const NOW = new Date("2026-12-01T15:00:00Z");
const merchant = (key: string) => ({ kind: "merchant", key }) as const;

describe.runIf(url)("the record's store", () => {
  let client: PrismaClient;
  const made: string[] = [];

  const person = async (id?: string) => {
    const user = await client.user.create({
      data: { ...(id ? { id } : {}), email: `record-store-${crypto.randomUUID()}@example.com` },
    });
    made.push(user.id);
    return user.id;
  };
  // One linked bank for the person: its id is what a bank fact is about.
  const bank = async (userId: string) =>
    (
      await client.plaidItem.create({
        data: {
          userId,
          plaidItemId: `item-${crypto.randomUUID()}`,
          accessTokenEncrypted: "x",
        },
      })
    ).id;
  const rows = (userId: string) => client.recordFact.findMany({ where: { userId } });

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });
  beforeEach(() => {
    vi.mocked(logAudit).mockReset();
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: made } } });
    await client.$disconnect();
  });

  it("saves a told value with the person's own day, and reads it back", async () => {
    const userId = await person();
    // 7pm on Nov 30 in Los Angeles is Dec 1 in UTC: the stored day is the person's own.
    await client.user.update({ where: { id: userId }, data: { timezone: "America/Los_Angeles" } });
    const at = new Date("2026-12-01T03:00:00Z");
    const result = await writeRecordFact(
      userId,
      {
        key: "merchant.account_email",
        subject: merchant("streamflix"),
        value: " Priya@Example.com ",
        origin: "told",
        sourceRef: "fill:cancel-subscription-email:account_email",
      },
      { client, now: at },
    );
    expect(result).toEqual({ ok: true, outcome: "created" });
    expect(
      await readRecordFact(userId, "merchant.account_email", merchant("streamflix"), { client }),
    ).toEqual({
      key: "merchant.account_email",
      subject: merchant("streamflix"),
      value: "priya@example.com",
      source: "told",
      asOf: "2026-11-30",
      confidence: 100,
    });
    expect(await rows(userId)).toEqual([
      expect.objectContaining({
        area: "merchant",
        subjectKind: "merchant",
        subjectKey: "streamflix",
        sourceRef: "fill:cancel-subscription-email:account_email",
      }),
    ]);
  });

  it("lets what the person told beat what came from their account, whichever came first", async () => {
    const userId = await person();
    const write = (origin: "told" | "account", value: string) =>
      writeRecordFact(
        userId,
        { key: "contact.full_name", subject: { kind: "self" }, value, origin },
        { client, now: NOW },
      );
    await write("told", "Priya Raman");
    await write("account", "Priya R");
    expect(
      (await readRecordFact(userId, "contact.full_name", { kind: "self" }, { client }))?.value,
    ).toBe("Priya Raman");
    expect(await rows(userId)).toHaveLength(2);

    const other = await person();
    await writeRecordFact(
      other,
      { key: "contact.full_name", subject: { kind: "self" }, value: "Priya R", origin: "account" },
      { client, now: NOW },
    );
    const account = await readRecordFact(other, "contact.full_name", { kind: "self" }, { client });
    expect(account).toMatchObject({ value: "Priya R", source: "account", confidence: 80 });
    await writeRecordFact(
      other,
      { key: "contact.full_name", subject: { kind: "self" }, value: "Priya Raman", origin: "told" },
      { client, now: NOW },
    );
    const told = await readRecordFacts(other, { area: "contact", client });
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ value: "Priya Raman", source: "told" });
  });

  it("replaces a corrected value in place: one row, no old copy anywhere", async () => {
    const userId = await person();
    const write = (value: string) =>
      writeRecordFact(
        userId,
        {
          key: "merchant.account_holder_name",
          subject: merchant("streamflix"),
          value,
          origin: "told",
        },
        { client, now: NOW },
      );
    expect(await write("Priya Raman")).toEqual({ ok: true, outcome: "created" });
    const [first] = await rows(userId);
    expect(await write("Priya Raman-Shah")).toEqual({ ok: true, outcome: "replaced" });
    const after = await rows(userId);
    expect(after).toHaveLength(1);
    expect(after[0].id).toBe(first.id);
    expect(after[0].value).toEqual({ v: "Priya Raman-Shah" });
    // The old value is nowhere in the person's download either.
    const file = JSON.stringify(await exportUserData(userId, { client }));
    expect(file).toContain("Priya Raman-Shah");
    expect(file).not.toContain('"v":"Priya Raman"');
  });

  it("keeps a name given for one merchant to that merchant", async () => {
    const userId = await person();
    await writeRecordFact(
      userId,
      {
        key: "merchant.account_holder_name",
        subject: merchant("hulu"),
        value: "Sam Raman",
        origin: "told",
      },
      { client, now: NOW },
    );
    expect(
      await readRecordFact(userId, "contact.full_name", { kind: "self" }, { client }),
    ).toBeNull();
    expect(
      await readRecordFact(userId, "merchant.account_holder_name", merchant("streamflix"), {
        client,
      }),
    ).toBeNull();
  });

  it("is in the person's download, and nobody else's is", async () => {
    const [a, b] = [await person(), await person()];
    for (const [id, who] of [
      [a, "aaa"],
      [b, "bbb"],
    ] as const) {
      await writeRecordFact(
        id,
        {
          key: "merchant.support_email",
          subject: merchant(`shop ${who}`),
          value: `${who}@example.com`,
          origin: "told",
        },
        { client, now: NOW },
      );
    }
    const file = JSON.stringify(await exportUserData(a, { client }));
    expect(file).toContain("aaa@example.com");
    expect(file).not.toContain("bbb@example.com");
  });

  describe("refuses", () => {
    const write = (userId: string, over: Record<string, unknown>) =>
      writeRecordFact(
        userId,
        {
          key: "merchant.account_email",
          subject: merchant("streamflix"),
          value: "priya@example.com",
          origin: "told",
          ...over,
        } as never,
        { client, now: NOW },
      );

    it("a key outside the registry, and a subject that does not fit it", async () => {
      const userId = await person();
      expect(await write(userId, { key: "contact.ssn" })).toEqual({
        ok: false,
        reason: "unknown_key",
      });
      expect(await write(userId, { key: "bank.account_number" })).toEqual({
        ok: false,
        reason: "unknown_key",
      });
      expect(await write(userId, { subject: { kind: "self" } })).toEqual({
        ok: false,
        reason: "subject",
      });
      expect(await write(userId, { subject: { kind: "bank", key: "item1" } })).toEqual({
        ok: false,
        reason: "subject",
      });
      expect(await write(userId, { subject: merchant("") })).toEqual({
        ok: false,
        reason: "subject",
      });
      expect(await write(userId, { subject: merchant(" padded ") })).toEqual({
        ok: false,
        reason: "subject",
      });
      expect(await write(userId, { subject: merchant("two\nlines") })).toEqual({
        ok: false,
        reason: "subject",
      });
      expect(await rows(userId)).toEqual([]);
    });

    it("values the validators refuse, storing nothing", async () => {
      const userId = await person();
      const tries: [Record<string, unknown>, string][] = [
        [{ key: "merchant.account_holder_name", value: "4111 1111 1111 1111" }, "digits"],
        [{ key: "merchant.account_holder_name", value: "0123456789" }, "digits"],
        [{ key: "merchant.account_holder_name", value: "021000021" }, "digits"],
        [{ key: "merchant.account_holder_name", value: "123 45 6789" }, "digits"],
        [{ key: "merchant.account_holder_name", value: "GB82 WEST 1234 5698 7654 32" }, "digits"],
        [{ key: "merchant.account_holder_name", value: "pw is hunter2" }, "name"],
        [{ key: "merchant.account_email", value: "a@b.com?cc=x@y.com" }, "email"],
        [
          { key: "merchant.support_email", value: "Please cancel my plan, thanks. a@b.com" },
          "email",
        ],
        [{ key: "merchant.account_email", value: 12 }, "email"],
      ];
      for (const [over, reason] of tries) {
        expect(await write(userId, over)).toEqual({ ok: false, reason });
      }
      expect(await rows(userId)).toEqual([]);
    });

    it("a source that is not a place in the app, so it cannot carry text", async () => {
      const userId = await person();
      for (const sourceRef of ["my card is on file", "fill:a:b c", `fill:x:${"y".repeat(41)}`]) {
        expect(await write(userId, { sourceRef })).toEqual({ ok: false, reason: "source" });
      }
      expect(await rows(userId)).toEqual([]);
      expect(
        await write(userId, { sourceRef: "fill:cancel-subscription-email:account_email" }),
      ).toEqual({
        ok: true,
        outcome: "created",
      });
    });

    it("a merchant in a sensitive category: nothing is stored about it", async () => {
      const userId = await person();
      // Decided from the key alone when no name is given, with hyphens, underscores and other
      // punctuation read as spaces.
      for (const key of [
        "bright smile clinic",
        "bright_smile_clinic",
        "planned-parenthood",
        "st marys church",
        "st. mary's church!",
        "grace-community-church",
      ]) {
        expect(await write(userId, { subject: merchant(key) }), key).toEqual({
          ok: false,
          reason: "sensitive",
        });
      }
      // The name the person sees is checked too, when it is given.
      expect(
        await write(userId, {
          subject: merchant("bsc"),
          merchantName: "Bright Smile Dental Clinic",
        }),
      ).toEqual({ ok: false, reason: "sensitive" });
      expect(await rows(userId)).toEqual([]);
      // The same fact about an ordinary merchant is stored.
      expect(await write(userId, {})).toEqual({ ok: true, outcome: "created" });
    });

    it("a merchant whose directory name is sensitive, though the key and the caller say nothing", async () => {
      const userId = await person();
      const key = `zq${crypto.randomUUID().slice(0, 8).replace(/\d/g, "x")}`;
      await client.merchant.create({ data: { key, name: "Quiet Therapy Group" } });
      try {
        expect(await write(userId, { subject: merchant(key) })).toEqual({
          ok: false,
          reason: "sensitive",
        });
      } finally {
        await client.merchant.deleteMany({ where: { key } });
      }
      expect(await rows(userId)).toEqual([]);
    });

    it("a merchant it cannot tell about: a key with no letters stores nothing", async () => {
      const userId = await person();
      for (const key of ["1234", "!!!", "--", "7"]) {
        const result = await write(userId, { subject: merchant(key) });
        expect(result.ok, key).toBe(false);
      }
      expect(await rows(userId)).toEqual([]);
    });

    it("a subject key or source that carries a number: 8 or more digits, in any script", async () => {
      const userId = await person();
      for (const key of [
        "4111111111111111",
        "shop 4111 1111 1111",
        "shop ４１１１１１１１",
        "shop ٤١١١١١١١",
      ]) {
        expect(await write(userId, { subject: merchant(key) }), key).toMatchObject({ ok: false });
      }
      expect(await write(userId, { sourceRef: "fill:4111111111111111:x" })).toEqual({
        ok: false,
        reason: "source",
      });
      expect(await rows(userId)).toEqual([]);
    });

    it("a merchant key the rest of Jane would not have made", async () => {
      const userId = await person();
      for (const key of ["Streamflix", "the-200th", "stream  flix"]) {
        expect(await write(userId, { subject: merchant(key) }), key).toEqual({
          ok: false,
          reason: "subject",
        });
      }
      expect(await rows(userId)).toEqual([]);
    });

    it("a bank that is not one of the person's own linked banks", async () => {
      const [userId, other] = [await person(), await person()];
      const theirs = await bank(other);
      for (const key of ["made-up", "4111111111111111", theirs]) {
        expect(
          await write(userId, {
            key: "bank.support_email",
            subject: { kind: "bank", key },
          }),
          key,
        ).toEqual({ ok: false, reason: "subject" });
      }
      expect(await rows(userId)).toEqual([]);
      expect(
        await write(userId, {
          key: "bank.support_email",
          subject: { kind: "bank", key: await bank(userId) },
        }),
      ).toEqual({ ok: true, outcome: "created" });
    });

    it("a sample person, a trial person and a demo-bank person: they write nothing", async () => {
      const sample = await person(`${TRIAL_ID_PREFIX}${crypto.randomUUID()}`);
      expect(await write(sample, {})).toEqual({ ok: false, reason: "sample" });

      const demo = await person();
      await client.plaidItem.create({
        data: {
          userId: demo,
          plaidItemId: `${DEMO_ITEM_PREFIX}${crypto.randomUUID()}`,
          accessTokenEncrypted: "x",
        },
      });
      expect(await write(demo, {})).toEqual({ ok: false, reason: "sample" });
      expect(await rows(sample)).toEqual([]);
      expect(await rows(demo)).toEqual([]);
    });

    it("but a statement trial person is a real person's own data, and writes", async () => {
      const statement = await person(`${STATEMENT_TRIAL_ID_PREFIX}${crypto.randomUUID()}`);
      expect(await write(statement, {})).toEqual({ ok: true, outcome: "created" });
    });
  });

  describe("the caps", () => {
    it("refuses the 201st row in an area, still replaces at the cap, and counts areas apart", async () => {
      const userId = await person();
      const asOf = new Date("2026-12-01T00:00:00Z");
      await client.recordFact.createMany({
        data: Array.from({ length: RECORD_LIMITS.rowsPerArea - 1 }, (_, i) => ({
          userId,
          area: "merchant",
          subjectKind: "merchant",
          subjectKey: `shop ${label(i)}`,
          key: "merchant.support_email",
          value: { v: "x@example.com" },
          origin: "told",
          asOf,
          confidence: 100,
        })),
      });
      const write = (subjectKey: string, key = "merchant.support_email" as const) =>
        writeRecordFact(
          userId,
          { key, subject: merchant(subjectKey), value: "y@example.com", origin: "told" },
          { client, now: NOW },
        );
      expect(await write("shop last")).toEqual({ ok: true, outcome: "created" });
      expect(await write("shop beyond")).toEqual({ ok: false, reason: "cap" });
      expect(await client.recordFact.count({ where: { userId } })).toBe(RECORD_LIMITS.rowsPerArea);
      // A row already there is replaced, not refused.
      expect(await write("shop d")).toEqual({ ok: true, outcome: "replaced" });
      // Another area has its own 200.
      expect(
        await writeRecordFact(
          userId,
          {
            key: "contact.full_name",
            subject: { kind: "self" },
            value: "Priya Raman",
            origin: "told",
          },
          { client, now: NOW },
        ),
      ).toEqual({ ok: true, outcome: "created" });
    });

    it("holds the cap when many writes arrive at once", async () => {
      const userId = await person();
      const banks: string[] = [];
      for (let i = 0; i < 12; i += 1) banks.push(await bank(userId));
      const results = await Promise.all(
        banks.map((id) =>
          writeRecordFact(
            userId,
            {
              key: "bank.support_email",
              subject: { kind: "bank", key: id },
              value: "b@example.com",
              origin: "told",
            },
            { client, now: NOW },
          ),
        ),
      );
      expect(results.every((r) => r.ok)).toBe(true);
      expect(await client.recordFact.count({ where: { userId } })).toBe(12);
    });

    it("refuses a subject key over 80 characters and takes one of 80", async () => {
      const userId = await person();
      const write = (key: string) =>
        writeRecordFact(
          userId,
          {
            key: "merchant.support_email",
            subject: merchant(key),
            value: "y@example.com",
            origin: "told",
          },
          { client, now: NOW },
        );
      expect(await write("a".repeat(RECORD_LIMITS.subjectKeyMaxChars + 1))).toEqual({
        ok: false,
        reason: "subject",
      });
      expect(await write("a".repeat(RECORD_LIMITS.subjectKeyMaxChars))).toEqual({
        ok: true,
        outcome: "created",
      });
    });
  });

  it("stores nothing, and fails, when the merchant directory cannot be read", async () => {
    const userId = await person();
    const broken = new Proxy(client, {
      get: (target, name, receiver) =>
        // The directory is read through the system client, which is built with $extends.
        name === "$extends"
          ? () => ({ merchant: { findUnique: () => Promise.reject(new Error("directory down")) } })
          : Reflect.get(target, name, receiver),
    });
    await expect(
      writeRecordFact(
        userId,
        {
          key: "merchant.account_email",
          subject: merchant("streamflix"),
          value: "priya@example.com",
          origin: "told",
        },
        { client: broken, now: NOW },
      ),
    ).rejects.toThrow("record store failed");
    expect(await rows(userId)).toEqual([]);
  });

  it("fails with a plain error that holds neither the subject nor the value", async () => {
    const userId = await person();
    const itemId = await bank(userId);
    const text = "zzdistinctive@example.com";
    // A database that fails with the kind of message Prisma writes: the arguments of the call.
    const broken = new Proxy(client, {
      get: (target, name, receiver) =>
        name === "$transaction"
          ? () =>
              Promise.reject(
                Object.assign(new Error(`Invalid create() ${text} ${itemId}`), { code: "P2002" }),
              )
          : Reflect.get(target, name, receiver),
    });
    const error = await writeRecordFact(
      userId,
      {
        key: "bank.support_email",
        subject: { kind: "bank", key: itemId },
        value: text,
        origin: "told",
      },
      { client: broken, now: NOW },
    ).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe("RecordStoreError");
    expect((error as Error).message).toBe("record store failed (P2002)");
    expect(String((error as Error).stack)).not.toContain("zzdistinctive");
  });

  describe("the audit log", () => {
    // What was handed to the audit log: the event and its metadata, nothing else about the row.
    const lines = () =>
      vi.mocked(logAudit).mock.calls.map(([, event, , metadata]) => [event, metadata]);

    it("records the key and area of a save, never the subject or the value", async () => {
      const userId = await person();
      const subject = "zzdistinctivemerchant";
      const value = "zzdistinctive@example.com";
      await writeRecordFact(
        userId,
        { key: "merchant.account_email", subject: merchant(subject), value, origin: "told" },
        { client, now: NOW },
      );
      expect(lines()).toEqual([
        ["record_fact_saved", { key: "merchant.account_email", area: "merchant" }],
      ]);
      expect(JSON.stringify(vi.mocked(logAudit).mock.calls)).not.toContain("zzdistinctive");
    });

    it("writes no entry for a refused save", async () => {
      const userId = await person();
      await writeRecordFact(
        userId,
        {
          key: "merchant.account_email",
          subject: merchant("hulu"),
          value: "not an email",
          origin: "told",
        },
        { client, now: NOW },
      );
      expect(lines()).toEqual([]);
    });

    it("saves nothing when the entry cannot be written, and the retry saves and records it", async () => {
      const userId = await person();
      vi.mocked(logAudit).mockRejectedValueOnce(new Error("audit log down"));
      const save = () =>
        writeRecordFact(
          userId,
          {
            key: "contact.full_name",
            subject: { kind: "self" },
            value: "Priya Raman",
            origin: "told",
          },
          { client, now: NOW },
        );
      await expect(save()).rejects.toThrow("record store failed");
      // Rolled back with the entry: no saved fact without its line in the audit log.
      expect(await rows(userId)).toEqual([]);
      expect(await save()).toEqual({ ok: true, outcome: "created" });
      expect(await rows(userId)).toHaveLength(1);
      // Tried twice (the first was refused by the log), each time with the key and area only.
      const entry = ["record_fact_saved", { key: "contact.full_name", area: "contact" }];
      expect(lines()).toEqual([entry, entry]);
    });

    it("writes no entry for a save refused at the cap", async () => {
      const userId = await person();
      await client.recordFact.createMany({
        data: Array.from({ length: RECORD_LIMITS.rowsPerArea }, (_, i) => ({
          userId,
          area: "merchant",
          subjectKind: "merchant",
          subjectKey: `shop ${label(i)}`,
          key: "merchant.support_email",
          value: { v: "x@example.com" },
          origin: "told",
          asOf: new Date("2026-12-01T00:00:00Z"),
          confidence: 100,
        })),
      });
      expect(
        await writeRecordFact(
          userId,
          {
            key: "merchant.support_email",
            subject: merchant("shop beyond"),
            value: "y@example.com",
            origin: "told",
          },
          { client, now: NOW },
        ),
      ).toEqual({ ok: false, reason: "cap" });
      expect(lines()).toEqual([]);
    });
  });
});
