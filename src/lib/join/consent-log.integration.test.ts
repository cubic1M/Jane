import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";
import { recordJoinConsents } from "./consent";

// A failed insert's error quotes what it was given, the phone number among it: none of that may
// reach a log, here or in whoever catches it. Runs against a real, migrated Postgres.
const url = process.env.TEST_DATABASE_URL;

vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
});

const PHONE = "+16505550142";
const DIGITS = "5550142";

describe.runIf(url)("a sign-up save that fails", () => {
  let client: PrismaClient;
  let id: string;

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    id = (await client.user.create({ data: { email: `join-log-${crypto.randomUUID()}@x.test` } }))
      .id;
  });
  afterAll(async () => {
    if (id) {
      await client.auditLog.deleteMany({ where: { actorId: id } });
      await client.analyticsEvent.deleteMany({ where: { userId: id } });
      await client.user.delete({ where: { id } });
    }
    await client.$disconnect();
  });

  it("puts the number in no log, and passes on nothing that holds it", async () => {
    const written: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void written.push(args));
    }
    // An insert the database client refuses: the address of the request is not text.
    const bad = { ip: 4 as unknown as string, userAgent: null };
    const failure = await recordJoinConsents(id, PHONE, bad, { client }).then(
      () => null,
      (error: Error) => error,
    );
    vi.restoreAllMocks();
    expect(failure).not.toBeNull();
    const passedOn = [failure!.message, failure!.stack, String(failure!.cause ?? "")].join("\n");
    expect(passedOn).not.toContain(DIGITS);
    const logged = written
      .flat()
      .map((w) => (w instanceof Error ? `${w.message}\n${w.stack}` : JSON.stringify(w)))
      .join("\n");
    expect(logged).toContain("Saving the sign-up consents failed");
    expect(logged).not.toContain(DIGITS);
    expect(await client.joinConsent.count({ where: { userId: id } })).toBe(0);
  });
});
