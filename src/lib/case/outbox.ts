import { JOB_MAX_ATTEMPTS } from "@/config/jobs";
import type { PersonTx } from "@/lib/db-scoped";
import type { JobKind, JobPayload } from "@/lib/jobs";
import { systemWithin } from "@/lib/system-db";

// The outbox: what a change to a case calls for (an email to send, a time to come back) is written
// as a job in the same transaction as the change and its event. Both land or neither does, so
// nothing decided is forgotten and nothing is done that wasn't decided.

export type CaseJob = {
  kind: JobKind;
  payload: JobPayload;
  // Not before this.
  runAt?: Date;
};

// Writes the job inside the person's transaction. `held`: already claimed by whoever writes it, to
// run at once; should that runner be lost, the queue takes it back as any stuck job.
export async function writeJob(
  tx: PersonTx,
  userId: string,
  { kind, payload, runAt }: CaseJob,
  { now = new Date(), held = false }: { now?: Date; held?: boolean } = {},
): Promise<string> {
  const job = await systemWithin(
    tx,
    userId,
    "The outbox: a job written with the change to the case that causes it",
    (system) =>
      system.job.create({
        data: {
          kind,
          payload,
          runAt: runAt ?? now,
          maxAttempts: JOB_MAX_ATTEMPTS,
          ...(held ? { status: "running", attempts: 1, updatedAt: now } : {}),
        },
        select: { id: true },
      }),
  );
  return job.id;
}
