import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TERMS_VERSION } from "@/config/legal";
import { PrismaClient } from "@/generated/prisma/client";

// One save on /join: the consents, the Terms and their audit entries are written together or not at
// all, and counting the step is not part of it. Runs against a real, migrated Postgres.
const url = process.env.TEST_DATABASE_URL;

const down = vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  return { audit: null as string | null, analytics: false };
});

vi.mock("@/lib/audit", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...real,
    logAudit: (...args: Parameters<typeof real.logAudit>) =>
      args[1] === down.audit
        ? Promise.reject(new Error("the audit log is down"))
        : real.logAudit(...args),
  };
});
vi.mock("@/lib/analytics", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/analytics")>();
  return {
    ...real,
    track: (...args: Parameters<typeof real.track>) =>
      down.analytics ? Promise.reject(new Error("analytics are down")) : real.track(...args),
  };
});
vi.mock("@/lib/session", () => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ limitOrNull: vi.fn(async () => null), clientIp: () => null }));

import { POST } from "@/app/api/join/consent/route";
import { getCurrentUser } from "@/lib/session";
import { SHOWN_WORDING } from "./request";

describe.runIf(url)("one save on /join", () => {
  let client: PrismaClient;
  const created: string[] = [];

  // Someone as /join leaves them: signed in, the Terms not yet accepted.
  const person = async () => {
    const email = `join-whole-${crypto.randomUUID()}@x.test`;
    const { id } = await client.user.create({ data: { email } });
    created.push(id);
    vi.mocked(getCurrentUser).mockImplementation(async () => {
      const row = await client.user.findUniqueOrThrow({ where: { id } });
      return { id, email, termsVersion: row.termsVersion } as never;
    });
    return {
      id,
      save: () =>
        POST(
          new Request("https://x.test/api/join/consent", {
            method: "POST",
            body: JSON.stringify({
              phone: "6505550123",
              contact: true,
              texts: true,
              wording: SHOWN_WORDING,
              account: email,
            }),
          }),
        ),
      terms: async () => (await client.user.findUniqueOrThrow({ where: { id } })).termsVersion,
      consents: () => client.joinConsent.count({ where: { userId: id } }),
      audited: (event: string) => client.auditLog.count({ where: { actorId: id, event } }),
    };
  };

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  beforeEach(() => {
    down.audit = null;
    down.analytics = false;
  });
  afterAll(async () => {
    if (created.length > 0) {
      await client.auditLog.deleteMany({ where: { actorId: { in: created } } });
      await client.analyticsEvent.deleteMany({ where: { userId: { in: created } } });
      await client.user.deleteMany({ where: { id: { in: created } } });
    }
    await client.$disconnect();
  });

  it.each(["terms_accepted", "join_consent_given"])(
    "saves nothing at all when the %s entry can't be written",
    async (event) => {
      const me = await person();
      down.audit = event;
      await expect(me.save()).rejects.toThrow();
      expect(await me.consents()).toBe(0);
      expect(await me.terms()).toBeNull();
      expect(await me.audited("join_consent_given")).toBe(0);
      expect(await me.audited("terms_accepted")).toBe(0);
      down.audit = null;
      expect((await me.save()).status).toBe(201);
      expect(await me.consents()).toBe(2);
      expect(await me.terms()).toBe(TERMS_VERSION);
      expect(await me.audited("terms_accepted")).toBe(1);
    },
  );

  it("records the Terms once, and leaves an earlier acceptance of them alone", async () => {
    const me = await person();
    await me.save();
    const first = (await client.user.findUniqueOrThrow({ where: { id: me.id } })).termsAcceptedAt;
    await me.save();
    const after = (await client.user.findUniqueOrThrow({ where: { id: me.id } })).termsAcceptedAt;
    expect(after).toEqual(first);
    expect(await me.audited("terms_accepted")).toBe(1);
  });

  it("answers as saved when only the count of the step fails", async () => {
    const me = await person();
    down.analytics = true;
    expect((await me.save()).status).toBe(201);
    expect(await me.consents()).toBe(2);
    expect(await me.terms()).toBe(TERMS_VERSION);
  });
});
