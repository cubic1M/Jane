import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

// The server actions use the app's own client (src/lib/db.ts, DATABASE_URL): point it at the test
// database before anything loads it, so the fixtures and the actions share one database.
const session = vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  return { id: "" };
});
// Signed out: the real requireUser redirects (which throws); a signed-in person is the one set here.
vi.mock("@/lib/session", () => ({
  requireUser: vi.fn(async () => {
    if (!session.id) throw new Error("NEXT_REDIRECT");
    return { id: session.id };
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/rescan-after-answer", () => ({ rescanAfterAnswer: vi.fn(async () => undefined) }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/lib/log", () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/record/forget", async (original) => {
  const real = await original<typeof import("@/lib/record/forget")>();
  return { ...real, forgetRecordFacts: vi.fn(real.forgetRecordFacts) };
});

import { revalidatePath } from "next/cache";
import { forgetAllMemory } from "@/app/settings/memory/actions";
import { forgetRecordFactAction, saveContactFact } from "@/app/settings/memory/record-actions";
import { TRIAL_ID_PREFIX } from "@/config/trial";
import { form } from "@/lib/__fixtures__/form";
import { logAudit } from "@/lib/audit";
import { log } from "@/lib/log";
import { forgetRecordFacts } from "@/lib/record/forget";
import { RecordStoreError, writeRecordFact } from "@/lib/record/store";

// What Jane knows, for the names and emails kept to fill things in: the two actions behind it, run
// against a real database as the signed-in person: saving the person's own name and email, forgetting
// one fact by its row's id, the sentence when it fails, a stranger's id and a made-up one, and
// "Delete all memory" clearing the table.

const url = process.env.TEST_DATABASE_URL;

describe.runIf(url)("What Jane knows: names and emails kept to fill things in", () => {
  let client: PrismaClient;
  const made: string[] = [];

  async function person(id?: string) {
    const user = await client.user.create({
      data: { ...(id ? { id } : {}), email: `record-page-${crypto.randomUUID()}@example.com` },
    });
    made.push(user.id);
    session.id = user.id;
    return user.id;
  }
  const rows = (userId: string) => client.recordFact.findMany({ where: { userId } });
  const save = (fact: string, value: string) => saveContactFact(null, form({ fact, value }));

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });
  beforeEach(() => {
    vi.mocked(logAudit).mockReset();
    vi.mocked(log.error).mockReset();
    vi.mocked(revalidatePath).mockReset();
    session.id = "";
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: made } } });
    await client.$disconnect();
  });

  it("is for a signed-in person only: signed out, nothing is read, saved or deleted", async () => {
    const owner = await person();
    await save("name", "Priya Raman");
    const [row] = await rows(owner);
    session.id = "";
    await expect(save("name", "Someone Else")).rejects.toThrow("NEXT_REDIRECT");
    await expect(forgetRecordFactAction(null, form({ factId: row.id }))).rejects.toThrow(
      "NEXT_REDIRECT",
    );
    expect(await rows(owner)).toHaveLength(1);
    expect((await rows(owner))[0].value).toEqual({ v: "Priya Raman" });
  });

  it("saves the person's own name and email as told, replacing in place", async () => {
    const id = await person();
    expect(await save("name", "  Priya   Raman ")).toEqual({
      ok: true,
      message: "Saved.",
      fact: "name",
    });
    expect(await save("email", "Priya@Example.com")).toMatchObject({ ok: true, fact: "email" });
    expect(await save("name", "Priya R. Raman")).toMatchObject({ ok: true });
    const stored = await rows(id);
    expect(
      stored.map((r) => [r.key, r.origin, r.value, r.subjectKind, r.subjectKey]).sort(),
    ).toEqual([
      ["contact.email", "told", { v: "priya@example.com" }, "self", ""],
      ["contact.full_name", "told", { v: "Priya R. Raman" }, "self", ""],
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/settings/memory");
    // The audit log learns the key and the area, never the value.
    const audit = JSON.stringify(vi.mocked(logAudit).mock.calls);
    expect(audit).toContain("record_fact_saved");
    expect(audit).not.toContain("Priya");
    expect(audit).not.toContain("example.com");
  });

  it("says in a plain sentence why a value was not taken, and stores nothing", async () => {
    const id = await person();
    expect(await save("name", "Priya 4111 1111 1111 1111")).toEqual({
      ok: false,
      message: "Leave out long numbers. Jane doesn't keep them.",
      fact: "name",
    });
    expect(await save("name", "P")).toMatchObject({
      ok: false,
      message:
        "Use letters, spaces and . ' - , · only, with at least two letters, like Priya Raman.",
    });
    // An ordinary address with digits in it is fine; a card number in the box says why it is not.
    expect(await save("email", "user12345678@school.edu")).toMatchObject({ ok: true });
    expect(await save("email", "4111 1111 1111 1111")).toMatchObject({
      message: "Leave out long numbers. Jane doesn't keep them.",
    });
    expect(await save("email", "a@b.com?cc=x@y.com")).toMatchObject({
      ok: false,
      message: "Enter one email address, like priya@example.com.",
    });
    // Only those two facts can be typed in here: any other fact name is refused.
    expect(await save("merchant.account_email", "a@b.com")).toMatchObject({ ok: false });
    // Only the ordinary address was kept.
    expect((await rows(id)).map((r) => r.key)).toEqual(["contact.email"]);
  });

  it("forgets one fact by its row's id, and no other", async () => {
    const id = await person();
    await save("name", "Priya Raman");
    await save("email", "priya@example.com");
    const name = (await rows(id)).find((r) => r.key === "contact.full_name")!;
    expect(await forgetRecordFactAction(null, form({ factId: name.id }))).toEqual({
      ok: true,
      message: "Forgotten.",
    });
    expect((await rows(id)).map((r) => r.key)).toEqual(["contact.email"]);
    const audit = JSON.stringify(vi.mocked(logAudit).mock.calls);
    expect(audit).toContain("record_fact_forgotten");
    expect(audit).not.toContain("Priya");
  });

  it("two tabs forgetting the same fact: one says Forgotten, the other says already gone, never 'wasn't forgotten'", async () => {
    const id = await person();
    await save("name", "Priya Raman");
    const [row] = await rows(id);
    vi.mocked(revalidatePath).mockClear();
    const both = await Promise.all([
      forgetRecordFactAction(null, form({ factId: row.id })),
      forgetRecordFactAction(null, form({ factId: row.id })),
    ]);
    expect(both.map((r) => r.message).sort()).toEqual(["Forgotten.", "That is already gone."]);
    expect(await rows(id)).toEqual([]);
    // The tab that was told it is gone gets a fresh page too.
    expect(vi.mocked(revalidatePath).mock.calls.length).toBe(2);
  });

  it("forgetting a fact removes a copy of the account's value for it too, with one audit entry", async () => {
    const id = await person();
    for (const origin of ["account", "told"] as const) {
      await writeRecordFact(
        id,
        { key: "contact.full_name", subject: { kind: "self" }, value: "Priya Raman", origin },
        { client },
      );
    }
    expect(await rows(id)).toHaveLength(2);
    vi.mocked(logAudit).mockClear();
    const [shown] = await rows(id);
    expect((await forgetRecordFactAction(null, form({ factId: shown.id }))).ok).toBe(true);
    expect(await rows(id)).toEqual([]);
    expect(
      vi.mocked(logAudit).mock.calls.filter((c) => c[1] === "record_fact_forgotten"),
    ).toHaveLength(1);
  });

  it("forgets a merchant's and a bank's fact by their ids", async () => {
    const id = await person();
    const bank = await client.plaidItem.create({
      data: { userId: id, plaidItemId: `item-${crypto.randomUUID()}`, accessTokenEncrypted: "x" },
    });
    const w = (
      key: string,
      subject: Parameters<typeof writeRecordFact>[1]["subject"],
      value: string,
    ) => writeRecordFact(id, { key, subject, value, origin: "told" }, { client });
    expect(
      await w("merchant.account_email", { kind: "merchant", key: "streamflix" }, "p@example.com"),
    ).toMatchObject({ ok: true });
    expect(
      await w("bank.support_email", { kind: "bank", key: bank.id }, "help@bank.example"),
    ).toMatchObject({ ok: true });
    for (const row of await rows(id)) {
      expect((await forgetRecordFactAction(null, form({ factId: row.id }))).ok).toBe(true);
    }
    expect(await rows(id)).toEqual([]);
  });

  it("another person's fact id and a made-up id forget nothing", async () => {
    const victim = await person();
    await save("email", "victim@example.com");
    const [theirs] = await rows(victim);
    const attacker = await person();
    await save("name", "Mallory Test");
    for (const factId of [theirs.id, "made-up-id", "", "x".repeat(500)]) {
      expect(await forgetRecordFactAction(null, form({ factId }))).toEqual({
        ok: false,
        message: "That is already gone.",
      });
    }
    expect(await rows(victim)).toHaveLength(1);
    expect(await rows(attacker)).toHaveLength(1);
    // And what the attacker saves lands on the attacker only.
    expect((await rows(victim))[0].value).toEqual({ v: "victim@example.com" });
  });

  it("when a forget fails, says so in a plain sentence, keeps the row and logs no value", async () => {
    const id = await person();
    await save("email", "priya@example.com");
    const [row] = await rows(id);
    vi.mocked(revalidatePath).mockClear();
    vi.mocked(forgetRecordFacts).mockRejectedValueOnce(new RecordStoreError({ code: "P2034" }));
    expect(await forgetRecordFactAction(null, form({ factId: row.id }))).toEqual({
      ok: false,
      message: "That wasn't forgotten. Try again.",
    });
    expect(await rows(id)).toHaveLength(1);
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(log.error).mock.calls)).toContain("P2034");
    expect(JSON.stringify(vi.mocked(log.error).mock.calls)).not.toContain("priya");
    // The retry works.
    expect((await forgetRecordFactAction(null, form({ factId: row.id }))).ok).toBe(true);
    expect(await rows(id)).toEqual([]);
  });

  it("a sample person sees sample values and writes and forgets nothing", async () => {
    const id = await person(`${TRIAL_ID_PREFIX}${crypto.randomUUID().replaceAll("-", "")}`);
    const said = "This is sample data, so nothing is saved.";
    expect(await save("name", "Priya Raman")).toEqual({ ok: false, message: said, fact: "name" });
    expect(await forgetRecordFactAction(null, form({ factId: "anything" }))).toEqual({
      ok: false,
      message: said,
    });
    expect(await rows(id)).toEqual([]);
  });

  it("stops a flood of changes at the rate limit", async () => {
    const id = await person();
    let stopped = 0;
    for (let i = 0; i < 40; i += 1) {
      const state = await save("name", i % 2 ? "Priya Raman" : "Priya Rao");
      if (!state?.ok && state?.message.startsWith("That's a lot")) stopped += 1;
    }
    expect(stopped).toBeGreaterThanOrEqual(10);
    expect(await rows(id)).toHaveLength(1);
  });

  it("Delete all memory clears every row of the record: about the person, a company and a bank", async () => {
    const id = await person();
    const bank = await client.plaidItem.create({
      data: { userId: id, plaidItemId: `item-${crypto.randomUUID()}`, accessTokenEncrypted: "x" },
    });
    await save("name", "Priya Raman");
    await writeRecordFact(
      id,
      {
        key: "merchant.account_email",
        subject: { kind: "merchant", key: "streamflix" },
        value: "p@example.com",
        origin: "told",
      },
      { client },
    );
    await writeRecordFact(
      id,
      {
        key: "bank.support_email",
        subject: { kind: "bank", key: bank.id },
        value: "help@bank.example",
        origin: "account",
      },
      { client },
    );
    expect(await rows(id)).toHaveLength(3);
    expect(await forgetAllMemory(null, form({ confirm: "yes" }))).toEqual({
      ok: true,
      message: "All of it is deleted.",
    });
    expect(await rows(id)).toEqual([]);
  });

  it("when Delete all memory fails part-way, says what is still there", async () => {
    const id = await person();
    await save("name", "Priya Raman");
    await save("email", "priya@example.com");
    vi.mocked(forgetRecordFacts).mockRejectedValueOnce(new RecordStoreError({ code: "P2034" }));
    const state = await forgetAllMemory(null, form({ confirm: "yes" }));
    expect(state?.ok).toBe(false);
    expect(state?.message).toBe(
      "Not everything was deleted. Still there: 2 names and emails Jane keeps. Try again.",
    );
    expect(await rows(id)).toHaveLength(2);
    // Try again: nothing is left, and now it says so.
    expect((await forgetAllMemory(null, form({ confirm: "yes" }))).ok).toBe(true);
    expect(await rows(id)).toEqual([]);
  });
});
