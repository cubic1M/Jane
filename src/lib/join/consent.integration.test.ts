import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { JOIN_BOXES, JOIN_CONSENT_VERSION } from "@/config/join";
import { PrismaClient } from "@/generated/prisma/client";
import { joinStatus, recordJoinConsents } from "./consent";

// Runs against a real, migrated Postgres (see src/detection/engine.integration.test.ts).
const url = process.env.TEST_DATABASE_URL;

const PHONE = "+16505550142";
const FROM = { ip: "203.0.113.9", userAgent: "Phone" };

// The audit log and analytics are written with the app's own client.
vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
});

describe.runIf(url)("the sign-up page's consents", () => {
  let client: PrismaClient;
  const created: string[] = [];
  const person = async (id?: string) => {
    const user = await client.user.create({
      data: { id, email: `join-${crypto.randomUUID()}@example.com` },
    });
    created.push(user.id);
    return user.id;
  };
  const bank = (userId: string, plaidItemId: string, status = "active") =>
    client.plaidItem.create({
      data: { userId, plaidItemId, status, accessTokenEncrypted: "test" },
    });

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.auditLog.deleteMany({ where: { actorId: { in: created } } });
    await client.analyticsEvent.deleteMany({ where: { userId: { in: created } } });
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
  });

  it("keeps each box with the words shown, their version and the time", async () => {
    const id = await person();
    const now = new Date("2026-12-03T17:04:05.678Z");
    await recordJoinConsents(id, PHONE, FROM, { client, now });
    const rows = await client.joinConsent.findMany({
      where: { userId: id },
      orderBy: { kind: "asc" },
    });
    expect(rows).toMatchObject([
      { kind: "contact", phone: null, shownText: JOIN_BOXES.contact },
      { kind: "texts", phone: PHONE, shownText: JOIN_BOXES.texts },
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({
        textVersion: JOIN_CONSENT_VERSION,
        grantedAt: now,
        revokedAt: null,
        ...FROM,
      });
    }
  });

  it("audits each box and counts the step, with the number in neither and in no log line", async () => {
    const id = await person();
    const written: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void written.push(args));
    }
    await recordJoinConsents(id, PHONE, FROM, { client });
    const audit = await client.auditLog.findMany({
      where: { actorId: id, event: "join_consent_given" },
    });
    expect(audit.map((a) => (a.metadata as { box: string }).box).sort()).toEqual([
      "contact",
      "texts",
    ]);
    const events = await client.analyticsEvent.findMany({ where: { userId: id } });
    expect(events.map((e) => [e.name, e.properties])).toEqual([
      ["join_consents_given", { version: JOIN_CONSENT_VERSION }],
    ]);
    expect(JSON.stringify([audit, events, written])).not.toContain("5550142");
  });

  it("ends the earlier pair when the boxes are ticked again with a new number", async () => {
    const id = await person();
    await recordJoinConsents(id, PHONE, FROM, { client });
    await recordJoinConsents(id, "+16505550177", FROM, { client });
    const standing = await client.joinConsent.findMany({ where: { userId: id, revokedAt: null } });
    expect(standing).toHaveLength(2);
    expect(standing.find((r) => r.kind === "texts")?.phone).toBe("+16505550177");
    expect(await client.joinConsent.count({ where: { userId: id } })).toBe(4);
    const ended = await client.joinConsent.findMany({
      where: { userId: id, revokedAt: { not: null } },
    });
    expect(ended.map((r) => r.phone).sort()).toEqual([PHONE, null].sort());
    expect((await joinStatus(id, { client })).phone).toBe("+16505550177");
  });

  it("gives the number back to its owner only, and only while the consent stands", async () => {
    const [owner, other] = [await person(), await person()];
    await recordJoinConsents(owner, PHONE, FROM, { client });
    expect((await joinStatus(owner, { client })).phone).toBe(PHONE);
    expect((await joinStatus(other, { client })).phone).toBeNull();
    await client.joinConsent.updateMany({
      where: { userId: owner },
      data: { revokedAt: new Date() },
    });
    expect((await joinStatus(owner, { client })).phone).toBeNull();
  });

  it("is one person's own: another's yes changes nothing of theirs", async () => {
    const [mine, theirs] = [await person(), await person()];
    await recordJoinConsents(theirs, PHONE, FROM, { client });
    await bank(theirs, `real-${theirs}`);
    expect(await joinStatus(mine, { client })).toEqual({
      consented: false,
      phone: null,
      bankLinked: false,
    });
    await recordJoinConsents(mine, PHONE, FROM, { client });
    expect(await client.joinConsent.count({ where: { userId: theirs, revokedAt: null } })).toBe(2);
  });

  it("is not consented with a box revoked, or agreed to in earlier words", async () => {
    const id = await person();
    await recordJoinConsents(id, PHONE, FROM, { client });
    expect((await joinStatus(id, { client })).consented).toBe(true);
    await client.joinConsent.updateMany({
      where: { userId: id, kind: "texts" },
      data: { revokedAt: new Date() },
    });
    expect((await joinStatus(id, { client })).consented).toBe(false);
    await recordJoinConsents(id, PHONE, FROM, { client });
    await client.joinConsent.updateMany({
      where: { userId: id, kind: "contact", revokedAt: null },
      data: { shownText: "Earlier words." },
    });
    expect((await joinStatus(id, { client })).consented).toBe(false);
  });

  it("counts a real bank as linked, not the demo one or one a fuller link replaced", async () => {
    const id = await person();
    await bank(id, `demo-${id}`);
    await bank(id, `old-${id}`, "replaced");
    expect((await joinStatus(id, { client })).bankLinked).toBe(false);
    await bank(id, `real-${id}`, "login_required");
    expect((await joinStatus(id, { client })).bankLinked).toBe(true);
  });

  it("keeps sample people out of analytics", async () => {
    const id = await person(`trial_join${Date.now()}`);
    await recordJoinConsents(id, PHONE, FROM, { client });
    expect(await client.analyticsEvent.count({ where: { userId: id } })).toBe(0);
  });
});
