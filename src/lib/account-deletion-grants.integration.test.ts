import type { PlaidApi } from "plaid";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The permission core's rows and the person's own two buttons (spec step 309): Download my data
// lists their consents, an AI's grants and their moves, never a token, a secret or its encrypted
// form; Delete all my data takes every one of them, grants included, and the queued move's job.
// Kept apart from account-deletion.integration.test.ts, which mocks the audit log.

vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});
const locks = vi.hoisted(() => ({ core: { production: false, local: true } as unknown }));
vi.mock("@/config/real-money", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/real-money")>()),
  get PERMISSION_CORE() {
    return locks.core;
  },
}));

import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { deleteAllData } from "@/lib/account-deletion";
import { fakeSandbox } from "@/lib/connectors/__fixtures__/connectors";
import { grantAccess, grantConsent } from "@/lib/connectors/consent";
import { answerAction, planAction } from "@/lib/connectors/pipeline";
import { useConnectorsForTests } from "@/lib/connectors/registry";
import { encrypt } from "@/lib/crypto";
import { exportUserData } from "@/lib/data-export";
import { db } from "@/lib/db";
import { systemDb } from "@/lib/system-db";

const url = process.env.TEST_DATABASE_URL;
const system = () => systemDb("Test: what deleting and exporting leave of the permission core", db);
const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date(Date.now() - 2 * DAY);
const WORDS = { version: "test-1", text: "TEST ONLY: stand-in for the grant screen's words." };
// What an old connection's partner token would have been: never in the export, plain or sealed.
const SECRET = "partner-token-7c4e-never-exported";
const NAMES_A_SECRET = /token|secret|password|encrypted|hash|credential|api_?key/i;

describe.runIf(url)("a person's permissions, in their export and gone with their account", () => {
  const made: string[] = [];

  // A sample person whose demo bank's token is sealed like a real one, so deleting the account
  // removes it the ordinary way (a demo bank has nothing at Plaid to remove).
  async function person() {
    const suffix = crypto.randomUUID();
    const user = await system().user.create({
      data: { email: `grants-${suffix}@example.com` },
    });
    made.push(user.id);
    await system().plaidItem.create({
      data: {
        userId: user.id,
        plaidItemId: `demo-${suffix}`,
        accessTokenEncrypted: encrypt(`demo:${suffix}`),
      },
    });
    return user.id;
  }

  // Their consent to the sandbox, an AI's grant with a move it proposed, a move of their own said
  // yes to (so its job is queued), and an old connection's sealed token.
  async function withPermissions() {
    const userId = await person();
    await grantConsent(userId, "fake_sandbox", ["move_own_money"], { now: T0 });
    const grant = await grantAccess(
      userId,
      {
        grantee: "claude.ai",
        scopes: ["move_own_money"],
        maxMoveCents: 5000,
        maxDayCents: 10_000,
        maxMovesPerDay: 2,
        expiresAt: new Date(T0.getTime() + 30 * DAY),
      },
      WORDS,
      { now: T0 },
    );
    const proposed = await planAction(
      userId,
      "fake_sandbox",
      { to: "Savings", amountCents: 2500 },
      { idempotencyKey: crypto.randomUUID(), now: T0, grant: { id: grant, grantee: "claude.ai" } },
    );
    const own = await planAction(
      userId,
      "fake_sandbox",
      { to: "Savings", amountCents: 8412 },
      { idempotencyKey: crypto.randomUUID(), now: T0 },
    );
    await answerAction(
      userId,
      own.id,
      { yes: true, amountCents: own.amountCents, fingerprint: own.fingerprint },
      { now: T0 },
    );
    const sealed = encrypt(SECRET);
    await system().connectorCredential.create({
      data: { userId, connectorId: "fake_sandbox", secretEncrypted: sealed },
    });
    return { userId, grant, proposed: proposed.id, own: own.id, sealed };
  }

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 5).toString("base64")));
  afterAll(async () => {
    await system().user.deleteMany({ where: { id: { in: made } } });
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    useConnectorsForTests([fakeSandbox().connector]);
  });
  afterEach(() => useConnectorsForTests(null));

  it("lists their consents, grants and moves in their export, and never a token or its sealed form", async () => {
    const { userId, grant, proposed, own, sealed } = await withPermissions();
    const exported = await exportUserData(userId, { client: db });
    // The tables not written out by hand, each under its own name (src/lib/data-export-rest.ts).
    const tables = exported.everythingElse as Record<string, Record<string, unknown>[]>;
    const consents = tables.connectorConsents ?? [];
    const moves = tables.connectorActions ?? [];
    expect(consents.map((c) => c.kind).sort()).toEqual(["connector", "grant"]);
    expect(consents.find((c) => c.id === grant)).toMatchObject({
      grantee: "claude.ai",
      maxMoveCents: 5000,
      maxDayCents: 10_000,
      maxMovesPerDay: 2,
      shownText: WORDS.text,
    });
    expect(moves.map((m) => m.id).sort()).toEqual([own, proposed].sort());
    expect(moves.find((m) => m.id === proposed)).toMatchObject({ grantId: grant });
    // An old connection's row is theirs too, without what it sealed.
    const credentials = tables.connectorCredentials ?? [];
    expect(credentials).toHaveLength(1);
    for (const row of [...consents, ...moves, ...credentials]) {
      expect(Object.keys(row).filter((key) => NAMES_A_SECRET.test(key))).toEqual([]);
    }
    const file = JSON.stringify(exported);
    expect(file).not.toContain(SECRET);
    expect(file).not.toContain(sealed);
  });

  it("takes every consent, grant, move and queued move with the account", async () => {
    const { userId, grant } = await withPermissions();
    const jobs = () =>
      system().job.count({
        where: { kind: "account_move", payload: { path: ["userId"], equals: userId } },
      });
    expect(await jobs()).toBe(1);
    await deleteAllData(userId, { client: db, api: {} as PlaidApi });
    expect(await system().user.count({ where: { id: userId } })).toBe(0);
    expect(await system().connectorConsent.count({ where: { userId } })).toBe(0);
    expect(await system().connectorConsent.count({ where: { id: grant } })).toBe(0);
    expect(await system().connectorAction.count({ where: { userId } })).toBe(0);
    expect(await system().connectorCredential.count({ where: { userId } })).toBe(0);
    expect(await jobs()).toBe(0);
  });
});
