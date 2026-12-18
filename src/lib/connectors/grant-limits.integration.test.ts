import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// An AI grant's own limits are whole numbers a Postgres integer holds: one above is refused as a
// bad grant, not by an insert that fails. And the grant's audit row keeps the version of the words
// the person was shown.

vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});
const locks = vi.hoisted(() => ({ core: undefined as unknown }));
vi.mock("@/config/real-money", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/real-money")>()),
  get PERMISSION_CORE() {
    return locks.core;
  },
}));

import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { db } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import { removePeople, samplePerson } from "./__fixtures__/people";
import { connectionsView, grantAccess, type GrantTerms } from "./consent";
import { useConnectorsForTests } from "./registry";

const url = process.env.TEST_DATABASE_URL;
const system = () => systemDb("Test: reads the grants that were written", db);
const DAY = 24 * 60 * 60 * 1000;
// The most a Postgres integer holds.
const INT_MAX = 2_147_483_647;
// Test only: the grant screen's words are Cameron's (step 307).
const WORDS = { version: "test-7", text: "TEST ONLY: stand-in for the grant screen's words." };

describe.runIf(url)("an AI grant's limits", () => {
  const people: string[] = [];
  const terms = (over: Partial<GrantTerms> = {}): GrantTerms => ({
    grantee: "claude.ai",
    scopes: ["move_own_money"],
    maxMoveCents: null,
    maxDayCents: null,
    maxMovesPerDay: null,
    expiresAt: new Date(Date.now() + 30 * DAY),
    ...over,
  });

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 2).toString("base64")));
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    vi.stubEnv("CONNECTORS_KILLED", "");
    locks.core = { production: false, local: true };
    useConnectorsForTests([]);
  });
  afterEach(() => useConnectorsForTests(null));

  it("above what the column holds are a bad grant, and nothing is written", async () => {
    const userId = await samplePerson(db);
    people.push(userId);
    for (const limit of ["maxMoveCents", "maxDayCents", "maxMovesPerDay"] as const) {
      for (const tooMuch of [INT_MAX + 1, 3_000_000_000, Number.MAX_SAFE_INTEGER]) {
        await expect(grantAccess(userId, terms({ [limit]: tooMuch }), WORDS)).rejects.toMatchObject(
          { name: "ConsentError", reason: "bad_grant" },
        );
      }
    }
    expect(await system().connectorConsent.count({ where: { userId } })).toBe(0);
  });

  it("at the most it holds are kept, and still only narrow the caps", async () => {
    const userId = await samplePerson(db);
    people.push(userId);
    const id = await grantAccess(
      userId,
      terms({ maxMoveCents: INT_MAX, maxDayCents: INT_MAX, maxMovesPerDay: INT_MAX }),
      WORDS,
    );
    expect(await system().connectorConsent.findUniqueOrThrow({ where: { id } })).toMatchObject({
      maxMoveCents: INT_MAX,
      maxDayCents: INT_MAX,
      maxMovesPerDay: INT_MAX,
    });
    const [shown] = (await connectionsView(userId)).grants;
    // What the page says it may really do is the pipeline's own caps, not the huge limits.
    expect(shown?.limits.perMoveCents).toBeLessThan(INT_MAX);
    expect(shown?.limits.perDayCents).toBeLessThan(INT_MAX);
    expect(shown?.limits.movesPerDay).toBeLessThan(INT_MAX);
  });

  it("go on the audit log with the version of the words shown", async () => {
    const userId = await samplePerson(db);
    people.push(userId);
    await grantAccess(userId, terms({ grantee: "chatgpt.com" }), WORDS);
    const rows = await system().auditLog.findMany({
      where: { targetId: userId, event: "connector_consent_granted" },
      select: { metadata: true },
    });
    expect(rows.map((one) => one.metadata)).toEqual([
      expect.objectContaining({
        kind: "grant",
        grantee: "chatgpt.com",
        scopes: "move_own_money",
        text_version: WORDS.version,
      }),
    ]);
  });
});
