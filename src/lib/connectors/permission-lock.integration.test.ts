import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// A person's permission lock (lockedPermissions and the revokes in ./consent.ts): one of their
// permission changes at a time, and the pipeline's last look before a plan is written, a yes is
// taken or the adapter acts is under it. Tried the way it goes wrong without it: a revoke or a new
// grant slipped in between a step's first check and its write (from the adapter's own `prepare` and
// `guard`, which run in exactly that gap), and many requests at once.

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
// What happens just before an audit row is written, given the transaction it is written in, and
// just after it has been.
const audits = vi.hoisted(() => ({
  before: null as null | ((event: string, tx: unknown) => Promise<void>),
  after: null as null | ((event: string) => void),
}));
vi.mock("@/lib/audit", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...original,
    logAudit: async (...args: Parameters<typeof original.logAudit>) => {
      await audits.before?.(args[1], args[4]?.tx);
      await original.logAudit(...args);
      audits.after?.(args[1]);
    },
  };
});

import {
  CONNECTOR_DAILY_ACTIONS,
  CONNECTOR_DAILY_CENTS,
  CONNECTOR_HOLD_MINUTES,
} from "@/config/connectors";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { db } from "@/lib/db";
import { systemDb, type SystemTx } from "@/lib/system-db";
import { fakeSandbox, type FakeCalls } from "./__fixtures__/connectors";
import { removePeople, samplePerson } from "./__fixtures__/people";
import {
  consentCovers,
  grantAccess,
  grantConsent,
  liveGrant,
  revokeConsent,
  revokeGrant,
  type GrantTerms,
} from "./consent";
import {
  answerAction,
  executeAction,
  fingerprintOf,
  planAction,
  type PlannedAction,
} from "./pipeline";
import { connectorById, useConnectorsForTests } from "./registry";

