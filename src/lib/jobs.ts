import { countTry } from "@/lib/try-stats";
import { isStatementTrialUser } from "@/lib/trial-ids";
import {
  JOB_BACKOFF_MINUTES,
  JOB_BATCH,
  JOB_ERROR_LENGTH,
  JOB_GRACE_MS,
  JOB_MAX_ATTEMPTS,
  JOB_STUCK_MINUTES,
} from "@/config/jobs";
import type { PrismaClient } from "@/generated/prisma/client";
import { finishImport } from "@/lib/import/background";
import { db as defaultClient } from "@/lib/db";
import { agentStep, handleReply, lookUpSupportFor, readTakenReply } from "@/lib/agent/run";
import { executeSend } from "@/lib/agent/send";
import { writeJob } from "@/lib/case/outbox";
import type { PersonTx } from "@/lib/db-scoped";
import { simulatedReply } from "@/lib/agent/simulated-company";
import { readBillJob } from "@/lib/bills/read-job";
import { deskReply } from "@/lib/practice/engine/desk-job";
import { isPracticeUser, PRACTICE_ID_PREFIX } from "@/lib/practice/ids";
import { log, logText } from "@/lib/log";
import { simulatedCallResult } from "@/lib/voice/calls";
import { explainFindings } from "@/lib/explanations";
import { deliverChatNotifications } from "@/lib/jane-agent/notify";
import { retryControllerStep, runController } from "@/lib/controller";
import type { OnlyPeople } from "@/lib/only-people";
import { systemDb } from "@/lib/system-db";

const WHY = "The job queue works across people";

// A small job queue in Postgres for slow work that can fail and be retried. A job is
// claimed with FOR UPDATE SKIP LOCKED, so two runners never take the same one; a failure
// is retried after a growing wait, and after JOB_MAX_ATTEMPTS it's marked failed and shown
// on /admin/jobs. Payloads hold ids only.

export type JobKind =
  | "explain_findings"
  | "agent_step"
  // One planned email of the agent's, sent once whatever runs it (src/lib/agent/send.ts).
  | "agent_send"
  // A company's reply, taken and to be read (src/lib/agent/run.ts).
  | "agent_reply"
  | "agent_simulated_reply"
  | "voice_simulated_result"
  | "find_support_contact"
  // Jane's chat messages as notifications (spec step 85).
  | "chat_notify"
  // The nightly controller run (spec step 142), and the retry of one failed step.
  | "controller_run"
  | "controller_step"
  // An upload's work after its rows are saved (src/lib/import/background.ts).
  | "import_finish"
  // A business's bill, read by Claude and checked (src/lib/bills/read-job.ts).
  | "bill_read";
export type JobPayload = {
  userId: string;
  actionId?: string;
  step?: string;
  importRunId?: string;
  billId?: string;
  // A send's own key (action, step, attempt), what it sends, and for an answer Jane writes itself,
  // which facts it was asked for.
  // A reply's reading: the delivery's key, and the message as kept.
  key?: string;
  messageId?: string;
  send?: "request" | "follow_up" | "answer";
  facts?: string[];
  // A practice case's email, as a code (src/lib/practice/engine/send.ts): what it says.
  practice?: string;
  // A timer: the moment it was set for and the action's revision then. It does nothing if the case
  // has moved on from either.
  wakeAt?: string;
  revision?: number;
};
export type JobAttempt = { attempts: number; maxAttempts: number };
// Tests pass only the handlers they need; a job with no handler fails like any error.
export type Handlers = Partial<
  Record<JobKind, (payload: JobPayload, attempt: JobAttempt) => Promise<unknown>>
>;

const actionIdOf = (payload: JobPayload) => {
  if (!payload.actionId) throw new Error("This job needs an actionId");
  return payload.actionId;
};

