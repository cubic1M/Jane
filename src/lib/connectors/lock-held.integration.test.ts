import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// While something of a person's holds their permission lock (lockedPermissions and the revokes in
// ./consent.ts), every other change of theirs waits for it: a plan isn't written, a yes isn't
// taken, a run doesn't reach the adapter, and a consent, a grant or a revoke changes nothing until
// it is let go. Then it counts what landed while it waited. Proved by holding the lock open and
// asking the database who is waiting for it, so nothing here depends on two requests happening to
// overlap (the races themselves are in ./permission-lock.integration.test.ts).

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

import { CONNECTOR_DAILY_ACTIONS, CONNECTOR_HOLD_MINUTES } from "@/config/connectors";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { db } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import { fakeSandbox, type FakeCalls } from "./__fixtures__/connectors";
import { removePeople, samplePerson } from "./__fixtures__/people";
import {
  consentCovers,
  grantAccess,
  grantConsent,
  lockedPermissions,
  revokeConsent,
  revokeGrant,
  type GrantTerms,
} from "./consent";
import { answerAction, executeAction, planAction, type PlannedAction } from "./pipeline";
import { connectorById, useConnectorsForTests } from "./registry";

const url = process.env.TEST_DATABASE_URL;
const system = () => systemDb("Test: reads what a held lock kept back, and who waits for it", db);
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const T0 = new Date(Date.now() - 3 * DAY);
const afterHold = new Date(T0.getTime() + (CONNECTOR_HOLD_MINUTES.money + 1) * MINUTE);
// Test only: the grant screen's words are Cameron's (step 307).
const WORDS = { version: "test-1", text: "TEST ONLY: stand-in for the grant screen's words." };
// This file's own adapter id: no other file's rows are read here.
const ADAPTER = `held_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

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
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.runIf(url)("while a person's permission lock is held", () => {
  const people: string[] = [];
  let calls: FakeCalls;

  const yes = (plan: PlannedAction) => ({
    yes: true as const,
    amountCents: plan.amountCents,
    fingerprint: plan.fingerprint,
  });
  const row = (id: string) => system().connectorAction.findUniqueOrThrow({ where: { id } });
  const moves = (userId: string) => system().connectorAction.count({ where: { userId } });
  const permissions = (userId: string, kind: string) =>
    system().connectorConsent.count({ where: { userId, kind } });
  const covered = (userId: string) => consentCovers(userId, connectorById(ADAPTER)!);
  const audited = (userId: string, event: string) =>
    system().auditLog.count({ where: { targetId: userId, event } });

  async function sample() {
    const id = await samplePerson(db);
    people.push(id);
    await grantConsent(id, ADAPTER, ["move_own_money"], { now: T0 });
    return id;
  }
  const plan = (userId: string, grant?: { id: string; grantee: string }) =>
    planAction(
      userId,
      ADAPTER,
      { to: "Savings", amountCents: 8412 },
      { idempotencyKey: crypto.randomUUID(), now: T0, grant },
    );
  async function approved(userId: string) {
    const planned = await plan(userId);
    await answerAction(userId, planned.id, yes(planned), { now: T0 });
    return planned;
  }

  // The person's lock, held the way the pipeline's last look holds it, for as long as `during`
  // runs. `during` is given the database session that has it.
  const held = <T>(userId: string, during: (holder: number) => Promise<T>) =>
    lockedPermissions(
      userId,
      async (tx) => {
        const [session] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        return during(session!.pid);
      },
      db,
    );
  // How many sessions are waiting for a lock that session has: the database's own word for it.
  async function waiters(holder: number) {
    const [found] = await system().$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::int AS waiting FROM pg_locks
      WHERE NOT granted AND ${holder}::int = ANY(pg_blocking_pids(pid))`;
    return found?.waiting ?? 0;
  }
  // Starts `change` while the person's lock is held elsewhere, goes on once the database says it
  // is waiting for that lock, checks `meanwhile`, lets go, and gives how the change ended. A change
  // that ends without having waited fails here.
  async function behindTheLock<T>(
    userId: string,
    change: () => Promise<T>,
    meanwhile: () => Promise<void>,
  ): Promise<T> {
    const { started } = await held(userId, async (holder) => {
      const started = change();
      let ended = false;
      started.then(
        () => (ended = true),
        () => (ended = true),
      );
      for (let tries = 0; (await waiters(holder)) === 0; tries += 1) {
        if (ended) {
          // Its own failure first, if that is how it ended.
          await started;
          throw new Error("it went ahead without waiting for the person's lock");
        }
        if (tries >= 150) throw new Error("nothing waited for the person's lock");
        await pause(20);
      }
      await meanwhile();
      return { started };
    });
    return started;
  }

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 8).toString("base64")));
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    vi.stubEnv("CONNECTORS_KILLED", "");
    locks.core = { production: false, local: true };
    const fake = fakeSandbox({ id: ADAPTER });
    calls = fake.calls;
    useConnectorsForTests([fake.connector]);
  });
  afterEach(() => useConnectorsForTests(null));

  it("a plan is not written", async () => {
    const userId = await sample();
    const planned = await behindTheLock(
      userId,
      () => plan(userId),
      async () => expect(await moves(userId)).toBe(0),
    );
    expect(planned.status).toBe("awaiting_yes");
    expect(await moves(userId)).toBe(1);
  });

  it("a yes is not taken", async () => {
    const userId = await sample();
    const planned = await plan(userId);
    const answer = await behindTheLock(
      userId,
      () => answerAction(userId, planned.id, yes(planned), { now: T0 }),
      async () => expect((await row(planned.id)).status).toBe("awaiting_yes"),
    );
    expect(answer).toBe("approved");
    expect((await row(planned.id)).status).toBe("approved");
  });

  it("a run does not reach the adapter", async () => {
    const userId = await sample();
    const planned = await approved(userId);
    const ran = await behindTheLock(
      userId,
      () => executeAction(userId, planned.id, { now: afterHold }),
      async () => expect(calls.act).toEqual([]),
    );
    expect(ran).toBe("partner_pending");
    expect(calls.act).toHaveLength(1);
  });

  it("a revoke of the adapter's consent takes nothing back", async () => {
    const userId = await sample();
    const waiting = await plan(userId);
    const revoked = await behindTheLock(
      userId,
      () => revokeConsent(userId, ADAPTER, { now: T0 }),
      async () => {
        expect(await covered(userId)).toBe(true);
        expect((await row(waiting.id)).status).toBe("awaiting_yes");
        expect(await audited(userId, "connector_consent_revoked")).toBe(0);
      },
    );
    expect(revoked).toBe(true);
    expect(await covered(userId)).toBe(false);
    expect((await row(waiting.id)).status).toBe("cancelled");
    expect(await audited(userId, "connector_consent_revoked")).toBe(1);
  });

  it("a revoke of an AI's grant takes nothing back", async () => {
    const userId = await sample();
    const claude = await grantAccess(userId, terms(), WORDS, { now: T0 });
    const stamp = async () =>
      (await system().connectorConsent.findUniqueOrThrow({ where: { id: claude } })).revokedAt;
    const revoked = await behindTheLock(
      userId,
      () => revokeGrant(userId, claude, { now: T0 }),
      async () => expect(await stamp()).toBeNull(),
    );
    expect(revoked).toBe(true);
    expect(await stamp()).toEqual(T0);
  });

  it("a new consent to the adapter is not added", async () => {
    const userId = await sample();
    await behindTheLock(
      userId,
      () => grantConsent(userId, ADAPTER, ["move_own_money"], { now: T0 }),
      async () => expect(await permissions(userId, "connector")).toBe(1),
    );
    // The one it replaced stays as history.
    expect(await permissions(userId, "connector")).toBe(2);
    expect(await covered(userId)).toBe(true);
  });

  it("an AI's grant is not added", async () => {
    const userId = await sample();
    await behindTheLock(
      userId,
      () => grantAccess(userId, terms(), WORDS, { now: T0 }),
      async () => expect(await permissions(userId, "grant")).toBe(0),
    );
    expect(await permissions(userId, "grant")).toBe(1);
  });

  it("another person's plan doesn't wait: the lock is one person's", async () => {
    const [mine, theirs] = [await sample(), await sample()];
    const planned = await held(mine, async (holder) => {
      const planning = plan(theirs);
      let ended = false;
      planning.then(
        () => (ended = true),
        () => (ended = true),
      );
      while (!ended) {
        if ((await waiters(holder)) > 0) throw new Error("it waited for another person's lock");
        await pause(20);
      }
      return planning;
    });
    expect(planned.status).toBe("awaiting_yes");
    expect(await moves(theirs)).toBe(1);
  });

  // Whatever held the lock may have written moves of its own. Stood in for here by moves made the
  // usual way, set aside (cancelled, so nothing counts them) and brought back while the change
  // under test is already waiting: its first checks saw none of them, its look under the lock does.
  describe("and once it is let go, what landed meanwhile is counted", () => {
    const set = (userId: string, ids: string[], status: string) =>
      system().connectorAction.updateMany({ where: { userId, id: { in: ids } }, data: { status } });
    async function aDaysWorth(userId: string) {
      const ids: string[] = [];
      for (let i = 0; i < CONNECTOR_DAILY_ACTIONS; i += 1) ids.push((await approved(userId)).id);
      await set(userId, ids, "cancelled");
      return ids;
    }

    it("by a plan: an AI grant's own limit", async () => {
      const userId = await sample();
      const claude = await grantAccess(userId, terms({ maxMovesPerDay: 2 }), WORDS, { now: T0 });
      const grant = { id: claude, grantee: CLAUDE };
      const proposed = [(await plan(userId, grant)).id, (await plan(userId, grant)).id];
      await set(userId, proposed, "cancelled");
      await expect(
        behindTheLock(
          userId,
          () => plan(userId, grant),
          async () => void (await set(userId, proposed, "awaiting_yes")),
        ),
      ).rejects.toMatchObject({ reason: "over_grant" });
      expect(await moves(userId)).toBe(2);
    });

    it("by a yes: the day's count", async () => {
      const userId = await sample();
      const said = await aDaysWorth(userId);
      const planned = await plan(userId);
      await expect(
        behindTheLock(
          userId,
          () => answerAction(userId, planned.id, yes(planned), { now: T0 }),
          async () => void (await set(userId, said, "approved")),
        ),
      ).rejects.toMatchObject({ reason: "daily_count" });
      expect((await row(planned.id)).status).toBe("awaiting_yes");
    });

    it("by a run: the day's count", async () => {
      const userId = await sample();
      const said = await aDaysWorth(userId);
      const planned = await approved(userId);
      const ran = await behindTheLock(
        userId,
        () => executeAction(userId, planned.id, { now: afterHold }),
        async () => void (await set(userId, said, "approved")),
      );
      expect(ran).toBe("refused");
      expect(await row(planned.id)).toMatchObject({ status: "refused", reason: "daily_count" });
      expect(calls.act).toEqual([]);
    });
  });
});
