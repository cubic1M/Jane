import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Each check the pipeline makes a second time, tried where only the second one can refuse: rows
// changed or forged straight in the database between the steps, so the first check (at plan, or at
// the yes) has already passed or never ran. And the edges of a run: an adapter that throws, a cancel
// while it runs, an answer that lost a race, and the audit row each ending leaves.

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

import {
  CONNECTOR_ACTION_CAP_CENTS,
  CONNECTOR_DAILY_ACTIONS,
  CONNECTOR_HOLD_MINUTES,
} from "@/config/connectors";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { db } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import { fakeSandbox, type FakeCalls } from "./__fixtures__/connectors";
import { removePeople, samplePerson } from "./__fixtures__/people";
import { grantAccess, grantConsent, liveGrant, revokeGrant, type GrantTerms } from "./consent";
import {
  answerAction,
  cancelAction,
  executeAction,
  fingerprintOf,
  planAction,
  type PlannedAction,
} from "./pipeline";
import { useConnectorsForTests } from "./registry";

const url = process.env.TEST_DATABASE_URL;
const system = () => systemDb("Test: changes rows between the pipeline's steps", db);
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const T0 = new Date(Date.now() - 3 * DAY);
const afterHold = new Date(T0.getTime() + (CONNECTOR_HOLD_MINUTES.money + 1) * MINUTE);
// Test only: the grant screen's words are Cameron's (step 307).
const WORDS = { version: "test-1", text: "TEST ONLY: stand-in for the grant screen's words." };
const CLAUDE = "claude.ai";

const terms = (over: Partial<GrantTerms> = {}): GrantTerms => ({
  grantee: CLAUDE,
  scopes: ["move_own_money"],
  maxMoveCents: null,
  maxDayCents: null,
  maxMovesPerDay: null,
  expiresAt: new Date(T0.getTime() + 30 * DAY),
  ...over,
});