const HANDLERS: Required<Handlers> = {
  explain_findings: ({ userId }) => explainFindings(userId),
  agent_step: (payload) =>
    agentStep(payload.userId, actionIdOf(payload), {
      timer:
        payload.wakeAt === undefined
          ? undefined
          : { wakeAt: payload.wakeAt, revision: payload.revision ?? 0 },
    }),
  agent_send: (payload, attempt) => executeSend(payload, attempt),
  agent_reply: (payload, attempt) => readTakenReply(payload, attempt),
  agent_simulated_reply: (payload) =>
    isPracticeUser(payload.userId)
      ? deskReply(payload.userId, actionIdOf(payload), {
          deliver: (toAddress, mail) => handleReply(toAddress, mail),
        })
      : simulatedReply(payload.userId, actionIdOf(payload), {
          deliver: (toAddress, mail) => handleReply(toAddress, mail),
        }),
  voice_simulated_result: (payload) => simulatedCallResult(payload.userId, actionIdOf(payload)),
  find_support_contact: (payload) => lookUpSupportFor(payload.userId, actionIdOf(payload)),
  chat_notify: ({ userId }) => deliverChatNotifications(userId),
  controller_run: ({ userId }) => runController(userId),
  controller_step: ({ userId, step }) => retryControllerStep(userId, step ?? ""),
  import_finish: async (payload) => {
    if (!payload.importRunId) throw new Error("This job needs an importRunId");
    const finished = await finishImport(payload.userId, payload.importRunId);
    if (isStatementTrialUser(payload.userId)) await countTry("scan_finished");
    return finished;
  },
  bill_read: async (payload) => {
    if (!payload.billId) throw new Error("This job needs a billId");
    return readBillJob(payload.userId, payload.billId);
  },
};

type Options = { client?: PrismaClient; now?: Date; handlers?: Handlers };

type Claimed = {
  was_stuck: boolean;
  id: string;
  kind: string;
  payload: unknown;
  attempts: number;
  max_attempts: number;
};

const MINUTE = 60 * 1000;

export function backoffMs(attempts: number): number {
  const minutes = JOB_BACKOFF_MINUTES[Math.min(attempts, JOB_BACKOFF_MINUTES.length) - 1] ?? 1;
  return minutes * MINUTE;
}

export async function enqueueJob(
  kind: JobKind,
  payload: JobPayload,
  // runAt: not before this (e.g. after the time a person has to take something back).
  // within: written in this transaction of the person's, with the change that calls for it.
  {
    client = defaultClient,
    now = new Date(),
    runAt = now,
    within,
  }: Options & { runAt?: Date; within?: PersonTx } = {},
): Promise<string> {
  if (within) return writeJob(within, payload.userId, { kind, payload, runAt }, { now });
  const job = await systemDb(WHY, client).job.create({
    data: { kind, payload, runAt, maxAttempts: JOB_MAX_ATTEMPTS },
    select: { id: true },
  });
  return job.id;
}

// `userIds`: only jobs for those people (by the payload's userId). `kinds`: only jobs of those.
async function claim(
  client: PrismaClient,
  now: Date,
  limit: number,
  id?: string,
  userIds?: readonly string[],
  kinds?: readonly string[],
) {
  const wanted = kinds ? [...kinds] : null;
  const stuckBefore = new Date(now.getTime() - JOB_STUCK_MINUTES * MINUTE);
  const people = userIds ? [...userIds] : null;
  // A job that was killed never reaches its catch, so its attempts are counted here: without this
  // it runs forever, and each run takes the runner down with it. It then shows on /admin/jobs.
  await systemDb(WHY, client).$executeRaw`
    UPDATE jobs SET status = 'failed', last_error = ${OUT_OF_ATTEMPTS}, updated_at = ${now}
    WHERE status = 'running' AND updated_at < ${stuckBefore} AND attempts >= max_attempts`;
  const claimed = await systemDb(WHY, client).$queryRaw<Claimed[]>`
    WITH picked AS (
      SELECT id, status = 'running' AS was_stuck FROM jobs
      WHERE ((status = 'queued' AND run_at <= ${now})
             OR (status = 'running' AND updated_at < ${stuckBefore}))
        AND (${id ?? null}::text IS NULL OR id = ${id ?? null})
        -- The jobs of a practice case belong to the practice clock alone, which names each job by its id: no cron
        -- or runner picks one up by time.
        AND (${id ?? null}::text IS NOT NULL
             OR NOT starts_with(COALESCE(payload->>'userId', ''), ${PRACTICE_ID_PREFIX}))
        AND (${people}::text[] IS NULL OR payload->>'userId' = ANY(${people}::text[]))
        AND (${wanted}::text[] IS NULL OR kind = ANY(${wanted}::text[]))
      ORDER BY (status = 'running'), run_at, id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ${now}
    FROM picked WHERE jobs.id = picked.id
    RETURNING jobs.id, kind, payload, attempts, max_attempts, picked.was_stuck`;
  // A job that took its last runner down goes behind the work that's waiting. RETURNING has no order.
  return claimed.sort((a, b) => Number(a.was_stuck) - Number(b.was_stuck));
}

