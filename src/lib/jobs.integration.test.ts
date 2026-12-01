import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { JOB_MAX_ATTEMPTS, JOB_STUCK_MINUTES } from "@/config/jobs";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));

import { backoffMs, enqueueJob, retryJob, runDueJobs, runJob, type Handlers } from "./jobs";

// Runs against a real, migrated Postgres (see src/detection/engine.integration.test.ts).
// Jobs here run "in the future" (year 2100) so other tests' jobs are never picked up, and
// this file's jobs are never due for anyone else.
const url = process.env.TEST_DATABASE_URL;
const T0 = new Date("2100-01-01T00:00:00Z");
const MINUTE = 60 * 1000;
const at = (minutes: number) => new Date(T0.getTime() + minutes * MINUTE);

describe.runIf(url)("the job queue against a real database", () => {
  let client: PrismaClient;
  const ids: string[] = [];
  const queue = async (userId = "u-jobs") => {
    const id = await enqueueJob("explain_findings", { userId }, { client, now: at(0) });
    ids.push(id);
    return id;
  };
  const job = (id: string) => client.job.findUniqueOrThrow({ where: { id } });

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });
  afterAll(async () => {
    await client.job.deleteMany({ where: { id: { in: ids } } });
    await client.$disconnect();
  });

  it("leaves a job another runner finished alone when this runner, past its lease, fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await queue();
    const handlers: Handlers = {
      explain_findings: async () => {
        // Meanwhile another runner reclaimed the job (a later attempt) and finished it.
        await client.job.update({ where: { id }, data: { status: "done", attempts: 2 } });
        throw new Error("too late");
      },
    };
    await runJob(id, { client, now: at(0), handlers });
    expect(await job(id)).toMatchObject({ status: "done", attempts: 2 });
  });

  it("retires a queued connector_execute job quietly: done, with a note, no run, no retry", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    // As the removed code wrote it (src/lib/connectors/pipeline.ts): ids only.
    const row = await client.job.create({
      data: {
        kind: "connector_execute",
        payload: { userId: "u-jobs", actionId: "old-action" },
        runAt: at(0),
        maxAttempts: JOB_MAX_ATTEMPTS,
      },
      select: { id: true },
    });
    ids.push(row.id);
    const counts = await runDueJobs({ client, now: at(0), handlers: {}, userIds: ["u-jobs"] });
    expect(counts.failed).toBe(0);
    expect(await job(row.id)).toMatchObject({
      status: "done",
      lastError: "retired: connectors removed",
    });
    expect(err).not.toHaveBeenCalled();
    // And it does not come back.
    await runDueJobs({ client, now: at(60), handlers: {}, userIds: ["u-jobs"] });
    expect(await job(row.id)).toMatchObject({ status: "done", attempts: 1 });
  });

  it("runs a job and marks it done", async () => {
    const handler = vi.fn(async () => undefined);
    const id = await queue();
    expect(await runJob(id, { client, now: at(0), handlers: { explain_findings: handler } })).toBe(
      "done",
    );
    expect(handler).toHaveBeenCalledWith({ userId: "u-jobs" });
    expect(await job(id)).toMatchObject({ status: "done", attempts: 1, lastError: null });
  });

  // Debugger 11-02: 20 controller_run failures in an hour in production, "Foreign key constraint
  // violated on controller_runs_user_id_fkey": a trial person deleted with their job still queued.
  // It can never work, and each retry spent the cron's limited time.
  describe("a job whose person is gone", () => {
    const gone = () => `gone-${crypto.randomUUID()}`;
    const real = (userId: string) =>
      client.controllerRun.createMany({ data: [{ userId, day: "2100-01-01", startedAt: at(0) }] });

    it("finishes on the first try, without retrying or logging a failure", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const handlers: Handlers = { explain_findings: async (p) => void (await real(p.userId)) };
      const id = await queue(gone());

      expect(await runJob(id, { client, now: at(0), handlers })).toBe("done");
      expect(await job(id)).toMatchObject({
        status: "done",
        attempts: 1,
        lastError: "The person is gone",
      });
      expect(logged.mock.calls.filter(([m]) => m === "Job failed")).toEqual([]);
      logged.mockRestore();
    });

    it("still retries a foreign key failure for someone who's here", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const user = await client.user.create({
        data: { email: `job-here-${crypto.randomUUID()}@example.com` },
      });
      const handlers: Handlers = {
        explain_findings: async () => void (await real(`missing-${crypto.randomUUID()}`)),
      };
      const id = await queue(user.id);

      expect(await runJob(id, { client, now: at(0), handlers })).toBe("retried");
      expect(await job(id)).toMatchObject({ status: "queued", attempts: 1 });
      await client.user.delete({ where: { id: user.id } });
      logged.mockRestore();
    });

    it("still retries any other failure for someone who's gone", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const handlers: Handlers = {
        explain_findings: async () => {
          throw new Error("Claude timed out");
        },
      };
      const id = await queue(gone());
      expect(await runJob(id, { client, now: at(0), handlers })).toBe("retried");
      logged.mockRestore();
    });
  });

  it("retries a failure with a growing wait, then gives up and shows the error", async () => {
    const failing: Handlers = {
      explain_findings: async () => {
        throw new Error("Claude timed out for jordan@example.com");
      },
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await queue();

    expect(await runJob(id, { client, now: at(0), handlers: failing })).toBe("retried");
    // The log says why it failed, also scrubbed: production's only view of a failing job.
    const line = JSON.stringify(logged.mock.calls.find(([m]) => m === "Job failed"));
    expect(line).toContain("[email]");
    expect(line).not.toContain("jordan@example.com");
    let row = await job(id);
    expect(row).toMatchObject({ status: "queued", attempts: 1 });
    expect(row.runAt).toEqual(new Date(at(0).getTime() + backoffMs(1)));
    // The stored error has personal data scrubbed out.
    expect(row.lastError).not.toContain("jordan@example.com");

    // Not due yet: nothing happens.
    expect(await runJob(id, { client, now: at(0), handlers: failing })).toBe("not_due");

    let now = row.runAt;
    for (let attempt = 2; attempt <= JOB_MAX_ATTEMPTS; attempt += 1) {
      await runJob(id, { client, now, handlers: failing });
      row = await job(id);
      now = row.runAt;
    }
    expect(row).toMatchObject({ status: "failed", attempts: JOB_MAX_ATTEMPTS });

    // The team's retry gives it a fresh set of tries.
    expect(await retryJob(id, { client, now: at(10_000) })).toBe(true);
    expect(await job(id)).toMatchObject({ status: "queued", attempts: 0 });
  });

  it("waits longer after each failure", () => {
    expect(backoffMs(1)).toBeLessThan(backoffMs(2));
    expect(backoffMs(2)).toBeLessThan(backoffMs(3));
    expect(backoffMs(99)).toBe(backoffMs(5));
  });

  it("picks up a job a stopped server left running", async () => {
    const id = await queue();
    await client.job.update({
      where: { id },
      data: { status: "running", attempts: 1, updatedAt: at(0) },
    });
    const handler = vi.fn(async () => undefined);
    // Too soon: it may still be running somewhere.
    await runJob(id, { client, now: at(1), handlers: { explain_findings: handler } });
    expect(handler).not.toHaveBeenCalled();

    await runJob(id, {
      client,
      now: at(JOB_STUCK_MINUTES + 1),
      handlers: { explain_findings: handler },
    });
    expect(handler).toHaveBeenCalledOnce();
    expect(await job(id)).toMatchObject({ status: "done", attempts: 2 });
  });

  it("never runs a job twice when two runners start at once", async () => {
    const id = await queue();
    const handler = vi.fn<(payload: { userId: string }) => Promise<void>>(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    const handlers = { explain_findings: handler };
    await Promise.all([
      runJob(id, { client, now: at(0), handlers }),
      runJob(id, { client, now: at(0), handlers }),
      runDueJobs({ client, now: at(0), handlers, userIds: ["u-jobs"] }),
    ]);
    expect(handler.mock.calls.filter(([p]) => p.userId === "u-jobs")).toHaveLength(1);
    expect((await job(id)).status).toBe("done");
  });

  it("keeps a run of due jobs to the people it's given", async () => {
    // Year 2100: every job queued by any test file is due, so a run for all would take them.
    const mine = await queue("u-jobs-mine");
    const theirs = await queue("u-jobs-theirs");
    const handler = vi.fn(async () => {});
    await runDueJobs({
      client,
      now: at(0),
      handlers: { explain_findings: handler },
      userIds: ["u-jobs-mine"],
    });
    expect(await job(mine)).toMatchObject({ status: "done", attempts: 1 });
    expect(await job(theirs)).toMatchObject({ status: "queued", attempts: 0 });
    expect(handler.mock.calls).toEqual([[{ userId: "u-jobs-mine" }]]);
  });

  // Debugger 10-31 (production): the daily crons drained up to 20 jobs (each a person's
  // controller run, up to 25 s) with no clock, past the function's limit. With a budget it stops
  // after the job that uses it up, and the jobs it claimed but didn't reach go back as they were.
  it("stops when its time is up and puts the rest back", async () => {
    const a = await queue("u-jobs-budget");
    const b = await queue("u-jobs-budget");
    const c = await queue("u-jobs-budget");
    let clock = 0;
    const handler = vi.fn(async () => {
      clock += 10_000;
    });
    const counts = await runDueJobs({
      client,
      now: at(0),
      handlers: { explain_findings: handler },
      userIds: ["u-jobs-budget"],
      budgetMs: 15_000,
      clock: () => clock,
    });
    expect(counts.done).toBe(2);
    const statuses = await Promise.all([a, b, c].map(job));
    expect(statuses.filter((j) => j.status === "done")).toHaveLength(2);
    expect(statuses.find((j) => j.status !== "done")).toMatchObject({
      status: "queued",
      attempts: 0,
    });
  });

  it("stops waiting for a job at the end of the runner's time, and retries it later", async () => {
    const stuck = await queue("u-jobs-hang");
    const counts = await runDueJobs({
      client,
      now: at(0),
      handlers: { explain_findings: () => new Promise(() => undefined) },
      userIds: ["u-jobs-hang"],
      budgetMs: 50,
      graceMs: 0,
    });
    expect(counts.retried).toBe(1);
    const after = await job(stuck);
    expect(after).toMatchObject({ status: "queued", attempts: 1 });
    expect(after.lastError).toContain("time");
    // It may still be running, so it waits for the function it's in to have ended.
    expect(after.runAt.getTime()).toBeGreaterThanOrEqual(at(JOB_STUCK_MINUTES).getTime());
  }, 5_000);

  it("gives up on a job killed every time, rather than running it for ever", async () => {
    const killed = await queue("u-jobs-killed");
    await client.job.update({
      where: { id: killed },
      data: { status: "running", attempts: 5, maxAttempts: 5, updatedAt: at(0) },
    });
    const handler = vi.fn(async () => undefined);
    await runDueJobs({
      client,
      now: at(60),
      handlers: { explain_findings: handler },
      userIds: ["u-jobs-killed"],
    });
    expect(handler).not.toHaveBeenCalled();
    expect(await job(killed)).toMatchObject({ status: "failed" });
    expect((await job(killed)).lastError).toBeTruthy();
    expect(await retryJob(killed, { client, now: at(61) })).toBe(true);
  });

  it("runs work that's waiting before a job that was killed", async () => {
    const killed = await queue("u-jobs-killed-first");
    const waiting = await queue("u-jobs-waiting");
    await client.job.update({
      where: { id: killed },
      data: { status: "running", attempts: 1, runAt: at(-10), updatedAt: at(0) },
    });
    // Written last, so the database hands it back last unless something puts them in order.
    await client.job.update({ where: { id: waiting }, data: { runAt: at(0) } });
    const order: unknown[] = [];
    await runDueJobs({
      client,
      now: at(60),
      handlers: {
        explain_findings: async (payload) => {
          order.push((payload as { userId: string }).userId);
        },
      },
      userIds: ["u-jobs-killed-first", "u-jobs-waiting"],
    });
    expect(order).toEqual(["u-jobs-waiting", "u-jobs-killed-first"]);
  });

  it("keeps nothing an error quotes from someone's statement", async () => {
    const id = await queue("u-jobs-quoted");
    await runDueJobs({
      client,
      now: at(0),
      handlers: {
        explain_findings: async () => {
          throw new Error('Bad value "ZELLE TO MORGAN REYES" for description');
        },
      },
      userIds: ["u-jobs-quoted"],
    });
    const { lastError } = await job(id);
    expect(lastError).toContain("Bad value");
    expect(lastError).not.toContain("MORGAN");
  });
});