describe.runIf(url)("the pipeline's second checks", () => {
  const people: string[] = [];
  let calls: FakeCalls;
  // What the adapter's guard does next (it runs at the yes and before acting): the place a test
  // slips something in between a step's read and its write.
  const guard = { next: async () => {} };

  const yes = (plan: PlannedAction) => ({
    yes: true as const,
    amountCents: plan.amountCents,
    fingerprint: plan.fingerprint,
  });
  const row = (id: string) => system().connectorAction.findUniqueOrThrow({ where: { id } });
  const audited = (userId: string, event: string) =>
    system().auditLog.count({ where: { targetId: userId, event } });

  async function sample(adapter = "fake_sandbox", scopes = ["move_own_money"]) {
    const id = await samplePerson(db);
    people.push(id);
    await grantConsent(id, adapter, scopes, { now: T0 });
    return id;
  }
  const plan = (userId: string, cents = 8412, adapter = "fake_sandbox") =>
    planAction(
      userId,
      adapter,
      { to: "Savings", amountCents: cents },
      { idempotencyKey: crypto.randomUUID(), now: T0 },
    );
  async function approved(userId: string, cents = 8412) {
    const planned = await plan(userId, cents);
    await answerAction(userId, planned.id, yes(planned), { now: T0 });
    return planned;
  }
  // A move written straight in, as no plan or yes would have left it.
  function forged(userId: string, over: { status: string; cents: number; grantId?: string }) {
    const details = { to: "Savings", amountCents: over.cents };
    return system().connectorAction.create({
      data: {
        userId,
        connectorId: "fake_sandbox",
        kind: "move_own_money",
        status: over.status,
        amountCents: over.cents,
        ...(over.status !== "awaiting_yes" && {
          approvedCents: over.cents,
          approvedAt: T0,
          runAt: afterHold,
        }),
        summary: "Move",
        steps: [],
        details,
        fingerprint: fingerprintOf(
          "fake_sandbox",
          { kind: "move_own_money", amountCents: over.cents, details },
          over.grantId ?? null,
        ),
        idempotencyKey: crypto.randomUUID(),
        grantId: over.grantId ?? null,
        expiresAt: new Date(afterHold.getTime() + DAY),
        createdAt: T0,
      },
    });
  }

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 3).toString("base64")));
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    vi.stubEnv("CONNECTORS_KILLED", "");
    locks.core = { production: false, local: true };
    guard.next = async () => {};
    const fake = fakeSandbox({ guard: () => guard.next() });
    calls = fake.calls;
    useConnectorsForTests([fake.connector]);
  });
  afterEach(() => useConnectorsForTests(null));

  describe("consent", () => {
    it("to one of an adapter's two scopes doesn't cover it, at plan or at the run", async () => {
      const two = fakeSandbox({ id: "fake_two", scopes: ["read_accounts", "move_own_money"] });
      useConnectorsForTests([two.connector]);
      const userId = await sample("fake_two", ["read_accounts"]);
      await expect(plan(userId, 8412, "fake_two")).rejects.toMatchObject({ reason: "no_consent" });
      await grantConsent(userId, "fake_two", ["read_accounts", "move_own_money"], { now: T0 });
      const planned = await plan(userId, 8412, "fake_two");
      await answerAction(userId, planned.id, yes(planned), { now: T0 });
      // A one-scope consent in its place during the hold: the run is refused.
      await grantConsent(userId, "fake_two", ["move_own_money"], { now: T0 });
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe("refused");
      expect(await row(planned.id)).toMatchObject({ status: "refused", reason: "no_consent" });
      expect(two.calls.act).toEqual([]);
    });

    it("is read again at the yes", async () => {
      const userId = await sample();
      const planned = await plan(userId);
      // Stamped straight in, so the move isn't cancelled with it as a revoke would.
      await system().connectorConsent.updateMany({
        where: { userId },
        data: { revokedAt: T0, revokedReason: "revoked" },
      });
      await expect(
        answerAction(userId, planned.id, yes(planned), { now: T0 }),
      ).rejects.toMatchObject({ reason: "no_consent" });
      expect((await row(planned.id)).status).toBe("awaiting_yes");
    });

    it("of another kind is never read as an adapter's, nor an adapter's as an AI's grant", async () => {
      const userId = await samplePerson(db);
      people.push(userId);
      const base = {
        userId,
        scopes: ["move_own_money"],
        grantedAt: T0,
        shownText: WORDS.text,
        textVersion: WORDS.version,
        grantee: CLAUDE,
        expiresAt: new Date(T0.getTime() + 30 * DAY),
      };
      // A grant filed under the adapter's id: not that adapter's consent.
      await system().connectorConsent.create({
        data: { ...base, connectorId: "fake_sandbox", kind: "grant" },
      });
      await expect(plan(userId)).rejects.toMatchObject({ reason: "no_consent" });
      // An adapter's consent that names an AI and an end date: not a grant.
      const consent = await system().connectorConsent.create({
        data: { ...base, connectorId: "fake_sandbox", kind: "connector" },
      });
      expect(await liveGrant(userId, consent.id, { now: T0 })).toBe("no_grant");
      await expect(
        planAction(
          userId,
          "fake_sandbox",
          { to: "Savings", amountCents: 100 },
          {
            idempotencyKey: crypto.randomUUID(),
            now: T0,
            grant: { id: consent.id, grantee: CLAUDE },
          },
        ),
      ).rejects.toMatchObject({ reason: "no_grant" });
      // And revoking it as a grant takes nothing back.
      await expect(revokeGrant(userId, consent.id, { now: T0 })).resolves.toBe(false);
      expect(
        (await system().connectorConsent.findUniqueOrThrow({ where: { id: consent.id } }))
          .revokedAt,
      ).toBeNull();
    });
  });

  describe("the caps", () => {
    it("the most in one go is checked again at the yes and at the run", async () => {
      const userId = await sample();
      const over = CONNECTOR_ACTION_CAP_CENTS + 1;
      const waiting = await forged(userId, { status: "awaiting_yes", cents: over });
      await expect(
        answerAction(
          userId,
          waiting.id,
          { yes: true, amountCents: over, fingerprint: waiting.fingerprint },
          { now: T0 },
        ),
      ).rejects.toMatchObject({ reason: "over_cap" });
      const inHold = await forged(userId, { status: "approved", cents: over });
      await expect(executeAction(userId, inHold.id, { now: afterHold })).resolves.toBe("refused");
      expect(await row(inHold.id)).toMatchObject({ status: "refused", reason: "over_cap" });
      expect(calls.act).toEqual([]);
    });

    it("the day's count is checked again at the run", async () => {
      const userId = await sample();
      const planned = await approved(userId, 100);
      // A day's worth done since the yes, none of which the yes could have counted.
      for (let i = 0; i < CONNECTOR_DAILY_ACTIONS; i += 1) {
        await system().connectorAction.update({
          where: { id: (await forged(userId, { status: "approved", cents: 100 })).id },
          data: { status: "succeeded", approvedAt: afterHold, runAt: afterHold },
        });
      }
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe("refused");
      expect(await row(planned.id)).toMatchObject({ status: "refused", reason: "daily_count" });
      expect(calls.act).toEqual([]);
    });

    it("an AI grant's own limits are checked again at the yes", async () => {
      const userId = await sample();
      const claude = await grantAccess(userId, terms({ maxMovesPerDay: 1 }), WORDS, { now: T0 });
      const planned = await planAction(
        userId,
        "fake_sandbox",
        { to: "Savings", amountCents: 8412 },
        { idempotencyKey: crypto.randomUUID(), now: T0, grant: { id: claude, grantee: CLAUDE } },
      );
      // The grant's one move a day used up since the plan.
      await forged(userId, { status: "approved", cents: 100, grantId: claude });
      await expect(
        answerAction(userId, planned.id, yes(planned), { now: T0 }),
      ).rejects.toMatchObject({ reason: "over_grant" });
      expect((await row(planned.id)).status).toBe("awaiting_yes");
    });
  });

  describe("a run's edges", () => {
    it("an act that throws ends the move failed, on the audit log, and is never run again", async () => {
      let tried = 0;
      const fake = fakeSandbox({
        act: async () => {
          tried += 1;
          throw new Error("boom");
        },
      });
      useConnectorsForTests([fake.connector]);
      const userId = await sample();
      const planned = await approved(userId);
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe("failed");
      expect(await row(planned.id)).toMatchObject({ status: "failed", reason: "act_failed" });
      expect(await audited(userId, "connector_action_failed")).toBe(1);
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe("skipped");
      expect(tried).toBe(1);
    });

    it("a cancel never takes a move that is running", async () => {
      const userId = await sample();
      const planned = await approved(userId);
      const before = await system().connectorAction.update({
        where: { id: planned.id },
        data: { status: "running" },
      });
      await expect(cancelAction(userId, planned.id, { now: afterHold })).resolves.toBe(false);
      await expect(
        cancelAction(userId, planned.id, {
          now: afterHold,
          beforePartner: { idempotencyKey: `freed:${crypto.randomUUID()}` },
        }),
      ).resolves.toBe(false);
      expect(await row(planned.id)).toMatchObject({
        status: "running",
        idempotencyKey: before.idempotencyKey,
      });
      expect(calls.cancel).toEqual([]);
      expect(await audited(userId, "connector_action_cancelled")).toBe(0);
    });

    it("a cancel, a no and a refusal each leave their audit row", async () => {
      const userId = await sample();
      const cancelled = await approved(userId);
      await expect(cancelAction(userId, cancelled.id, { now: T0 })).resolves.toBe(true);
      expect(await audited(userId, "connector_action_cancelled")).toBe(1);
      const declined = await plan(userId);
      await answerAction(userId, declined.id, { yes: false }, { now: T0 });
      expect(await audited(userId, "connector_action_declined")).toBe(1);
      const refused = await approved(userId);
      vi.stubEnv("KILL_CONNECTORS", "1");
      await expect(executeAction(userId, refused.id, { now: afterHold })).resolves.toBe("refused");
      vi.stubEnv("KILL_CONNECTORS", "");
      expect(await audited(userId, "connector_action_refused")).toBe(1);
      // A second cancel, a second no: nothing more is recorded.
      await expect(cancelAction(userId, cancelled.id, { now: T0 })).resolves.toBe(false);
      await answerAction(userId, declined.id, { yes: false }, { now: T0 });
      expect(await audited(userId, "connector_action_cancelled")).toBe(1);
      expect(await audited(userId, "connector_action_declined")).toBe(1);
    });
  });

  describe("a yes that lost a race", () => {
    const jobsFor = (actionId: string) =>
      system().job.count({
        where: { kind: "account_move", payload: { path: ["actionId"], equals: actionId } },
      });

    it.each([
      [
        "a no",
        "declined",
        (userId: string, id: string) => answerAction(userId, id, { yes: false }),
      ],
      ["a cancel", "cancelled", (userId: string, id: string) => cancelAction(userId, id)],
    ] as const)("to %s in another tab says what the move is now", async (_name, now, between) => {
      const userId = await sample();
      const planned = await plan(userId);
      // Between the yes's read of the move and its write.
      guard.next = async () => {
        guard.next = async () => {};
        await between(userId, planned.id);
      };
      await expect(answerAction(userId, planned.id, yes(planned), { now: T0 })).resolves.toBe(now);
      expect((await row(planned.id)).status).toBe(now);
      expect(await jobsFor(planned.id)).toBe(0);
      expect(await audited(userId, "connector_action_approved")).toBe(0);
    });

    it("to another tap's yes still says approved, queued once", async () => {
      const userId = await sample();
      const planned = await plan(userId);
      const taps = await Promise.all(
        Array.from({ length: 6 }, () =>
          answerAction(userId, planned.id, yes(planned), { now: T0 }),
        ),
      );
      expect(taps).toEqual(Array.from({ length: 6 }, () => "approved"));
      expect(await jobsFor(planned.id)).toBe(1);
      expect(await audited(userId, "connector_action_approved")).toBe(1);
    });
  });
});
