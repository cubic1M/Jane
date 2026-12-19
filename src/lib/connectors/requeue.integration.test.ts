import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

// The person's yes writes the move as approved and then queues its job, in two writes: a crash
// between them leaves an approved move that nothing runs. requeueStranded (run by Alpaca's events
// cron, spec step 302) queues one for it once its hold is well past, and never twice, never for a
// trial person, never for a move that has its job or isn't approved.

vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});

import { ALPACA_ADAPTERS, CONNECTOR_STUCK_MINUTES } from "@/config/connectors";
import { db } from "@/lib/db";
import { enqueueJob } from "@/lib/jobs";
import { systemDb } from "@/lib/system-db";
import { removePeople, samplePerson, trialPerson } from "./__fixtures__/people";
import { requeueStranded } from "./requeue";

const url = process.env.TEST_DATABASE_URL;
const MINUTE = 60 * 1000;
const NOW = new Date();
const system = () => systemDb("Test: approved moves and their jobs", db);

describe.runIf(url)("queueing a job for an approved move that has none", () => {
  const people: string[] = [];
  afterAll(() => removePeople(db, people));

  const approved = (userId: string, runAt: Date, status = "approved") =>
    system().connectorAction.create({
      data: {
        userId,
        connectorId: ALPACA_ADAPTERS.funding,
        kind: "deposit",
        status,
        amountCents: 1000,
        summary: "A test move",
        steps: [],
        details: { kind: "deposit" },
        fingerprint: "test",
        idempotencyKey: randomUUID(),
        expiresAt: new Date(NOW.getTime() + 60 * MINUTE),
        approvedAt: runAt,
        approvedCents: 1000,
        runAt,
      },
    });
  const jobsFor = (actionId: string) =>
    system().job.findMany({
      where: { kind: "account_move", payload: { path: ["actionId"], equals: actionId } },
    });

  it("queues one for a stranded move, once, and leaves every other move alone", async () => {
    const userId = await samplePerson(db);
    const trial = await trialPerson(db);
    people.push(userId, trial);
    const past = new Date(NOW.getTime() - (CONNECTOR_STUCK_MINUTES + 30) * MINUTE);
    const stranded = await approved(userId, past);
    const recent = await approved(userId, new Date(NOW.getTime() - 5 * MINUTE));
    const queued = await approved(userId, past);
    await enqueueJob("account_move", { userId, actionId: queued.id }, { client: db, now: past });
    const waiting = await approved(userId, past, "partner_pending");
    const trials = await approved(trial, past);

    const scope = { client: db, now: NOW, userIds: [userId, trial] };
    await expect(requeueStranded(scope)).resolves.toBe(1);
    const jobs = await jobsFor(stranded.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: "queued", payload: { userId, actionId: stranded.id } });
    expect(jobs[0]!.runAt.getTime()).toBe(NOW.getTime());
    for (const other of [recent, waiting, trials]) expect(await jobsFor(other.id)).toEqual([]);
    expect(await jobsFor(queued.id)).toHaveLength(1);

    // Its job is there now: a second run queues nothing.
    await expect(requeueStranded(scope)).resolves.toBe(0);
    expect(await jobsFor(stranded.id)).toHaveLength(1);
  });
});
