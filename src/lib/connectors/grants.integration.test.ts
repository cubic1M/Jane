import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// An AI's grant (spec step 309) against a real, migrated Postgres: what it lets an AI propose, and
// what it never lets anyone do. An expired, revoked, another person's or another AI's grant is
// refused at plan, at the yes and at the run; a move over the grant's limits is refused before any
// partner is asked; the limits only narrow the caps; revoking writes its audit row first, then
// cancels what the grant proposed that hasn't run; one grant per person and AI is current. An
// outside AI's grant reaches planAction only (callers.test.ts holds the code to it).

vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});
const ON = { production: false, local: true };
const locks = vi.hoisted(() => ({ core: undefined as unknown }));
vi.mock("@/config/real-money", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/real-money")>()),
  get PERMISSION_CORE() {
    return locks.core;
  },
}));
// Each audit row as it's written, so a test can look at the database at that moment.
const audits = vi.hoisted(() => ({ before: null as null | ((event: string) => Promise<void>) }));
vi.mock("@/lib/audit", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...original,
    logAudit: async (...args: Parameters<typeof original.logAudit>) => {
      await audits.before?.(args[1]);
      return original.logAudit(...args);
    },
  };
});
const session = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/lib/session", () => ({
  requireUser: vi.fn(async () => ({ id: session.userId })),
  getCurrentUser: vi.fn(async () => ({ id: session.userId })),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { revokeAccess } from "@/app/settings/connections/actions";
import {
  CONNECTOR_ACTION_CAP_CENTS,
  CONNECTOR_DAILY_ACTIONS,
  CONNECTOR_DAILY_CENTS,
  CONNECTOR_HOLD_MINUTES,
} from "@/config/connectors";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { db } from "@/lib/db";
import { runDueJobs } from "@/lib/jobs";
import { systemDb } from "@/lib/system-db";
import { fakeSandbox, type FakeCalls } from "./__fixtures__/connectors";
import {
  removePeople,
  samplePerson,
  statementTrialPerson,
  trialPerson,
} from "./__fixtures__/people";
import {
  ConsentError,
  connectionsView,
  grantAccess,
  grantConsent,
  liveGrant,
  revokeGrant,
  type GrantTerms,
} from "./consent";
import { grantedMove, type Grant } from "./gate";
import {
  answerAction,
  executeAction,
  fingerprintOf,
  planAction,
  type PlannedAction,
} from "./pipeline";
import { useConnectorsForTests } from "./registry";

const url = process.env.TEST_DATABASE_URL;
const system = () => systemDb("Test: reads what an AI's grant let through", db);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// In the past, so the jobs queue (which runs its handlers at the real time) finds it due.
const T0 = new Date(Date.now() - 3 * DAY);
const afterHold = new Date(T0.getTime() + (CONNECTOR_HOLD_MINUTES.money + 1) * MINUTE);
const MOVE = { to: "Savings", amountCents: 8412 };
// Stands in for the grant screen's words, which are Cameron's (step 307): not real wording.
const WORDS = { version: "test-1", text: "TEST ONLY: stand-in for the grant screen's words." };
const CLAUDE = "claude.ai";
const CHATGPT = "chatgpt.com";

const terms = (over: Partial<GrantTerms> = {}): GrantTerms => ({
  grantee: CLAUDE,
  scopes: ["move_own_money"],
  maxMoveCents: null,
  maxDayCents: null,
  maxMovesPerDay: null,
  expiresAt: new Date(T0.getTime() + 30 * DAY),
  ...over,
});

