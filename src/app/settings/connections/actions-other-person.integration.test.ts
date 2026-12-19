import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The settings page's own actions, as one signed-in person aiming at another's rows: the other
// person's move id, grant id and adapter in the form, with their user id added under the names a
// careless action would read. Each action is for the signed-in person and nobody else; the same
// form, sent by the person it belongs to, works.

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
const session = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/lib/session", () => ({
  requireUser: vi.fn(async () => ({ id: session.userId })),
  getCurrentUser: vi.fn(async () => ({ id: session.userId })),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { fakeSandbox } from "@/lib/connectors/__fixtures__/connectors";
import { removePeople, samplePerson } from "@/lib/connectors/__fixtures__/people";
import { consentCovers, grantAccess, grantConsent, liveGrant } from "@/lib/connectors/consent";
import { planAction } from "@/lib/connectors/pipeline";
import { connectorById, useConnectorsForTests } from "@/lib/connectors/registry";
import { db } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import {
  answerConnectorAction,
  cancelConnectorAction,
  revokeAccess,
  revokeConnector,
} from "./actions";

const url = process.env.TEST_DATABASE_URL;
const system = () => systemDb("Test: reads what the page's actions left", db);
const DAY = 24 * 60 * 60 * 1000;
// Test only: the grant screen's words are Cameron's (step 307).
const WORDS = { version: "test-1", text: "TEST ONLY: stand-in for the grant screen's words." };

describe.runIf(url)("the settings page's actions, aimed at another person", () => {
  const people: string[] = [];
  const statusOf = async (id: string) =>
    (await system().connectorAction.findUniqueOrThrow({ where: { id } })).status;
  const covered = (userId: string) => consentCovers(userId, connectorById("fake_sandbox")!);

  async function sample() {
    const id = await samplePerson(db);
    people.push(id);
    await grantConsent(id, "fake_sandbox", ["move_own_money"]);
    return id;
  }
  // The form with the other person's ids under every name an action might read.
  const form = (fields: Record<string, string | number>, victim: string) => {
    const data = new FormData();
    for (const [name, value] of Object.entries({ ...fields, userId: victim, user_id: victim })) {
      data.append(name, String(value));
    }
    return data;
  };

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 6).toString("base64")));
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    vi.stubEnv("CONNECTORS_KILLED", "");
    locks.core = { production: false, local: true };
    useConnectorsForTests([fakeSandbox().connector]);
  });
  afterEach(() => useConnectorsForTests(null));

  it("a yes, a cancel and both revokes leave the other person's rows as they were", async () => {
    const [victim, attacker] = [await sample(), await sample()];
    const planned = await planAction(
      victim,
      "fake_sandbox",
      { to: "Savings", amountCents: 8412 },
      { idempotencyKey: crypto.randomUUID() },
    );
    const theirGrant = await grantAccess(
      victim,
      {
        grantee: "claude.ai",
        scopes: ["move_own_money"],
        maxMoveCents: null,
        maxDayCents: null,
        maxMovesPerDay: null,
        expiresAt: new Date(Date.now() + 30 * DAY),
      },
      WORDS,
    );
    const theYes = {
      actionId: planned.id,
      answer: "yes",
      amountCents: planned.amountCents,
      fingerprint: planned.fingerprint,
    };

    session.userId = attacker;
    await answerConnectorAction(form(theYes, victim));
    expect(await statusOf(planned.id)).toBe("awaiting_yes");
    await answerConnectorAction(form({ actionId: planned.id, answer: "no" }, victim));
    expect(await statusOf(planned.id)).toBe("awaiting_yes");
    await cancelConnectorAction(form({ actionId: planned.id }, victim));
    expect(await statusOf(planned.id)).toBe("awaiting_yes");
    await revokeAccess(form({ grantId: theirGrant }, victim));
    expect(await liveGrant(victim, theirGrant)).toMatchObject({ id: theirGrant });
    // Revoking the adapter takes back the signed-in person's own consent, and only theirs.
    await revokeConnector(form({ connectorId: "fake_sandbox" }, victim));
    expect(await covered(attacker)).toBe(false);
    expect(await covered(victim)).toBe(true);
    expect(await statusOf(planned.id)).toBe("awaiting_yes");

    // The same yes from the person it belongs to works, so the form itself was good.
    session.userId = victim;
    await answerConnectorAction(form(theYes, attacker));
    expect(await statusOf(planned.id)).toBe("approved");
    session.userId = attacker;
    await cancelConnectorAction(form({ actionId: planned.id }, victim));
    expect(await statusOf(planned.id)).toBe("approved");
  });
});
