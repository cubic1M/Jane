import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The account's acceptance tests (spec step 309): the safety rails, held in code and checked against
// a real, migrated Postgres. Every lock is a constant in code and shut there (registry.test.ts and
// src/gates/money-switches.test.ts pin them); each is opened here only, by mocking it, to show what
// it guards. Restored from b4adeb942 (Lean cut 8, #2473) and reshaped for the account.
//
// 1. A real move runs only with every lock open (the core's own switch, REAL_CONNECTORS,
//    CONCIERGE_ACTIONS.realAccounts, REAL_MONEY_MOVEMENT, REAL_TRADING, KILL_CONNECTORS and
//    CONNECTORS_KILLED), can't be planned while any is shut, never runs on a plan alone and needs
//    that exact amount and move.
// 2. A trial person never reaches an adapter that calls a company's sandbox, and sample data never
//    reaches a real one. The trial check comes first, before any switch, and holds at the plan, the
//    yes, the run and a cancel at the partner.
// 3. Each move runs once, however many taps and runners arrive together.
// 4. A personalized investment or tax recommendation for a real person, an AI's proposed buy
//    included, waits for HUMAN_REVIEW_READY.

vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});
const locks = vi.hoisted(() => ({
  core: undefined as unknown,
  real: [] as string[],
  money: false,
  trading: false,
  review: false,
  actions: false,
}));
vi.mock("@/config/real-money", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/real-money")>()),
  get PERMISSION_CORE() {
    return locks.core;
  },
  get REAL_CONNECTORS() {
    return locks.real;
  },
  get REAL_MONEY_MOVEMENT() {
    return locks.money;
  },
  get REAL_TRADING() {
    return locks.trading;
  },
  get HUMAN_REVIEW_READY() {
    return locks.review;
  },
}));
vi.mock("@/config/concierge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/concierge")>()),
  CONCIERGE_ACTIONS: {
    get realAccounts() {
      return locks.actions;
    },
    demo: true,
  },
}));

import { CONNECTOR_HOLD_MINUTES } from "@/config/connectors";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { db } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import { fakeConnector, fakeSandbox, fakeTwin, type FakeCalls } from "./__fixtures__/connectors";
import {
  realPerson,
  removePeople,
  samplePerson,
  statementTrialPerson,
  trialPerson,
} from "./__fixtures__/people";
import { connectionsView, grantAccess, grantConsent } from "./consent";
import {
  ConnectorRefused,
  answerAction,
  cancelAction,
  executeAction,
  fingerprintOf,
  planAction,
  type PlannedAction,
} from "./pipeline";
import { useConnectorsForTests } from "./registry";

const url = process.env.TEST_DATABASE_URL;
const system = () => systemDb("Test: checks what the safety rails let through", db);
const MINUTE = 60 * 1000;
const T0 = new Date(Date.now() - 3 * 24 * 60 * MINUTE);
const afterHold = new Date(T0.getTime() + (CONNECTOR_HOLD_MINUTES.money + 1) * MINUTE);
const MOVE = { to: "Savings", amountCents: 8412 };
// Stands in for the grant screen's words, which are Cameron's: not real wording.
const WORDS = { version: "test-1", text: "TEST ONLY: stand-in for the grant screen's words." };