describe.runIf(url)("an AI's grant", () => {
  const people: string[] = [];
  let calls: FakeCalls;

  // A sample person who has allowed the sandbox adapter: the only kind of person an AI's move can
  // reach today, on sample data, through a sandbox.
  async function sample() {
    const id = await samplePerson(db);
    people.push(id);
    await grantConsent(id, "fake_sandbox", ["move_own_money"], { now: T0 });
    return id;
  }
  const give = (userId: string, over: Partial<GrantTerms> = {}, now = T0) =>
    grantAccess(userId, terms(over), WORDS, { now });
  // An AI's proposal under its grant.
  const propose = (
    userId: string,
    grant: { id: string; grantee: string },
    { cents = 8412, now = T0 }: { cents?: number; now?: Date } = {},
  ) =>
    planAction(
      userId,
      "fake_sandbox",
      { to: "Savings", amountCents: cents },
      { idempotencyKey: crypto.randomUUID(), now, grant },
    );
  // The person's own yes, on exactly what was shown.
  const yes = (userId: string, plan: PlannedAction, now = T0) =>
    answerAction(
      userId,
      plan.id,
      { yes: true, amountCents: plan.amountCents, fingerprint: plan.fingerprint },
      { now },
    );
  const row = (id: string) => system().connectorAction.findUniqueOrThrow({ where: { id } });
  // What a forger would write: the same move under another grant, with its fingerprint to match.
  const fingerprintUnder = (grantId: string) =>
    fingerprintOf(
      "fake_sandbox",
      { kind: "move_own_money", amountCents: 8412, details: MOVE },
      grantId,
    );

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 4).toString("base64")));
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    vi.stubEnv("CONNECTORS_KILLED", "");
    locks.core = ON;
    audits.before = null;
    const fake = fakeSandbox();
    calls = fake.calls;
    useConnectorsForTests([fake.connector]);
  });
  afterEach(() => useConnectorsForTests(null));

  describe("at plan", () => {
    it("refuses an expired, revoked, another person's or another AI's grant, and one that doesn't cover the move", async () => {
      const userId = await sample();
      const other = await sample();
      const claude = await give(userId, { expiresAt: new Date(T0.getTime() + HOUR) });
      const gone = await give(userId, { grantee: CHATGPT });
      await revokeGrant(userId, gone, { now: T0 });
      const theirs = await give(other);
      const readOnly = await give(userId, { grantee: "reader.example", scopes: ["read_accounts"] });
      const later = new Date(T0.getTime() + 2 * HOUR);
      const cases = [
        ["expired", { id: claude, grantee: CLAUDE }, later, "grant_expired"],
        ["revoked", { id: gone, grantee: CHATGPT }, T0, "grant_revoked"],
        ["another person's", { id: theirs, grantee: CLAUDE }, T0, "no_grant"],
        ["another AI's", { id: claude, grantee: CHATGPT }, T0, "no_grant"],
        ["not this move", { id: readOnly, grantee: "reader.example" }, T0, "no_grant"],
        ["made up", { id: "not_a_grant", grantee: CLAUDE }, T0, "no_grant"],
      ] as const;
      for (const [name, grant, now, reason] of cases) {
        await expect(propose(userId, grant, { now }), name).rejects.toMatchObject({ reason });
      }
      expect(await system().connectorAction.count({ where: { userId } })).toBe(0);
      // The live one, by the AI it was given to, plans: and the plan keeps who proposed it.
      await expect(propose(userId, { id: claude, grantee: CLAUDE })).resolves.toMatchObject({
        status: "awaiting_yes",
        grantId: claude,
      });
    });

    it("never reads an adapter consent as a grant", async () => {
      const userId = await sample();
      const consent = await system().connectorConsent.findFirstOrThrow({
        where: { userId, revokedAt: null },
      });
      expect(consent.kind).toBe("connector");
      await expect(liveGrant(userId, consent.id)).resolves.toBe("no_grant");
      await expect(
        propose(userId, { id: consent.id, grantee: "fake_sandbox" }),
      ).rejects.toMatchObject({ reason: "no_grant" });
    });
  });

  describe("at the yes", () => {
    it("refuses a grant that ended since the plan, and ends the move with it", async () => {
      const userId = await sample();
      const claude = await give(userId, { expiresAt: new Date(T0.getTime() + HOUR) });
      const plan = await propose(userId, { id: claude, grantee: CLAUDE });
      await expect(yes(userId, plan, new Date(T0.getTime() + 2 * HOUR))).rejects.toMatchObject({
        reason: "grant_expired",
      });
      expect(await row(plan.id)).toMatchObject({ status: "refused", reason: "grant_expired" });
    });

    it("refuses a revoked grant: the move was cancelled with it, or, caught mid-revoke, refused", async () => {
      const userId = await sample();
      const claude = await give(userId);
      const cancelled = await propose(userId, { id: claude, grantee: CLAUDE });
      const caught = await propose(userId, { id: claude, grantee: CLAUDE });
      // The grant's row is stamped, and the yes arrives before its moves are cancelled.
      await system().connectorConsent.update({
        where: { id: claude },
        data: { revokedAt: T0, revokedReason: "revoked" },
      });
      await expect(yes(userId, caught)).rejects.toMatchObject({ reason: "grant_revoked" });
      expect(await row(caught.id)).toMatchObject({ status: "refused", reason: "grant_revoked" });
      await revokeGrant(userId, claude, { now: T0 });
      await expect(yes(userId, cancelled)).resolves.toBe("cancelled");
      expect(
        await system().job.count({ where: { payload: { path: ["userId"], equals: userId } } }),
      ).toBe(0);
    });

    it("refuses another person's grant, and another AI's swapped in for the one that proposed it", async () => {
      const userId = await sample();
      const other = await sample();
      const claude = await give(userId);
      const chatgpt = await give(userId, { grantee: CHATGPT });
      const theirs = await give(other);
      // Another person's grant written onto the row, the fingerprint made to match: not found.
      const forged = await propose(userId, { id: claude, grantee: CLAUDE });
      const fingerprint = fingerprintUnder(theirs);
      await system().connectorAction.update({
        where: { id: forged.id },
        data: { grantId: theirs, fingerprint },
      });
      await expect(yes(userId, { ...forged, fingerprint })).rejects.toMatchObject({
        reason: "no_grant",
      });
      // Another AI's grant written onto the row: the yes was for who proposed it, so it changed.
      const swapped = await propose(userId, { id: claude, grantee: CLAUDE });
      await system().connectorAction.update({
        where: { id: swapped.id },
        data: { grantId: chatgpt },
      });
      await expect(yes(userId, swapped)).rejects.toMatchObject({ reason: "changed" });
      expect(calls.act).toHaveLength(0);
    });
  });

  describe("at the run", () => {
    async function approved(userId: string, grant: { id: string; grantee: string }) {
      const plan = await propose(userId, grant);
      await expect(yes(userId, plan)).resolves.toBe("approved");
      return plan;
    }

    it("refuses a grant that expired during the hold", async () => {
      const userId = await sample();
      const claude = await give(userId, { expiresAt: new Date(T0.getTime() + 2 * HOUR) });
      const plan = await approved(userId, { id: claude, grantee: CLAUDE });
      await expect(executeAction(userId, plan.id, { now: afterHold })).resolves.toBe("refused");
      expect(await row(plan.id)).toMatchObject({ status: "refused", reason: "grant_expired" });
      expect(calls.act).toHaveLength(0);
    });

    it("never runs a move whose grant was revoked: cancelled with it, or refused if caught mid-revoke", async () => {
      const userId = await sample();
      const claude = await give(userId);
      const cancelled = await approved(userId, { id: claude, grantee: CLAUDE });
      const caught = await approved(userId, { id: claude, grantee: CLAUDE });
      await system().connectorConsent.update({
        where: { id: claude },
        data: { revokedAt: T0, revokedReason: "revoked" },
      });
      await expect(executeAction(userId, caught.id, { now: afterHold })).resolves.toBe("refused");
      expect(await row(caught.id)).toMatchObject({ status: "refused", reason: "grant_revoked" });
      await revokeGrant(userId, claude, { now: T0 });
      expect(await row(cancelled.id)).toMatchObject({
        status: "cancelled",
        reason: "grant_revoked",
      });
      await runDueJobs({ now: afterHold, userIds: [userId] });
      expect(calls.act).toHaveLength(0);
    });

    it("refuses another person's grant on a forged approved move, and another AI's swapped in", async () => {
      const userId = await sample();
      const other = await sample();
      const claude = await give(userId);
      const chatgpt = await give(userId, { grantee: CHATGPT });
      const theirs = await give(other);
      const forged = await approved(userId, { id: claude, grantee: CLAUDE });
      await system().connectorAction.update({
        where: { id: forged.id },
        data: { grantId: theirs, fingerprint: fingerprintUnder(theirs) },
      });
      await expect(executeAction(userId, forged.id, { now: afterHold })).resolves.toBe("refused");
      expect(await row(forged.id)).toMatchObject({ reason: "no_grant" });
      const swapped = await approved(userId, { id: claude, grantee: CLAUDE });
      await system().connectorAction.update({
        where: { id: swapped.id },
        data: { grantId: chatgpt },
      });
      await expect(executeAction(userId, swapped.id, { now: afterHold })).resolves.toBe("refused");
      expect(await row(swapped.id)).toMatchObject({ reason: "changed" });
      expect(calls.act).toHaveLength(0);
    });

    it("runs a live grant's move inside that grant, after the person's own yes", async () => {
      // The grant the lock holds while the adapter acts, as a partner's own client would read it.
      const held: Grant[] = [];
      const fake = fakeSandbox({
        act: async (_draft, context) => {
          held.push(grantedMove("fake_sandbox"));
          calls.act.push(context);
          return {
            externalRef: `ext_${context.actionId}`,
            state: "pending",
            cancelUntil: null,
            note: "Sent",
          };
        },
      });
      useConnectorsForTests([fake.connector]);
      const userId = await sample();
      const claude = await give(userId);
      const plan = await propose(userId, { id: claude, grantee: CLAUDE });
      // A plan alone never runs: the AI can propose, and only the person says yes.
      await expect(executeAction(userId, plan.id, { now: afterHold })).resolves.toBe("skipped");
      expect(
        await system().job.count({ where: { payload: { path: ["actionId"], equals: plan.id } } }),
      ).toBe(0);
      await yes(userId, plan);
      await expect(executeAction(userId, plan.id, { now: afterHold })).resolves.toBe(
        "partner_pending",
      );
      expect(calls.act).toEqual([
        expect.objectContaining({ actionId: plan.id, aiGrantId: claude }),
      ]);
      // It names the adapter, this move, this person and the AI's grant that proposed it.
      expect(held).toEqual([
        { connectorId: "fake_sandbox", actionId: plan.id, userId, aiGrantId: claude },
      ]);
    });
  });

  describe("its limits", () => {
    it("refuse a move over them at plan, before anything is written or any partner asked", async () => {
      const userId = await sample();
      const perMove = await give(userId, { maxMoveCents: 5000 });
      await expect(propose(userId, { id: perMove, grantee: CLAUDE })).rejects.toMatchObject({
        reason: "over_grant",
      });
      const perDay = await give(userId, { grantee: CHATGPT, maxMovesPerDay: 2 });
      const chatgpt = { id: perDay, grantee: CHATGPT };
      await propose(userId, chatgpt, { cents: 100 });
      await propose(userId, chatgpt, { cents: 100 });
      await expect(propose(userId, chatgpt, { cents: 100 })).rejects.toMatchObject({
        reason: "over_grant",
      });
      const cents = await give(userId, { grantee: "cents.example", maxDayCents: 10_000 });
      const capped = { id: cents, grantee: "cents.example" };
      await propose(userId, capped, { cents: 6000 });
      await expect(propose(userId, capped, { cents: 5000 })).rejects.toMatchObject({
        reason: "over_grant",
      });
      expect(await system().connectorAction.count({ where: { userId } })).toBe(3);
      expect(calls.act).toHaveLength(0);
    });

    it("are checked again at the run, before the partner is asked", async () => {
      const userId = await sample();
      const claude = await give(userId, { maxMovesPerDay: 1 });
      const plan = await propose(userId, { id: claude, grantee: CLAUDE });
      await yes(userId, plan);
      // A second move under the grant, already approved, written straight into the table.
      await system().connectorAction.create({
        data: {
          userId,
          connectorId: "fake_sandbox",
          kind: "move_own_money",
          status: "approved",
          amountCents: 100,
          approvedCents: 100,
          approvedAt: T0,
          runAt: afterHold,
          summary: "Move",
          steps: [],
          details: {},
          fingerprint: "f",
          idempotencyKey: crypto.randomUUID(),
          grantId: claude,
          expiresAt: afterHold,
        },
      });
      await expect(executeAction(userId, plan.id, { now: afterHold })).resolves.toBe("refused");
      expect(await row(plan.id)).toMatchObject({ reason: "over_grant" });
      expect(calls.act).toHaveLength(0);
    });

    it("only narrow the caps: a grant can't allow more than the pipeline does", async () => {
      const userId = await sample();
      const wide = await give(userId, {
        maxMoveCents: CONNECTOR_ACTION_CAP_CENTS * 10,
        maxDayCents: CONNECTOR_DAILY_CENTS * 10,
        maxMovesPerDay: CONNECTOR_DAILY_ACTIONS * 10,
      });
      const ai = { id: wide, grantee: CLAUDE };
      await expect(
        propose(userId, ai, { cents: CONNECTOR_ACTION_CAP_CENTS + 1 }),
      ).rejects.toMatchObject({ reason: "over_cap" });
      // Up to the day's cents, then nothing more.
      const most = CONNECTOR_DAILY_CENTS / CONNECTOR_ACTION_CAP_CENTS;
      for (let i = 0; i < most; i++)
        await propose(userId, ai, { cents: CONNECTOR_ACTION_CAP_CENTS });
      await expect(propose(userId, ai, { cents: 1 })).rejects.toMatchObject({
        reason: "daily_amount",
      });
      // And the day's count.
      const other = await sample();
      const many = await give(other, { maxMovesPerDay: CONNECTOR_DAILY_ACTIONS * 10 });
      for (let i = 0; i < CONNECTOR_DAILY_ACTIONS; i++) {
        await propose(other, { id: many, grantee: CLAUDE }, { cents: 1 });
      }
      await expect(
        propose(other, { id: many, grantee: CLAUDE }, { cents: 1 }),
      ).rejects.toMatchObject({ reason: "daily_count" });
      // The page shows what it may really do: its own limit where it's narrower, the cap otherwise.
      const narrow = await give(other, { grantee: CHATGPT, maxMoveCents: 2500 });
      const shown = (await connectionsView(other, { now: T0 })).grants;
      expect(shown.find((g) => g.id === narrow)?.limits).toEqual({
        perMoveCents: 2500,
        perDayCents: CONNECTOR_DAILY_CENTS,
        movesPerDay: CONNECTOR_DAILY_ACTIONS,
      });
      expect(shown.find((g) => g.id === many)?.limits.movesPerDay).toBe(CONNECTOR_DAILY_ACTIONS);
    });

    it("must be whole numbers of 0 or more, with an end date to come, words, and no legal scope", async () => {
      const userId = await sample();
      const refused = [
        [{ maxMoveCents: -1 }, null, "bad_grant"],
        [{ maxDayCents: 10.5 }, null, "bad_grant"],
        [{ maxMovesPerDay: Number.NaN }, null, "bad_grant"],
        [{ expiresAt: T0 }, null, "bad_grant"],
        [{ grantee: "not a host" }, null, "bad_grant"],
        [{ scopes: [] }, null, "scopes"],
        [{ scopes: ["made_up"] }, null, "scopes"],
        [{ scopes: ["ach_debit_authorization"] }, null, "scopes"],
        [{}, { version: "", text: "" }, "needs_text"],
      ] as const;
      for (const [over, words, reason] of refused) {
        await expect(
          grantAccess(userId, terms(over as Partial<GrantTerms>), words ?? WORDS, { now: T0 }),
          JSON.stringify(over),
        ).rejects.toMatchObject({ reason });
      }
      await expect(grantAccess(userId, terms(), null, { now: T0 })).rejects.toThrow(ConsentError);
      expect(await system().connectorConsent.count({ where: { userId, kind: "grant" } })).toBe(0);
    });
  });

  describe("revoking", () => {
    it("writes its audit row first, then cancels what hasn't run and leaves what reached the partner", async () => {
      const userId = await sample();
      const claude = await give(userId);
      const ai = { id: claude, grantee: CLAUDE };
      const waiting = await propose(userId, ai);
      const inHold = await propose(userId, ai);
      await yes(userId, inHold);
      const sent = await propose(userId, ai);
      await yes(userId, sent);
      await expect(executeAction(userId, sent.id, { now: afterHold })).resolves.toBe(
        "partner_pending",
      );
      // What the database held when the audit row was written: each move read by its own id.
      let atAudit: { grant: Date | null; waiting: string; inHold: string } | null = null;
      audits.before = async (event) => {
        if (event !== "connector_consent_revoked") return;
        const grant = await system().connectorConsent.findUniqueOrThrow({ where: { id: claude } });
        const [first, second] = await Promise.all([row(waiting.id), row(inHold.id)]);
        atAudit = { grant: grant.revokedAt, waiting: first.status, inHold: second.status };
      };
      // Whatever the switches say: the core off and every adapter killed.
      locks.core = undefined;
      vi.stubEnv("KILL_CONNECTORS", "1");
      await expect(revokeGrant(userId, claude, { now: afterHold })).resolves.toBe(true);
      expect(atAudit).toEqual({ grant: null, waiting: "awaiting_yes", inHold: "approved" });
      expect(await row(waiting.id)).toMatchObject({ status: "cancelled", reason: "grant_revoked" });
      expect(await row(inHold.id)).toMatchObject({ status: "cancelled", reason: "grant_revoked" });
      expect(await row(sent.id)).toMatchObject({ status: "partner_pending" });
      expect(
        await system().connectorConsent.findUniqueOrThrow({ where: { id: claude } }),
      ).toMatchObject({ revokedReason: "revoked" });
      // Once: a second tap finds nothing live and writes nothing more.
      await expect(revokeGrant(userId, claude, { now: afterHold })).resolves.toBe(false);
      const revoked = await system().auditLog.findMany({
        where: { targetId: userId, event: "connector_consent_revoked" },
      });
      expect(revoked).toHaveLength(1);
      expect(revoked[0]!.metadata).toMatchObject({ kind: "grant", grantee: CLAUDE });
      expect(calls.act).toHaveLength(1);
    });

    it("can't take back someone else's grant, from the page or the code", async () => {
      const victim = await sample();
      const attacker = await sample();
      const theirs = await give(victim);
      const plan = await propose(victim, { id: theirs, grantee: CLAUDE });
      session.userId = attacker;
      const form = new FormData();
      form.append("grantId", theirs);
      await revokeAccess(form);
      await expect(revokeGrant(attacker, theirs, { now: T0 })).resolves.toBe(false);
      expect(await liveGrant(victim, theirs, { now: T0 })).toMatchObject({ id: theirs });
      expect(await row(plan.id)).toMatchObject({ status: "awaiting_yes" });
      // Their own tap on the page takes it back.
      session.userId = victim;
      await revokeAccess(form);
      await expect(liveGrant(victim, theirs)).resolves.toBe("grant_revoked");
      expect(await row(plan.id)).toMatchObject({ status: "cancelled" });
    });
  });

  describe("one current grant per person and AI", () => {
    it("new terms are a new row: the old one is stamped replaced and what it proposed stops", async () => {
      const userId = await sample();
      const first = await give(userId);
      const chatgpt = await give(userId, { grantee: CHATGPT });
      const plan = await propose(userId, { id: first, grantee: CLAUDE });
      const second = await give(userId, { maxMoveCents: 1000 }, new Date(T0.getTime() + MINUTE));
      expect(second).not.toBe(first);
      const rows = await system().connectorConsent.findMany({
        where: { userId, kind: "grant", grantee: CLAUDE },
        orderBy: { grantedAt: "asc" },
      });
      expect(rows.map((r) => [r.id, r.revokedReason])).toEqual([
        [first, "replaced"],
        [second, null],
      ]);
      expect(await row(plan.id)).toMatchObject({ status: "cancelled", reason: "grant_replaced" });
      // Another AI's grant is its own.
      await expect(liveGrant(userId, chatgpt)).resolves.toMatchObject({ grantee: CHATGPT });
    });

    it("stays one when the same grant is tapped several times at once", async () => {
      const userId = await sample();
      // One writer at a time for a person (consent.ts's oneWriter): every tap goes through, none
      // is lost to a deadlock.
      const taps = await Promise.allSettled(Array.from({ length: 8 }, () => give(userId)));
      expect(taps.map((tap) => tap.status)).toEqual(Array(8).fill("fulfilled"));
      const ids = taps.flatMap((tap) => (tap.status === "fulfilled" ? [tap.value] : []));
      const live = await system().connectorConsent.findMany({
        where: { userId, kind: "grant", grantee: CLAUDE, revokedAt: null },
        select: { id: true },
      });
      expect(live).toHaveLength(1);
      expect(ids).toContain(live[0]!.id);
      // Every other tap's grant reads as replaced, and refuses like a revoked one.
      for (const id of ids.filter((id) => id !== live[0]!.id)) {
        await expect(liveGrant(userId, id)).resolves.toBe("grant_revoked");
      }
      expect(await system().connectorConsent.count({ where: { userId, kind: "grant" } })).toBe(8);
    });

    it("stops the old grant's proposals when it's replaced, in the same step as the new one", async () => {
      const userId = await sample();
      const first = await give(userId);
      const ai = { id: first, grantee: CLAUDE };
      const waiting = await propose(userId, ai);
      const inHold = await propose(userId, ai);
      await yes(userId, inHold);
      // Several taps at once on new terms: whichever lands first cancels both, once.
      const taps = await Promise.allSettled(
        Array.from({ length: 4 }, () => give(userId, { maxMoveCents: 1000 })),
      );
      expect(taps.map((tap) => tap.status)).toEqual(Array(4).fill("fulfilled"));
      for (const id of [waiting.id, inHold.id]) {
        expect(await row(id)).toMatchObject({ status: "cancelled", reason: "grant_replaced" });
      }
      await runDueJobs({ now: afterHold, userIds: [userId] });
      expect(calls.act).toHaveLength(0);
    });
  });

  it("is never given to a trial person, whatever is on or off, and to nobody while the core is off", async () => {
    const userId = await sample();
    const trial = await trialPerson(db);
    const ownStatement = await statementTrialPerson(db);
    people.push(trial, ownStatement);
    for (const core of [ON, undefined]) {
      locks.core = core;
      // Who it is comes before the switch: their reason is theirs either way.
      for (const id of [trial, ownStatement]) {
        await expect(give(id), `${id} ${String(core)}`).rejects.toMatchObject({ reason: "trial" });
      }
    }
    await expect(give(userId)).rejects.toMatchObject({ reason: "off" });
    const granted = await system().connectorConsent.count({
      where: { userId: { in: [trial, ownStatement, userId] }, kind: "grant" },
    });
    expect(granted).toBe(0);
    locks.core = ON;
    expect(typeof (await give(userId))).toBe("string");
  });

  it("writes no audit metadata key or analytics property that names a token or an authorization", async () => {
    const userId = await sample();
    const claude = await give(userId);
    const plan = await propose(userId, { id: claude, grantee: CLAUDE });
    await yes(userId, plan);
    await executeAction(userId, plan.id, { now: afterHold });
    await propose(userId, { id: claude, grantee: CLAUDE });
    await revokeGrant(userId, claude, { now: afterHold });
    const [audit, analytics] = await Promise.all([
      system().auditLog.findMany({
        where: { targetId: userId },
        select: { event: true, metadata: true },
      }),
      system().analyticsEvent.findMany({
        where: { userId },
        select: { name: true, properties: true },
      }),
    ]);
    const events = audit.map((a) => a.event);
    for (const event of [
      "connector_consent_granted",
      "connector_action_planned",
      "connector_action_approved",
      "connector_action_executed",
      "connector_consent_revoked",
    ]) {
      expect(events).toContain(event);
    }
    const keys = [
      ...audit.flatMap((a) => Object.keys((a.metadata ?? {}) as object)),
      ...analytics.flatMap((a) => Object.keys((a.properties ?? {}) as object)),
    ];
    expect(keys.length).toBeGreaterThan(10);
    expect(
      keys.filter((key) => /token|authori[sz]ation|secret|password|credential|api_?key/i.test(key)),
    ).toEqual([]);
  });
});
