import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import { deleteAllData } from "@/lib/account-deletion";
import { exportUserData } from "@/lib/data-export";
import { scopedFor } from "@/lib/db-scoped";

// The join_consents table (the texting sign-up): the person's scoped client sees only their own
// rows, the download holds them, and the rows go with the person. The sign-up page writes it
// (src/lib/join/consent.ts recordJoinConsents).

const url = process.env.TEST_DATABASE_URL;

const row = (userId: string, over: Record<string, unknown> = {}) => ({
  userId,
  kind: "texts",
  phone: "+16505550123",
  shownText: "I agree to get text messages.",
  textVersion: "test",
  ...over,
});

describe.runIf(url)("join_consents", () => {
  let client: PrismaClient;
  const created: string[] = [];
  const person = async () => {
    const user = await client.user.create({
      data: { email: `join-consents-table-${crypto.randomUUID()}@example.com` },
    });
    created.push(user.id);
    return user.id;
  };

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
  });

  it("shows a person only their own rows through the scoped client", async () => {
    const a = await person();
    const b = await person();
    await client.joinConsent.create({ data: row(a) });
    await client.joinConsent.create({ data: row(b) });
    const mine = await scopedFor(a, client).joinConsents.findMany();
    expect(mine.map((r) => r.userId)).toEqual([a]);
  });

  it("writes through a person's transaction under their own id", async () => {
    const a = await person();
    const b = await person();
    await scopedFor(a, client).transaction((tx) => tx.joinConsents.create({ data: row(b) }));
    expect(await client.joinConsent.count({ where: { userId: b } })).toBe(0);
    expect(await client.joinConsent.count({ where: { userId: a } })).toBe(1);
  });

  it("is in the download of its own person and nobody else's", async () => {
    const mine = await person();
    const other = await person();
    await client.joinConsent.create({ data: row(mine, { phone: "+16505550111" }) });
    await client.joinConsent.create({ data: row(other, { phone: "+16505550999" }) });
    const file = await exportUserData(mine, { client });
    expect(file.everythingElse.joinConsents).toEqual([
      expect.objectContaining({ kind: "texts", phone: "+16505550111" }),
    ]);
    expect(JSON.stringify(file)).not.toContain("+16505550999");
  });

  it("goes with the person when the account is deleted", async () => {
    const id = await person();
    await client.joinConsent.create({ data: row(id) });
    await client.joinConsent.create({ data: row(id, { kind: "contact", phone: null }) });
    await deleteAllData(id, { client });
    expect(await client.user.count({ where: { id } })).toBe(0);
    expect(await client.joinConsent.count({ where: { userId: id } })).toBe(0);
  });
});