const OUT_OF_ATTEMPTS = "It was stopped each time before it could finish";
const OUT_OF_TIME = "It ran out of the runner's time";

// The runner's clock is otherwise only read between jobs, so one long job would take everything
// after it (clean-up, retention) down with it. The job isn't stopped, only no longer waited for.
function withinTime(work: Promise<unknown>, ms: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout>;
  const out = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(OUT_OF_TIME)), Math.max(ms, 0));
  });
  return Promise.race([work, out]).finally(() => clearTimeout(timer));
}

// Every claim bumps `attempts`, so a runner's own claim is the row still running at the attempt it was
// given. A runner past its lease (another one reclaimed the job) changes nothing: it must not put a
// job the other finished back in the queue.
const ownClaim = (job: Claimed) => ({
  id: job.id,
  status: "running" as const,
  attempts: job.attempts,
});

// Kinds whose code was removed: a row still queued under one is closed as done with a plain note,
// never run, never retried and never counted as a failure.
export const RETIRED_JOB_KINDS: readonly string[] = ["connector_execute"];
const RETIRED = "retired: connectors removed";

const PERSON_GONE = "The person is gone";
// Prisma's code for a foreign key failure.
const FOREIGN_KEY_ERROR = "P2003";

async function personGone(error: unknown, payload: JobPayload, client: PrismaClient) {
  if ((error as { code?: unknown } | null)?.code !== FOREIGN_KEY_ERROR) return false;
  if (!payload?.userId) return false;
  const user = await systemDb(WHY, client).user.findUnique({
    where: { id: payload.userId },
    select: { id: true },
  });
  return user === null;
}

async function execute(
  job: Claimed,
  client: PrismaClient,
  now: Date,
  handlers: Handlers,
  timeLeftMs?: number,
) {
  if (RETIRED_JOB_KINDS.includes(job.kind)) {
    await systemDb(WHY, client).job.updateMany({
      where: ownClaim(job),
      data: { status: "done", lastError: RETIRED },
    });
    return "done" as const;
  }
  const handler = handlers[job.kind as JobKind];
  try {
    if (!handler) throw new Error(`Unknown job kind: ${job.kind}`);
    // The agent's own also need to know how many tries they have had: out of them, they tell
    // someone.
    const work =
      job.kind === "agent_send" || job.kind === "agent_reply"
        ? handler(job.payload as JobPayload, {
            attempts: job.attempts,
            maxAttempts: job.max_attempts,
          })
        : (handler as (payload: JobPayload) => Promise<unknown>)(job.payload as JobPayload);
    await (timeLeftMs === undefined ? work : withinTime(work, timeLeftMs));
    await systemDb(WHY, client).job.updateMany({
      where: ownClaim(job),
      data: { status: "done", lastError: null },
    });
    return "done" as const;
  } catch (error) {
    // Their person was deleted with the job still queued (a trial person's day ending): it can
    // never work, and retrying spends the cron's time (debugger 11-02).
    if (await personGone(error, job.payload as JobPayload, client)) {
      await systemDb(WHY, client).job.updateMany({
        where: ownClaim(job),
        data: { status: "done", lastError: PERSON_GONE },
      });
      return "done" as const;
    }
    // As in the logs: an error can quote a row of someone's statement.
    const lastError = logText(String(error)).slice(0, JOB_ERROR_LENGTH);
    const failed = job.attempts >= job.max_attempts;
    if (
      failed &&
      job.kind === "import_finish" &&
      isStatementTrialUser((job.payload as JobPayload)?.userId)
    ) {
      await countTry("scan_failed", { client, now });
    }
    // A job out of time may still be running: it isn't stopped, only no longer waited for. Not again
    // until the function it's in has certainly ended, or two copies could run at once.
    const wait =
      error instanceof Error && error.message === OUT_OF_TIME
        ? (timeLeftMs ?? 0) + Math.max(backoffMs(job.attempts), JOB_STUCK_MINUTES * MINUTE)
        : backoffMs(job.attempts);
    await systemDb(WHY, client).job.updateMany({
      where: ownClaim(job),
      data: failed
        ? { status: "failed", lastError }
        : { status: "queued", lastError, runAt: new Date(now.getTime() + wait) },
    });
    log.error("Job failed", {
      id: job.id,
      kind: job.kind,
      attempts: job.attempts,
      final: failed,
      error: lastError,
    });
    return failed ? ("failed" as const) : ("retried" as const);
  }
}

