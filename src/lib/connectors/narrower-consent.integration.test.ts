import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The pipeline's last look under a person's lock (coveringConsentIn in ./consent.ts) holds two
// rules: the consent is the current one, and it covers every scope the adapter needs. The first has
// its tests (./permission-lock.integration.test.ts: a revoke that lands mid-step). These are the
// second's: a consent to fewer scopes that takes the full one's place between a step's first check
// and its write. The settings page's action grants whatever scopes its form posts, so it can
// happen; here it is slipped in from the adapter's own `prepare` and `guard`, which run in exactly
// that gap. The first check has already passed, so only the look under the lock can refuse.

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

import { CONNECTOR_HOLD_MINUTES } from "@/config/connectors";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { db } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import { fakeSandbox, type FakeCalls } from "./__fixtures__/connectors";
import { removePeople, samplePerson } from "./__fixtures__/people";
import { grantConsent } from "./consent";
import { answerAction, executeAction, planAction, type PlannedAction } from "./pipeline";
import { useConnectorsForTests } from "./registry";

const url = process.env.TEST_DATABASE_URL;
const system = () => systemDb("Test: reads what a consent to fewer scopes left", db);
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const T0 = new Date(Date.now() - 3 * DAY);
const afterHold = new Date(T0.getTime() + (CONNECTOR_HOLD_MINUTES.money + 1) * MINUTE);
// This file's own adapter, which needs two scopes.
const ADAPTER = `two_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const BOTH = ["read_accounts", "move_own_money"] as const;
// Each consent that covers one of the two and not the other.
const FEWER = [["move_own_money"], ["read_accounts"]] as const;

describe.runIf(url)("a consent to fewer scopes that lands mid-step", () => {
  const people: string[] = [];
  let calls: FakeCalls;
  // What the adapter's own checks do next: `prepare` runs between a plan's first checks and its
  // write, `guard` between a yes's or a run's first checks and its write.
  const slip = { prepare: async () => {}, guard: async () => {} };

  const yes = (plan: PlannedAction) => ({
    yes: true as const,
    amountCents: plan.amountCents,
    fingerprint: plan.fingerprint,
  });
  const plan = (userId: string) =>
    planAction(
      userId,
      ADAPTER,
      { to: "Savings", amountCents: 8412 },
      { idempotencyKey: crypto.randomUUID(), now: T0 },
    );
  const row = (id: string) => system().connectorAction.findUniqueOrThrow({ where: { id } });
  const audited = (userId: string, event: string) =>
    system().auditLog.count({ where: { targetId: userId, event } });
  const jobsFor = (actionId: string) =>
    system().job.count({
      where: { kind: "account_move", payload: { path: ["actionId"], equals: actionId } },
    });
  const consents = (userId: string) =>
    system().connectorConsent.findMany({
      where: { userId, connectorId: ADAPTER },
      orderBy: { revokedAt: { sort: "asc", nulls: "last" } },
      select: { id: true, scopes: true, revokedAt: true, revokedReason: true },
    });
  // The consent given again, to these scopes: a new row, and the one before it stamped replaced.
  const again = (userId: string, scopes: readonly string[]) => async () => {
    await grantConsent(userId, ADAPTER, scopes, { now: T0 });
  };

  async function person() {
    const id = await samplePerson(db);
    people.push(id);
    await grantConsent(id, ADAPTER, BOTH, { now: T0 });
    return id;
  }

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 6).toString("base64")));
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    vi.stubEnv("CONNECTORS_KILLED", "");
    locks.core = { production: false, local: true };
    slip.prepare = async () => {};
    slip.guard = async () => {};
    const two = fakeSandbox({
      id: ADAPTER,
      scopes: BOTH,
      prepare: async (request) => {
        await slip.prepare();
        return request;
      },
      guard: () => slip.guard(),
    });
    calls = two.calls;
    useConnectorsForTests([two.connector]);
  });
  afterEach(() => useConnectorsForTests(null));

  describe.each(FEWER)("to %s alone", (...fewer) => {
    it("while a plan is prepared: the plan is refused and nothing is written", async () => {
      const userId = await person();
      slip.prepare = again(userId, fewer);
      await expect(plan(userId)).rejects.toMatchObject({ reason: "no_consent" });
      expect(await system().connectorAction.count({ where: { userId } })).toBe(0);
      expect(await audited(userId, "connector_action_planned")).toBe(0);
      // It did land: the consent in force is the one to fewer scopes.
      expect(await consents(userId)).toMatchObject([
        { scopes: [...BOTH], revokedReason: "replaced" },
        { scopes: [...fewer], revokedAt: null },
      ]);
    });

    it("while a yes is checked: the yes is refused, and the move still waits", async () => {
      const userId = await person();
      const planned = await plan(userId);
      slip.guard = again(userId, fewer);
      await expect(
        answerAction(userId, planned.id, yes(planned), { now: T0 }),
      ).rejects.toMatchObject({ reason: "no_consent" });
      expect(await row(planned.id)).toMatchObject({
        status: "awaiting_yes",
        approvedAt: null,
        consentId: null,
      });
      expect(await jobsFor(planned.id)).toBe(0);
      expect(await audited(userId, "connector_action_approved")).toBe(0);
    });

    it("while a run is checked: the run is refused before the adapter", async () => {
      const userId = await person();
      const planned = await plan(userId);
      await answerAction(userId, planned.id, yes(planned), { now: T0 });
      slip.guard = again(userId, fewer);
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe("refused");
      expect(await row(planned.id)).toMatchObject({ status: "refused", reason: "no_consent" });
      expect(calls.act).toEqual([]);
      expect(await audited(userId, "connector_action_refused")).toBe(1);
      expect(await audited(userId, "connector_action_executed")).toBe(0);
    });
  });

  // The other side: it is the scopes that refuse, not a new consent landing. One to every scope
  // again goes through, and the move is kept under the consent in force at its yes.
  it("to every scope again, mid-step, lets the plan, the yes and the run through", async () => {
    const userId = await person();
    slip.prepare = again(userId, BOTH);
    const planned = await plan(userId);
    slip.prepare = async () => {};
    slip.guard = again(userId, BOTH);
    await expect(answerAction(userId, planned.id, yes(planned), { now: T0 })).resolves.toBe(
      "approved",
    );
    const inForce = (await consents(userId)).at(-1)!;
    expect(inForce.revokedAt).toBeNull();
    expect((await row(planned.id)).consentId).toBe(inForce.id);
    await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe(
      "partner_pending",
    );
    expect(calls.act).toHaveLength(1);
    // The first, and one from each of the three steps.
    expect(await consents(userId)).toHaveLength(4);
  });
});