const url = process.env.TEST_DATABASE_URL;
const system = () => systemDb("Test: reads what the lock left", db);
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const T0 = new Date(Date.now() - 3 * DAY);
const afterHold = new Date(T0.getTime() + (CONNECTOR_HOLD_MINUTES.money + 1) * MINUTE);
// Test only: the grant screen's words are Cameron's (step 307).
const WORDS = { version: "test-1", text: "TEST ONLY: stand-in for the grant screen's words." };
const CLAUDE = "claude.ai";
// This file's own adapter id: revoking through it must leave other people's rows alone, and no
// other file's rows are counted here.
const ADAPTER = `lock_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

const terms = (over: Partial<GrantTerms> = {}): GrantTerms => ({
  grantee: CLAUDE,
  scopes: ["move_own_money"],
  maxMoveCents: null,
  maxDayCents: null,
  maxMovesPerDay: null,
  expiresAt: new Date(T0.getTime() + 30 * DAY),
  ...over,
});
const reasonsOf = (results: PromiseSettledResult<unknown>[]) =>
  results.flatMap((r) =>
    r.status === "rejected" ? [(r.reason as { reason?: string }).reason] : [],
  );

describe.runIf(url)("a person's permission lock", () => {
  const people: string[] = [];
  let calls: FakeCalls;
  // What the adapter's own checks do next: `prepare` runs between a plan's first checks and its
  // write, `guard` between a yes's or a run's first checks and its write.
  const hooks = { prepare: async () => {}, guard: async () => {}, act: async () => {} };

  const yes = (plan: PlannedAction) => ({
    yes: true as const,
    amountCents: plan.amountCents,
    fingerprint: plan.fingerprint,
  });
  const row = (id: string) => system().connectorAction.findUniqueOrThrow({ where: { id } });
  const audited = (userId: string, event: string) =>
    system().auditLog.count({ where: { targetId: userId, event } });
  const tracked = (userId: string, name: string) =>
    system().analyticsEvent.count({ where: { userId, name } });

  async function sample() {
    const id = await samplePerson(db);
    people.push(id);
    await grantConsent(id, ADAPTER, ["move_own_money"], { now: T0 });
    return id;
  }
  const plan = (
    userId: string,
    cents = 8412,
    over: { key?: string; grant?: { id: string; grantee: string } } = {},
  ) =>
    planAction(
      userId,
      ADAPTER,
      { to: "Savings", amountCents: cents },
      { idempotencyKey: over.key ?? crypto.randomUUID(), now: T0, grant: over.grant },
    );
  async function approved(userId: string, cents = 8412, grant?: { id: string; grantee: string }) {
    const planned = await plan(userId, cents, { grant });
    await answerAction(userId, planned.id, yes(planned), { now: T0 });
    return planned;
  }
  const once = (run: () => Promise<unknown>) => {
    let done = false;
    return async () => {
      if (done) return;
      done = true;
      await run();
    };
  };

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 4).toString("base64")));
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    vi.stubEnv("CONNECTORS_KILLED", "");
    locks.core = { production: false, local: true };
    audits.before = null;
    audits.after = null;
    hooks.prepare = async () => {};
    hooks.guard = async () => {};
    hooks.act = async () => {};
    const fake = fakeSandbox({
      id: ADAPTER,
      prepare: async (request) => {
        await hooks.prepare();
        return request;
      },
      guard: () => hooks.guard(),
      act: async (_draft, context) => {
        calls.act.push(context);
        await hooks.act();
        return {
          externalRef: `ext_${context.actionId}`,
          state: "pending",
          cancelUntil: null,
          note: "Sent to the sandbox",
        };
      },
    });
    calls = fake.calls;
    useConnectorsForTests([fake.connector]);
  });
  afterEach(() => useConnectorsForTests(null));

  describe("a revoke", () => {
    it("that lands while a run is checking stops it before the adapter", async () => {
      const userId = await sample();
      const planned = await approved(userId);
      // After the run read the consent, before it would act.
      hooks.guard = once(() => revokeConsent(userId, ADAPTER, { now: afterHold }));
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe("refused");
      expect(await row(planned.id)).toMatchObject({ status: "refused", reason: "no_consent" });
      expect(calls.act).toEqual([]);
    });

    it("of an AI's grant that lands while a run is checking stops it too", async () => {
      const userId = await sample();
      const claude = await grantAccess(userId, terms(), WORDS, { now: T0 });
      const planned = await approved(userId, 8412, { id: claude, grantee: CLAUDE });
      hooks.guard = once(() => revokeGrant(userId, claude, { now: afterHold }));
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe("refused");
      expect(await row(planned.id)).toMatchObject({ status: "refused", reason: "grant_revoked" });
      expect(calls.act).toEqual([]);
    });

    it("that lands once the adapter has started doesn't stop that run", async () => {
      // The one gap that's left, and documented (docs/connectors.md): the partner already has it.
      const userId = await sample();
      const planned = await approved(userId);
      hooks.act = once(() => revokeConsent(userId, ADAPTER, { now: afterHold }));
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe(
        "partner_pending",
      );
      expect(calls.act).toHaveLength(1);
      expect(await consentCovers(userId, connectorById(ADAPTER)!)).toBe(false);
    });

    it("that lands while a plan is being prepared refuses the plan, and nothing is written", async () => {
      const userId = await sample();
      const claude = await grantAccess(userId, terms(), WORDS, { now: T0 });
      const grant = { id: claude, grantee: CLAUDE };
      hooks.prepare = once(() => revokeGrant(userId, claude, { now: T0 }));
      await expect(plan(userId, 8412, { grant })).rejects.toMatchObject({
        reason: "grant_revoked",
      });
      // Replaced by new terms meanwhile: the old id is as gone.
      const second = await grantAccess(userId, terms(), WORDS, { now: T0 });
      hooks.prepare = once(() =>
        grantAccess(userId, terms({ maxMoveCents: 1 }), WORDS, { now: T0 }),
      );
      await expect(
        plan(userId, 8412, { grant: { id: second, grantee: CLAUDE } }),
      ).rejects.toMatchObject({ reason: "grant_revoked" });
      // And the adapter's consent taken back meanwhile.
      hooks.prepare = once(() => revokeConsent(userId, ADAPTER, { now: T0 }));
      await expect(plan(userId)).rejects.toMatchObject({ reason: "no_consent" });
      expect(await system().connectorAction.count({ where: { userId } })).toBe(0);
      expect(await audited(userId, "connector_action_planned")).toBe(0);
    });

    it("writes its audit row first, and all of it or none", async () => {
      const userId = await sample();
      const waiting = await plan(userId);
      const inHold = await approved(userId);
      const state = async (tx: SystemTx) => ({
        revokedAt: (await tx.connectorConsent.findFirstOrThrow({ where: { userId } })).revokedAt,
        waiting: (await tx.connectorAction.findUniqueOrThrow({ where: { id: waiting.id } })).status,
        inHold: (await tx.connectorAction.findUniqueOrThrow({ where: { id: inHold.id } })).status,
      });
      const untouched = { revokedAt: null, waiting: "awaiting_yes", inHold: "approved" };

      // It fails once its audit row has gone in: the row goes with it, and there is no stamp and
      // no cancelled move. The consent still covers.
      audits.after = (event) => {
        if (event === "connector_consent_revoked") throw new Error("down after the audit row");
      };
      await expect(revokeConsent(userId, ADAPTER, { now: afterHold })).rejects.toThrow(
        "down after the audit row",
      );
      audits.after = null;
      expect(await consentCovers(userId, connectorById(ADAPTER)!)).toBe(true);
      expect((await row(waiting.id)).status).toBe("awaiting_yes");
      expect((await row(inHold.id)).status).toBe("approved");
      expect(await audited(userId, "connector_consent_revoked")).toBe(0);

      // It works: read through the revoke's own transaction as its audit row goes in, nothing
      // else has been written yet.
      let atAudit: unknown = null;
      audits.before = async (event, tx) => {
        if (event === "connector_consent_revoked") atAudit = await state(tx as SystemTx);
      };
      await expect(revokeConsent(userId, ADAPTER, { now: afterHold })).resolves.toBe(true);
      expect(atAudit).toEqual(untouched);
      expect(await audited(userId, "connector_consent_revoked")).toBe(1);
      expect(await row(waiting.id)).toMatchObject({
        status: "cancelled",
        reason: "consent_revoked",
      });
      expect(await row(inHold.id)).toMatchObject({
        status: "cancelled",
        reason: "consent_revoked",
      });
    });

    it("of a grant is all or none too", async () => {
      const userId = await sample();
      const claude = await grantAccess(userId, terms(), WORDS, { now: T0 });
      const proposed = await plan(userId, 8412, { grant: { id: claude, grantee: CLAUDE } });
      audits.after = (event) => {
        if (event === "connector_consent_revoked") throw new Error("down after the audit row");
      };
      await expect(revokeGrant(userId, claude, { now: T0 })).rejects.toThrow(
        "down after the audit row",
      );
      audits.after = null;
      expect(await liveGrant(userId, claude, { now: T0 })).toMatchObject({ id: claude });
      expect((await row(proposed.id)).status).toBe("awaiting_yes");
      expect(await audited(userId, "connector_consent_revoked")).toBe(0);
    });

    it("tapped five times at once is one revoke: one true, one audit row, one event", async () => {
      const userId = await sample();
      const taps = await Promise.all(
        Array.from({ length: 5 }, () => revokeConsent(userId, ADAPTER, { now: T0 })),
      );
      expect(taps.filter(Boolean)).toHaveLength(1);
      expect(await audited(userId, "connector_consent_revoked")).toBe(1);
      expect(await tracked(userId, "connector_consent_revoked")).toBe(1);

      const claude = await grantAccess(userId, terms(), WORDS, { now: T0 });
      const grantTaps = await Promise.all(
        Array.from({ length: 5 }, () => revokeGrant(userId, claude, { now: T0 })),
      );
      expect(grantTaps.filter(Boolean)).toHaveLength(1);
      expect(await audited(userId, "connector_consent_revoked")).toBe(2);
      expect(await tracked(userId, "connector_consent_revoked")).toBe(2);
    });

    it("leaves another person's consent, grant and moves through the same adapter alone", async () => {
      const [mine, theirs] = [await sample(), await sample()];
      const theirGrant = await grantAccess(theirs, terms(), WORDS, { now: T0 });
      const theirMove = await plan(theirs);
      const theirProposal = await plan(theirs, 100, { grant: { id: theirGrant, grantee: CLAUDE } });
      await plan(mine);

      await expect(revokeConsent(mine, ADAPTER, { now: T0 })).resolves.toBe(true);
      // Their grant's id, as me: nothing of theirs is found, stamped or cancelled.
      await expect(revokeGrant(mine, theirGrant, { now: T0 })).resolves.toBe(false);

      expect(await consentCovers(theirs, connectorById(ADAPTER)!)).toBe(true);
      expect(await liveGrant(theirs, theirGrant, { now: T0 })).toMatchObject({ id: theirGrant });
      expect((await row(theirMove.id)).status).toBe("awaiting_yes");
      expect((await row(theirProposal.id)).status).toBe("awaiting_yes");
      expect(await audited(theirs, "connector_consent_revoked")).toBe(0);
    });
  });

  describe("many at once", () => {
    it("eight plans under a grant of two moves a day: two are written", async () => {
      const userId = await sample();
      const claude = await grantAccess(userId, terms({ maxMovesPerDay: 2 }), WORDS, { now: T0 });
      const grant = { id: claude, grantee: CLAUDE };
      const asked = await Promise.allSettled(
        Array.from({ length: 8 }, () => plan(userId, 100, { grant })),
      );
      const planned = asked.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      expect(planned).toHaveLength(2);
      expect(reasonsOf(asked)).toEqual(Array.from({ length: 6 }, () => "over_grant"));
      expect(await system().connectorAction.count({ where: { userId } })).toBe(2);
      // What was written is within the grant: the person can say yes to both.
      for (const one of planned) {
        await expect(answerAction(userId, one.id, yes(one), { now: T0 })).resolves.toBe("approved");
      }
    });

    it("ten plans with one key: one plan, one row, one audit row", async () => {
      const userId = await sample();
      const key = crypto.randomUUID();
      const asked = await Promise.all(Array.from({ length: 10 }, () => plan(userId, 700, { key })));
      expect(new Set(asked.map((one) => one.id)).size).toBe(1);
      expect(await system().connectorAction.count({ where: { userId } })).toBe(1);
      expect(await audited(userId, "connector_action_planned")).toBe(1);
    });

    it("ten yeses on ten moves: the day's count is never passed", async () => {
      const userId = await sample();
      const plans = [];
      for (let i = 0; i < 10; i += 1) plans.push(await plan(userId, 100 + i));
      const answers = await Promise.allSettled(
        plans.map((one) => answerAction(userId, one.id, yes(one), { now: T0 })),
      );
      expect(answers.filter((a) => a.status === "fulfilled")).toHaveLength(CONNECTOR_DAILY_ACTIONS);
      expect(reasonsOf(answers)).toEqual(
        Array.from({ length: 10 - CONNECTOR_DAILY_ACTIONS }, () => "daily_count"),
      );
      expect(await system().connectorAction.count({ where: { userId, status: "approved" } })).toBe(
        CONNECTOR_DAILY_ACTIONS,
      );
    });

    it("three yeses that together pass the day's amount: one is refused", async () => {
      const userId = await sample();
      const each = Math.floor(CONNECTOR_DAILY_CENTS / 2) - 1000;
      const plans = [await plan(userId, each), await plan(userId, each), await plan(userId, each)];
      const answers = await Promise.allSettled(
        plans.map((one) => answerAction(userId, one.id, yes(one), { now: T0 })),
      );
      expect(answers.filter((a) => a.status === "fulfilled")).toHaveLength(2);
      expect(reasonsOf(answers)).toEqual(["daily_amount"]);
    });

    it("two runners on a day's worth and one more, approved days apart: the adapter acts on a day's worth", async () => {
      const userId = await sample();
      // Yeses given over a week while nothing ran: none of them counted another.
      const due = [];
      for (let i = 0; i <= CONNECTOR_DAILY_ACTIONS; i += 1) {
        const details = { to: "Savings", amountCents: 100 + i };
        const at = new Date(T0.getTime() - (i + 2) * DAY);
        due.push(
          await system().connectorAction.create({
            data: {
              userId,
              connectorId: ADAPTER,
              kind: "move_own_money",
              status: "approved",
              amountCents: 100 + i,
              approvedCents: 100 + i,
              approvedAt: at,
              runAt: at,
              summary: "Move",
              steps: [],
              details,
              fingerprint: fingerprintOf(
                ADAPTER,
                { kind: "move_own_money", amountCents: 100 + i, details },
                null,
              ),
              idempotencyKey: crypto.randomUUID(),
              expiresAt: new Date(T0.getTime() + DAY),
              createdAt: at,
            },
          }),
        );
      }
      // The adapter is held open until every run has reached it or ended, so no run's saved result
      // is there to be counted: only the stamp each takes under the lock. Without that stamp every
      // one of them reaches the adapter.
      let ended = 0;
      let open = () => {};
      const opened = new Promise<void>((resolve) => {
        open = resolve;
      });
      const arrived = () => {
        if (calls.act.length + ended >= due.length) open();
      };
      hooks.act = async () => {
        arrived();
        await opened;
      };
      const runs = await Promise.all(
        due.map((one) =>
          executeAction(userId, one.id, { now: T0 }).finally(() => {
            ended += 1;
            arrived();
          }),
        ),
      );
      expect(calls.act).toHaveLength(CONNECTOR_DAILY_ACTIONS);
      expect(runs.filter((r) => r === "refused")).toHaveLength(1);
      expect(
        await system().connectorAction.findMany({
          where: { userId, status: "refused" },
          select: { reason: true },
        }),
      ).toEqual([{ reason: "daily_count" }]);
    });
  });
});