describe.runIf(url)("the permission core's safety rails", () => {
  const people: string[] = [];
  let calls: FakeCalls;
  let orderCalls: FakeCalls;

  // Every lock open, in a test only: the core here, the adapters listed, real moves and orders on,
  // and a qualified reviewer in place.
  const allOn = () => {
    locks.core = { production: false, local: true };
    locks.real = ["fake_transfers", "fake_orders", "fake_advice"];
    locks.money = true;
    locks.trading = true;
    locks.review = true;
    locks.actions = true;
  };
  const allShut = () => {
    locks.core = undefined;
    locks.real = [];
    locks.money = false;
    locks.trading = false;
    locks.review = false;
    locks.actions = false;
  };

  async function person(kind: "real" | "sample" | "trial" | "statement") {
    const make = {
      real: realPerson,
      sample: samplePerson,
      trial: trialPerson,
      statement: statementTrialPerson,
    }[kind];
    const id = await make(db);
    people.push(id);
    return id;
  }

  // A real account with consent and an approved move, made while every lock was open.
  async function approvedMove(connectorId = "fake_transfers", request = MOVE) {
    allOn();
    const userId = await person("real");
    await grantConsent(userId, connectorId, ["move_own_money"], { now: T0 });
    const planned = await planAction(userId, connectorId, request, {
      idempotencyKey: crypto.randomUUID(),
      now: T0,
    });
    await answerAction(
      userId,
      planned.id,
      { yes: true, amountCents: planned.amountCents, fingerprint: planned.fingerprint },
      { now: T0 },
    );
    return { userId, id: planned.id, planned };
  }

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 2).toString("base64")));
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    vi.stubEnv("CONNECTORS", "");
    vi.stubEnv("CONNECTORS_KILLED", "");
    allShut();
    const fake = fakeConnector();
    const orders = fakeConnector({
      id: "fake_orders",
      name: "Fake Orders",
      category: "investing",
      movesMoney: false,
      trades: true,
    });
    calls = fake.calls;
    orderCalls = orders.calls;
    useConnectorsForTests([fake.connector, orders.connector]);
  });
  afterEach(() => useConnectorsForTests(null));

  describe("1. real money on a real account", () => {
    // Each lock, shut on its own after an all-open yes, the adapter it guards, and its reason.
    const LOCKS = [
      ["the core's own switch", () => (locks.core = { production: true, local: false })],
      ["REAL_CONNECTORS", () => (locks.real = [])],
      ["CONCIERGE_ACTIONS.realAccounts", () => (locks.actions = false)],
      ["REAL_MONEY_MOVEMENT", () => (locks.money = false)],
      ["REAL_TRADING", () => (locks.trading = false), "fake_orders"],
      ["KILL_CONNECTORS", () => vi.stubEnv("KILL_CONNECTORS", "1")],
      ["CONNECTORS_KILLED", () => vi.stubEnv("CONNECTORS_KILLED", "fake_transfers,fake_orders")],
    ] as const;
    const REASONS: Record<(typeof LOCKS)[number][0], string> = {
      "the core's own switch": "off",
      REAL_CONNECTORS: "switched_off",
      "CONCIERGE_ACTIONS.realAccounts": "no_real_actions",
      REAL_MONEY_MOVEMENT: "no_real_money",
      REAL_TRADING: "no_real_trading",
      KILL_CONNECTORS: "killed",
      CONNECTORS_KILLED: "killed",
    };

    it("moves only with every lock open", async () => {
      for (const [name, shut, adapter = "fake_transfers"] of LOCKS) {
        const { userId, id } = await approvedMove(adapter);
        shut();
        await expect(executeAction(userId, id, { now: afterHold }), name).resolves.toBe("refused");
        const row = await system().connectorAction.findUniqueOrThrow({ where: { id } });
        expect(row.reason, name).toBe(REASONS[name]);
        vi.stubEnv("KILL_CONNECTORS", "");
        vi.stubEnv("CONNECTORS_KILLED", "");
      }
      expect(calls.act).toHaveLength(0);
      expect(orderCalls.act).toHaveLength(0);
      const { userId, id } = await approvedMove();
      await expect(executeAction(userId, id, { now: afterHold })).resolves.toBe("partner_pending");
      expect(calls.act).toHaveLength(1);
      const order = await approvedMove("fake_orders");
      await expect(executeAction(order.userId, order.id, { now: afterHold })).resolves.toBe(
        "partner_pending",
      );
      expect(orderCalls.act).toHaveLength(1);
    });

    it("can't even be planned while any lock in front of it is shut", async () => {
      allOn();
      const userId = await person("real");
      await grantConsent(userId, "fake_transfers", ["move_own_money"], { now: T0 });
      await grantConsent(userId, "fake_orders", ["move_own_money"], { now: T0 });
      for (const [name, shut, adapter = "fake_transfers"] of LOCKS) {
        allOn();
        shut();
        await expect(
          planAction(userId, adapter, MOVE, { idempotencyKey: crypto.randomUUID(), now: T0 }),
          name,
        ).rejects.toMatchObject({ reason: REASONS[name] });
        vi.stubEnv("KILL_CONNECTORS", "");
        vi.stubEnv("CONNECTORS_KILLED", "");
      }
      // And as the code stands, every lock shut: nothing can even be allowed.
      allShut();
      await expect(
        planAction(userId, "fake_transfers", MOVE, { idempotencyKey: "a", now: T0 }),
      ).rejects.toMatchObject({ reason: "off" });
      expect(await system().connectorAction.count({ where: { userId } })).toBe(0);
    });

    it("needs the person's yes: never runs on a plan alone, even forged to approved", async () => {
      allOn();
      const userId = await person("real");
      await grantConsent(userId, "fake_transfers", ["move_own_money"], { now: T0 });
      const planned = await planAction(userId, "fake_transfers", MOVE, {
        idempotencyKey: crypto.randomUUID(),
        now: T0,
      });
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe("skipped");
      // Forged straight to approved in the database: the yes's amount isn't there.
      await system().connectorAction.update({
        where: { id: planned.id },
        data: { status: "approved", runAt: T0, approvedAt: T0 },
      });
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe("refused");
      expect(calls.act).toHaveLength(0);
    });

    it("needs that exact amount and move", async () => {
      allOn();
      const userId = await person("real");
      await grantConsent(userId, "fake_transfers", ["move_own_money"], { now: T0 });
      const planned = await planAction(userId, "fake_transfers", MOVE, {
        idempotencyKey: crypto.randomUUID(),
        now: T0,
      });
      const other = fingerprintOf("fake_transfers", {
        kind: "move_own_money",
        amountCents: 8412,
        details: { to: "Someone Else", amountCents: 8412 },
      });
      for (const wrong of [
        { amountCents: 8413, fingerprint: planned.fingerprint },
        { amountCents: 8412, fingerprint: other },
      ]) {
        await expect(
          answerAction(userId, planned.id, { yes: true, ...wrong }, { now: T0 }),
        ).rejects.toThrow(ConnectorRefused);
      }
      // A yes, then the amount raised behind it: refused when it comes to run.
      await answerAction(
        userId,
        planned.id,
        { yes: true, amountCents: planned.amountCents, fingerprint: planned.fingerprint },
        { now: T0 },
      );
      await system().connectorAction.update({
        where: { id: planned.id },
        data: { amountCents: 84_120 },
      });
      await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe("refused");
      expect(calls.act).toHaveLength(0);
    });
  });

  describe("2. trial people and sample data", () => {
    it("a trial person is refused a real adapter and a sandbox one, even on sample data, and gets a twin", async () => {
      allOn();
      useConnectorsForTests([
        fakeConnector().connector,
        fakeSandbox().connector,
        fakeTwin().connector,
      ]);
      const trial = await person("trial");
      for (const adapter of ["fake_transfers", "fake_sandbox"]) {
        await expect(
          grantConsent(trial, adapter, ["move_own_money"]),
          adapter,
        ).rejects.toMatchObject({ reason: "trial" });
        await expect(
          planAction(trial, adapter, MOVE, { idempotencyKey: `t-${adapter}`, now: T0 }),
          adapter,
        ).rejects.toMatchObject({ reason: "trial" });
      }
      await grantConsent(trial, "fake_twin", ["move_own_money"], { now: T0 });
      await expect(
        planAction(trial, "fake_twin", MOVE, { idempotencyKey: "t-twin", now: T0 }),
      ).resolves.toMatchObject({ status: "awaiting_yes" });
    });

    it("someone trying Jane with their own statement is refused even a twin", async () => {
      allOn();
      useConnectorsForTests([fakeTwin().connector]);
      const statement = await person("statement");
      await expect(grantConsent(statement, "fake_twin", ["move_own_money"])).rejects.toMatchObject({
        reason: "trial",
      });
      await expect(
        planAction(statement, "fake_twin", MOVE, { idempotencyKey: "s", now: T0 }),
      ).rejects.toMatchObject({ reason: "trial" });
    });

    // A move written straight into the table, as nothing in the pipeline would for this person:
    // consent, the yes's amount and a fingerprint to match, in the status given.
    async function forgedMove(userId: string, adapter: string, data: object) {
      const draft = { kind: "move_own_money", amountCents: 8412, details: MOVE };
      await system().connectorConsent.create({
        data: { userId, connectorId: adapter, scopes: ["move_own_money"] },
      });
      return system().connectorAction.create({
        data: {
          userId,
          connectorId: adapter,
          kind: "move_own_money",
          amountCents: 8412,
          approvedCents: 8412,
          approvedAt: T0,
          runAt: T0,
          summary: "Move",
          steps: [],
          details: MOVE,
          fingerprint: fingerprintOf(adapter, draft),
          idempotencyKey: crypto.randomUUID(),
          expiresAt: afterHold,
          status: "approved",
          ...data,
        },
      });
    }
    const rowOf = (id: string) => system().connectorAction.findUniqueOrThrow({ where: { id } });

    it("a forged, approved move for a trial person is refused at the last check, at a real adapter, a sandbox and, for their own statement, a twin", async () => {
      allOn();
      const fakes = [fakeConnector(), fakeSandbox(), fakeTwin()];
      useConnectorsForTests(fakes.map((fake) => fake.connector));
      const cases = [
        ["trial", "fake_transfers"],
        ["trial", "fake_sandbox"],
        ["statement", "fake_transfers"],
        ["statement", "fake_sandbox"],
        ["statement", "fake_twin"],
      ] as const;
      for (const [kind, adapter] of cases) {
        const who = await person(kind);
        const forged = await forgedMove(who, adapter, {});
        await expect(
          executeAction(who, forged.id, { now: afterHold }),
          `${kind} at ${adapter}`,
        ).resolves.toBe("refused");
        expect((await rowOf(forged.id)).reason, `${kind} at ${adapter}`).toBe("trial");
      }
      for (const fake of fakes) expect(fake.calls.act).toHaveLength(0);
      // The same row for a trial person on sample data at a twin runs: the twin calls nobody.
      const trial = await person("trial");
      const twin = await forgedMove(trial, "fake_twin", {});
      await expect(executeAction(trial, twin.id, { now: afterHold })).resolves.toBe(
        "partner_pending",
      );
      expect(fakes[2]!.calls.act).toHaveLength(1);
    });

    it("the trial check comes first: with every switch shut or the adapters killed, the reason is still theirs", async () => {
      const fakes = [fakeConnector(), fakeSandbox()];
      useConnectorsForTests(fakes.map((fake) => fake.connector));
      const shut = [
        ["every lock shut", null],
        ["KILL_CONNECTORS", "1"],
        ["CONNECTORS_KILLED", "fake_sandbox"],
      ] as const;
      for (const [name, value] of shut) {
        if (value === null) allShut();
        else {
          allOn();
          vi.stubEnv(name, value);
        }
        const trial = await person("trial");
        await expect(
          planAction(trial, "fake_sandbox", MOVE, { idempotencyKey: crypto.randomUUID(), now: T0 }),
          name,
        ).rejects.toMatchObject({ reason: "trial" });
        await expect(
          grantConsent(trial, "fake_sandbox", ["move_own_money"]),
          name,
        ).rejects.toMatchObject({ reason: "trial" });
        const forged = await forgedMove(trial, "fake_sandbox", {});
        await expect(executeAction(trial, forged.id, { now: afterHold }), name).resolves.toBe(
          "refused",
        );
        expect((await rowOf(forged.id)).reason, name).toBe("trial");
        vi.stubEnv("KILL_CONNECTORS", "");
        vi.stubEnv("CONNECTORS_KILLED", "");
      }
      for (const fake of fakes) expect(fake.calls.act).toHaveLength(0);
    });

    it("a forged move for a trial person that says it reached a partner is never cancelled there", async () => {
      allOn();
      const fakes = [fakeConnector(), fakeSandbox()];
      useConnectorsForTests(fakes.map((fake) => fake.connector));
      // The partner's reference is one move's alone (a unique index), so each row has its own.
      const sent = () => ({
        status: "partner_pending",
        externalRef: `ext_${crypto.randomUUID()}`,
        cancelUntil: new Date(afterHold.getTime() + 60 * MINUTE),
      });
      for (const adapter of ["fake_transfers", "fake_sandbox"]) {
        const trial = await person("trial");
        const forged = await forgedMove(trial, adapter, sent());
        await expect(cancelAction(trial, forged.id, { now: afterHold }), adapter).resolves.toBe(
          false,
        );
        expect((await rowOf(forged.id)).status, adapter).toBe("partner_pending");
      }
      for (const fake of fakes) expect(fake.calls.cancel).toEqual([]);
      // The same row for a sample person at the sandbox is theirs to take back: a cancel only
      // takes back, so no switch stands in its way.
      const sample = await person("sample");
      const theirs = await forgedMove(sample, "fake_sandbox", sent());
      allShut();
      await expect(cancelAction(sample, theirs.id, { now: afterHold })).resolves.toBe(true);
      expect(fakes[1]!.calls.cancel).toEqual([theirs.externalRef]);
    });

    it("sample data never reaches a real adapter", async () => {
      allOn();
      const sample = await person("sample");
      await expect(
        grantConsent(sample, "fake_transfers", ["move_own_money"]),
      ).rejects.toMatchObject({ reason: "real_for_real" });
      await expect(
        planAction(sample, "fake_transfers", MOVE, { idempotencyKey: "s", now: T0 }),
      ).rejects.toMatchObject({ reason: "real_for_real" });
    });
  });

  describe("2b. sample data at a sandbox, every real-money lock shut", () => {
    it("runs for a sample person with only the core's own switch on: nothing real, so no real-money lock stands in front", async () => {
      locks.core = { production: false, local: true };
      const sandbox = fakeSandbox();
      useConnectorsForTests([sandbox.connector]);
      const sample = await person("sample");
      await grantConsent(sample, "fake_sandbox", ["move_own_money"], { now: T0 });
      const planned = await planAction(sample, "fake_sandbox", MOVE, {
        idempotencyKey: crypto.randomUUID(),
        now: T0,
      });
      await answerAction(
        sample,
        planned.id,
        { yes: true, amountCents: planned.amountCents, fingerprint: planned.fingerprint },
        { now: T0 },
      );
      await expect(executeAction(sample, planned.id, { now: afterHold })).resolves.toBe(
        "partner_pending",
      );
      expect(sandbox.calls.act).toHaveLength(1);
      // Marked as simulated, so nothing reads it as money that moved.
      expect(
        (await system().connectorAction.findUniqueOrThrow({ where: { id: planned.id } })).simulated,
      ).toBe(true);
    });
  });

  describe("3. once", () => {
    it("ten taps and ten runners give one run and one job, on the account's job kind", async () => {
      allOn();
      const userId = await person("real");
      await grantConsent(userId, "fake_transfers", ["move_own_money"], { now: T0 });
      const planned = await planAction(userId, "fake_transfers", MOVE, {
        idempotencyKey: crypto.randomUUID(),
        now: T0,
      });
      const yes = { yes: true as const, amountCents: 8412, fingerprint: planned.fingerprint };
      await Promise.all(
        Array.from({ length: 10 }, () => answerAction(userId, planned.id, yes, { now: T0 })),
      );
      const runs = await Promise.all(
        Array.from({ length: 10 }, () => executeAction(userId, planned.id, { now: afterHold })),
      );
      expect(runs.filter((r) => r !== "skipped")).toEqual(["partner_pending"]);
      expect(calls.act).toHaveLength(1);
      expect(calls.act[0]!.idempotencyKey).toBe(`jane_${planned.id}`);
      const jobs = await system().job.findMany({
        where: { payload: { path: ["actionId"], equals: planned.id } },
        select: { kind: true },
      });
      expect(jobs).toEqual([{ kind: "account_move" }]);
    });
  });

  describe("4. recommendations wait for a qualified reviewer", () => {
    it("never plans a personalized investment or tax recommendation for a real person", async () => {
      allOn();
      locks.review = false;
      useConnectorsForTests([
        fakeConnector({ id: "fake_advice", recommends: "investment", movesMoney: false }).connector,
        fakeSandbox({ recommends: "tax", movesMoney: false }).connector,
      ]);
      const real = await person("real");
      // Not offered, not agreed to, not planned: the same gate everywhere an adapter is reached.
      expect((await connectionsView(real)).available.map((c) => c.id)).not.toContain("fake_advice");
      await expect(
        grantConsent(real, "fake_advice", ["move_own_money"], { now: T0 }),
      ).rejects.toMatchObject({ reason: "needs_review" });
      await expect(
        planAction(real, "fake_advice", MOVE, { idempotencyKey: crypto.randomUUID(), now: T0 }),
      ).rejects.toMatchObject({ reason: "needs_review" });
      // Sample data is nobody's real money: the demo keeps working.
      const sample = await person("sample");
      await grantConsent(sample, "fake_sandbox", ["move_own_money"], { now: T0 });
      await expect(
        planAction(sample, "fake_sandbox", MOVE, { idempotencyKey: crypto.randomUUID(), now: T0 }),
      ).resolves.toMatchObject({ status: "awaiting_yes" });
    });

    it("holds what was planned while a reviewer was in place, at the yes and at the run, once there is none", async () => {
      allOn();
      const advice = fakeConnector({
        id: "fake_advice",
        recommends: "investment",
        movesMoney: false,
      });
      const orders = fakeConnector({ id: "fake_orders", movesMoney: false, trades: true });
      useConnectorsForTests([advice.connector, orders.connector]);
      const real = await person("real");
      await grantConsent(real, "fake_advice", ["move_own_money"], { now: T0 });
      await grantConsent(real, "fake_orders", ["move_own_money"], { now: T0 });
      const grant = await grantAccess(
        real,
        {
          grantee: "claude.ai",
          scopes: ["move_own_money"],
          maxMoveCents: null,
          maxDayCents: null,
          maxMovesPerDay: null,
          expiresAt: new Date(Date.now() + 24 * 60 * MINUTE),
        },
        WORDS,
        { now: T0 },
      );
      // A recommendation, and an AI's proposed buy, each planned twice with the reviewer in place.
      const recommendation = () =>
        planAction(real, "fake_advice", MOVE, { idempotencyKey: crypto.randomUUID(), now: T0 });
      const aiBuy = () =>
        planAction(real, "fake_orders", MOVE, {
          idempotencyKey: crypto.randomUUID(),
          now: T0,
          grant: { id: grant, grantee: "claude.ai" },
        });
      const yes = (plan: PlannedAction) =>
        answerAction(
          real,
          plan.id,
          { yes: true, amountCents: plan.amountCents, fingerprint: plan.fingerprint },
          { now: T0 },
        );
      const adviceHeld = await recommendation();
      const buyHeld = await aiBuy();
      const adviceWaiting = await recommendation();
      const buyWaiting = await aiBuy();
      await expect(yes(adviceHeld)).resolves.toBe("approved");
      await expect(yes(buyHeld)).resolves.toBe("approved");
      // The reviewer is gone: nothing more is said yes to, and what was in its hold doesn't run.
      locks.review = false;
      for (const plan of [adviceWaiting, buyWaiting]) {
        await expect(yes(plan), plan.connectorId).rejects.toMatchObject({ reason: "needs_review" });
      }
      for (const plan of [adviceHeld, buyHeld]) {
        await expect(
          executeAction(real, plan.id, { now: afterHold }),
          plan.connectorId,
        ).resolves.toBe("refused");
        expect(
          (await system().connectorAction.findUniqueOrThrow({ where: { id: plan.id } })).reason,
          plan.connectorId,
        ).toBe("needs_review");
      }
      expect(advice.calls.act).toHaveLength(0);
      expect(orders.calls.act).toHaveLength(0);
    });

    it("an AI's proposed buy waits too for a real person; a sample person's goes ahead", async () => {
      allOn();
      locks.review = false;
      useConnectorsForTests([
        fakeConnector({ id: "fake_orders", movesMoney: false, trades: true }).connector,
        fakeSandbox({ id: "fake_sandbox_orders", movesMoney: false, trades: true }).connector,
      ]);
      const real = await person("real");
      await grantConsent(real, "fake_orders", ["move_own_money"], { now: T0 });
      const grant = await grantAccess(
        real,
        {
          grantee: "claude.ai",
          scopes: ["move_own_money"],
          maxMoveCents: null,
          maxDayCents: null,
          maxMovesPerDay: null,
          expiresAt: new Date(Date.now() + 24 * 60 * MINUTE),
        },
        WORDS,
        { now: T0 },
      );
      const byAi = { idempotencyKey: crypto.randomUUID(), now: T0 };
      await expect(
        planAction(real, "fake_orders", MOVE, {
          ...byAi,
          grant: { id: grant, grantee: "claude.ai" },
        }),
      ).rejects.toMatchObject({ reason: "needs_review" });
      // The person's own order is theirs to place.
      await expect(
        planAction(real, "fake_orders", MOVE, { idempotencyKey: crypto.randomUUID(), now: T0 }),
      ).resolves.toMatchObject({ status: "awaiting_yes", grantId: null });

      const sample = await person("sample");
      await grantConsent(sample, "fake_sandbox_orders", ["move_own_money"], { now: T0 });
      const sampleGrant = await grantAccess(
        sample,
        {
          grantee: "claude.ai",
          scopes: ["move_own_money"],
          maxMoveCents: null,
          maxDayCents: null,
          maxMovesPerDay: null,
          expiresAt: new Date(Date.now() + 24 * 60 * MINUTE),
        },
        WORDS,
        { now: T0 },
      );
      await expect(
        planAction(sample, "fake_sandbox_orders", MOVE, {
          idempotencyKey: crypto.randomUUID(),
          now: T0,
          grant: { id: sampleGrant, grantee: "claude.ai" },
        }),
      ).resolves.toMatchObject({ status: "awaiting_yes", grantId: sampleGrant });
    });
  });
});
