import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { TERMS_VERSION } from "@/config/legal";
import { PrismaClient } from "@/generated/prisma/client";

// A new person from /join has not accepted the Terms. The Plaid routes refuse them until the two
// boxes are saved, which records the Terms: the real routes, over a real, migrated Postgres.

const url = process.env.TEST_DATABASE_URL;

vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
});
vi.mock("@/lib/session", () => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ limitOrNull: vi.fn(async () => null), clientIp: () => null }));
vi.mock("@/lib/ops-switches", () => ({ freshSwitches: vi.fn() }));
vi.mock("@/lib/plaid/client", async (actual) => ({
  ...(await actual<typeof import("@/lib/plaid/client")>()),
  plaidEnabled: () => false,
}));

import { POST as consent } from "@/app/api/join/consent/route";
import { POST as exchange } from "@/app/api/plaid/exchange/route";
import { POST as linkToken } from "@/app/api/plaid/link-token/route";
import { getCurrentUser } from "@/lib/session";
import { SHOWN_WORDING } from "./request";

const post = (body: object) =>
  new Request("https://x.test/api", { method: "POST", body: JSON.stringify(body) });

describe.runIf(url)("the Terms before the bank link, from /join", () => {
  let client: PrismaClient;
  let id: string;
  const row = () => client.user.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    id = (await client.user.create({ data: { email: `join-terms-${crypto.randomUUID()}@x.test` } }))
      .id;
    // As the app reads the signed-in person: from their row, every request.
    vi.mocked(getCurrentUser).mockImplementation(async () => {
      const { email, termsVersion } = await row();
      return { id, email, termsVersion } as never;
    });
  });
  afterAll(async () => {
    // Only this test's own rows. If the user was never made, a filter on `id` is no filter at all.
    if (id) {
      await client.auditLog.deleteMany({ where: { actorId: id } });
      await client.analyticsEvent.deleteMany({ where: { userId: id } });
      await client.user.delete({ where: { id } });
    }
    await client.$disconnect();
  });

  it("refuses the bank link, then records the Terms with the boxes and lets it start", async () => {
    vi.mocked(getCurrentUser).mockClear();
    expect((await linkToken(post({}))).status).toBe(403);
    expect((await exchange(post({}))).status).toBe(403);

    const refused = await consent(
      post({ phone: "6505550123", contact: true, texts: false, wording: SHOWN_WORDING }),
    );
    expect(refused.status).toBe(400);
    expect((await row()).termsVersion).toBeNull();

    const saved = await consent(
      post({
        phone: "6505550123",
        contact: true,
        texts: true,
        wording: SHOWN_WORDING,
        account: (await row()).email,
      }),
    );
    expect(saved.status).toBe(201);
    const after = await row();
    expect(after.termsVersion).toBe(TERMS_VERSION);
    expect(after.termsAcceptedAt).toBeInstanceOf(Date);
    const audit = await client.auditLog.findFirst({
      where: { actorId: id, event: "terms_accepted" },
    });
    expect(audit?.metadata).toMatchObject({ version: TERMS_VERSION, via: "join" });

    // Past the Terms now: Plaid being off here is the only thing in the way.
    expect((await linkToken(post({}))).status).toBe(503);
  });
});