// Runs every job that's due, up to JOB_BATCH.
// `budgetMs`: stop after the job that uses it up and put the ones claimed but not reached back
// as they were, for the next runner (debugger 10-31: the daily crons ran 20 controller runs of
// up to 25 s each with no clock, past their limit, and returned 504).
export async function runDueJobs({
  client = defaultClient,
  now = new Date(),
  handlers = HANDLERS,
  userIds,
  kinds,
  budgetMs,
  clock = Date.now,
  graceMs = JOB_GRACE_MS,
}: Options &
  OnlyPeople & {
    kinds?: readonly JobKind[];
    budgetMs?: number;
    clock?: () => number;
    graceMs?: number;
  } = {}): Promise<{
  done: number;
  retried: number;
  failed: number;
}> {
  const counts = { done: 0, retried: 0, failed: 0 };
  const started = clock();
  const claimed = await claim(client, now, JOB_BATCH, undefined, userIds, kinds);
  for (const [i, job] of claimed.entries()) {
    if (budgetMs !== undefined && clock() - started >= budgetMs) {
      await systemDb(WHY, client).job.updateMany({
        where: { id: { in: claimed.slice(i).map((j) => j.id) }, status: "running" },
        data: { status: "queued", attempts: { decrement: 1 } },
      });
      break;
    }
    const left = budgetMs === undefined ? undefined : budgetMs - (clock() - started) + graceMs;
    counts[await execute(job, client, now, handlers, left)] += 1;
  }
  return counts;
}

// Runs one job now, if it's due and nobody else has it. Failures are recorded for retry,
// never thrown, so the caller's own work isn't affected.
export async function runJob(
  id: string,
  { client = defaultClient, now = new Date(), handlers = HANDLERS }: Options = {},
): Promise<"done" | "retried" | "failed" | "not_due"> {
  const [job] = await claim(client, now, 1, id);
  return job ? execute(job, client, now, handlers) : "not_due";
}

// Runs a job the caller wrote already claimed (the outbox, `held`), so nothing else can take it
// first. A failure is recorded for retry like any job's.
export async function runHeld(
  job: { id: string; kind: JobKind; payload: JobPayload },
  { client = defaultClient, now = new Date(), handlers = HANDLERS }: Options = {},
): Promise<"done" | "retried" | "failed"> {
  const claimed = { ...job, was_stuck: false, attempts: 1, max_attempts: JOB_MAX_ATTEMPTS };
  return execute(claimed, client, now, handlers);
}

// The team's "Retry" on /admin/jobs: a failed job gets another full set of attempts.
export async function retryJob(
  id: string,
  { client = defaultClient, now = new Date() }: Options = {},
) {
  const { count } = await systemDb(WHY, client).job.updateMany({
    where: { id, status: "failed" },
    data: { status: "queued", attempts: 0, runAt: now },
  });
  return count > 0;
}
