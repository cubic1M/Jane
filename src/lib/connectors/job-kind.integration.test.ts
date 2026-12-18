import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The account's own job kind (spec step 309, item 3): a yes queues one account_move job, which runs
// the move once its hold is over. connector_execute stays retired (src/lib/jobs.ts): a job left
// under it is closed as done and never runs anything, even a move that's approved and due.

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

import { CONNECTOR_HOLD_MINUTES } from "@/config/connectors";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { db } from "@/lib/db";
import { RETIRED_JOB_KINDS, runDueJobs } from "@/lib/jobs";
import { systemDb } from "@/lib/system-db";
import { fakeSandbox, type FakeCalls } from "./__fixtures__/connectors";
import { removePeople, samplePerson } from "./__fixtures__/people";
import { grantConsent } from "./consent";
import { answerAction, planAction } from "./pipeline";
import { useConnectorsForTests } from "./registry";

const url = process.env.TEST_DATABASE_URL;
const system = () => systemDb("Test: reads the account's jobs", db);
const MINUTE = 60 * 1000;
// In the past, so the jobs queue (which runs its handlers at the real time) finds it due.
const T0 = new Date(Date.now() - 3 * 24 * 60 * MINUTE);
const afterHold = new Date(T0.getTime() + (CONNECTOR_HOLD_MINUTES.money + 1) * MINUTE);

describe.runIf(url)("the account's job", () => {
  const people: string[] = [];
  let calls: FakeCalls;

  async function approved() {
    const userId = await samplePerson(db);
    people.push(userId);
    await grantConsent(userId, "fake_sandbox", ["move_own_money"], { now: T0 });
    const plan = await planAction(
      userId,
      "fake_sandbox",
      { to: "Savings", amountCents: 8412 },
      { idempotencyKey: crypto.randomUUID(), now: T0 },
    );
    await answerAction(
      userId,
      plan.id,
      { yes: true, amountCents: plan.amountCents, fingerprint: plan.fingerprint },
      { now: T0 },
    );
    return { userId, id: plan.id };
  }
  const jobsFor = (actionId: string) =>
    system().job.findMany({
      where: { payload: { path: ["actionId"], equals: actionId } },
      orderBy: { createdAt: "asc" },
      select: { kind: true, status: true, lastError: true },
    });

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 3).toString("base64")));
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    vi.stubEnv("CONNECTORS_KILLED", "");
    const fake = fakeSandbox();
    calls = fake.calls;
    useConnectorsForTests([fake.connector]);
  });
  afterEach(() => useConnectorsForTests(null));

  it("is a kind of its own: connector_execute stays retired", () => {
    expect(RETIRED_JOB_KINDS).toEqual(["connector_execute"]);
  });

  it("is queued once by the yes, and runs the move once its hold is over", async () => {
    const { userId, id } = await approved();
    expect(await jobsFor(id)).toEqual([
      { kind: "account_move", status: "queued", lastError: null },
    ]);
    // Not before the hold ends.
    await runDueJobs({ now: new Date(T0.getTime() + MINUTE), userIds: [userId] });
    expect(calls.act).toHaveLength(0);
    await runDueJobs({ now: afterHold, userIds: [userId] });
    expect(calls.act).toEqual([expect.objectContaining({ actionId: id, userId })]);
    expect(await jobsFor(id)).toEqual([{ kind: "account_move", status: "done", lastError: null }]);
    const row = await system().connectorAction.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("partner_pending");
  });

  it("never runs a move from a job under the retired kind, even one that's approved and due", async () => {
    const { userId, id } = await approved();
    // As the removed code queued it: the same payload, the old kind, due now.
    await system().job.create({
      data: { kind: "connector_execute", payload: { userId, actionId: id }, runAt: T0 },
    });
    await runDueJobs({ now: new Date(T0.getTime() + MINUTE), userIds: [userId] });
    expect(calls.act).toHaveLength(0);
    expect((await system().connectorAction.findUniqueOrThrow({ where: { id } })).status).toBe(
      "approved",
    );
    expect(await jobsFor(id)).toEqual([
      { kind: "account_move", status: "queued", lastError: null },
      { kind: "connector_execute", status: "done", lastError: "retired: connectors removed" },
    ]);
    // Its own job still runs it, once.
    await runDueJobs({ now: afterHold, userIds: [userId] });
    expect(calls.act).toHaveLength(1);
  });
});
