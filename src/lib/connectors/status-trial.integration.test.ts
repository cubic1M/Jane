import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// /admin/connectors leaves trial people out of its counts and times, as every other admin view does
// (CLAUDE.md: trial people are sample data, never in analytics or metrics). A twin is the one
// adapter open to a Try Jane visitor (step 300's practice twin): their consent to it, their move
// there and that move's failure are in no count, last move or last failure, while a sample person's
// at the same twin are; and an AI grant written for a trial person around grantAccess, which
// refuses them, isn't counted either. Against a real, migrated Postgres.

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

import { GRANT_CONNECTOR_ID } from "@/config/connectors";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { db } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import { fakeTwin } from "./__fixtures__/connectors";
import { removePeople, samplePerson, trialPerson } from "./__fixtures__/people";
import { grantAccess, grantConsent } from "./consent";
import { planAction } from "./pipeline";
import { useConnectorsForTests } from "./registry";
import { connectorStatus } from "./status";

const url = process.env.TEST_DATABASE_URL;
const LOCAL = { NODE_ENV: "test" };
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const WORDS = { version: "test-1", text: "TEST ONLY: stand-in for the grant screen's words." };
// A twin and an AI no other file uses: the view reads across everyone.
const TWIN = `status_trial_twin_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const GRANTEE = `status-trial-${crypto.randomUUID().slice(0, 8)}.example`;
const system = () => systemDb("Test: dates, ends and writes rows for the admin's view", db);

describe.runIf(url)("the admin's view of the adapters, with trial people at a twin", () => {
  const people: string[] = [];
  let sample: string;
  let trial: string;

  beforeAll(async () => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    locks.core = { production: false, local: true };
    useConnectorsForTests([fakeTwin({ id: TWIN }).connector]);
    sample = await samplePerson(db);
    trial = await trialPerson(db);
    people.push(sample, trial);
  });
  afterAll(async () => {
    useConnectorsForTests(null);
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });

  // A move at the twin, planned by the person, then dated and ended failed that many minutes ago.
  async function failedMove(userId: string, reason: string, minutesAgo: number) {
    const plan = await planAction(
      userId,
      TWIN,
      { to: "Savings", amountCents: 2500 },
      { idempotencyKey: crypto.randomUUID() },
    );
    const at = new Date(Date.now() - minutesAgo * MINUTE);
    return system().connectorAction.update({
      where: { id: plan.id },
      data: { createdAt: at, updatedAt: at, status: "failed", reason },
      select: { createdAt: true, updatedAt: true },
    });
  }

  it("counts a sample person at the twin, and not a trial person who allowed it and moved there later", async () => {
    await grantConsent(sample, TWIN, ["move_own_money"]);
    const theirs = await failedMove(sample, "act_failed", 20);
    await grantConsent(trial, TWIN, ["move_own_money"]);
    const trials = await failedMove(trial, "partner_failed", 10);
    // Both allowed it, and the trial person's move and failure are the newer ones: counted, they
    // would be a second person who allowed it and the twin's last move and last failure.
    expect(
      await system().connectorConsent.count({ where: { connectorId: TWIN, revokedAt: null } }),
    ).toBe(2);
    expect(trials.createdAt.getTime()).toBeGreaterThan(theirs.createdAt.getTime());
    const { adapters } = await connectorStatus({ client: db, env: LOCAL });
    expect(adapters.find((r) => r.id === TWIN)).toMatchObject({
      allowed: 1,
      lastMove: theirs.createdAt,
      lastFailure: { at: theirs.updatedAt, reason: "act_failed" },
    });
  });

  it("doesn't count an AI grant written for a trial person around grantAccess", async () => {
    const expiresAt = new Date(Date.now() + 30 * DAY);
    const terms = {
      grantee: GRANTEE,
      scopes: ["move_own_money"],
      maxMoveCents: null,
      maxDayCents: null,
      maxMovesPerDay: null,
      expiresAt,
    };
    await grantAccess(sample, terms, WORDS);
    // grantAccess refuses a trial person, so the row is written around it, as a bug or a later
    // path could.
    await expect(grantAccess(trial, terms, WORDS)).rejects.toMatchObject({ reason: "trial" });
    await system().connectorConsent.create({
      data: {
        userId: trial,
        connectorId: GRANT_CONNECTOR_ID,
        kind: "grant",
        grantee: GRANTEE,
        scopes: ["move_own_money"],
        shownText: WORDS.text,
        textVersion: WORDS.version,
        expiresAt,
      },
    });
    const { grants } = await connectorStatus({ client: db, env: LOCAL });
    expect(grants.find((g) => g.grantee === GRANTEE)).toEqual({ grantee: GRANTEE, live: 1 });
  });
});
