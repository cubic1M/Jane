import { STATEMENT_TRIAL_ID_PREFIX } from "@/config/trial";
import type { PrismaClient } from "@/generated/prisma/client";
import { systemDb } from "@/lib/system-db";

// People for the permission core's integration tests: a real account (a bank that isn't the demo),
// a sample-data person (the demo bank only), a trial person on sample data, and someone trying Jane
// with their own statement (real data in a temporary person). Rows only: no sync runs.

const WHY = "Test: makes people for the connector tests";

async function make(client: PrismaClient, id: string | undefined, demo: boolean | null) {
  const user = await systemDb(WHY, client).user.create({
    data: { ...(id ? { id } : {}), email: `connectors-${crypto.randomUUID()}@example.com` },
  });
  if (demo !== null) {
    await systemDb(WHY, client).plaidItem.create({
      data: {
        userId: user.id,
        plaidItemId: `${demo ? "demo-" : "real-"}${crypto.randomUUID()}`,
        accessTokenEncrypted: "v1.not.a.token",
      },
    });
  }
  return user.id;
}

export const realPerson = (client: PrismaClient) => make(client, undefined, false);
export const samplePerson = (client: PrismaClient) => make(client, undefined, true);
export const trialPerson = (client: PrismaClient) =>
  make(client, `trial_${crypto.randomUUID()}`, null);
export const statementTrialPerson = (client: PrismaClient) =>
  make(client, `${STATEMENT_TRIAL_ID_PREFIX}${crypto.randomUUID()}`, null);

// The people, and the jobs their yeses queued (as deleting an account does, src/lib/account-deletion.ts):
// one left behind would be picked up by another file's runDueJobs.
export async function removePeople(client: PrismaClient, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await systemDb(WHY, client).job.deleteMany({
    where: { OR: ids.map((id) => ({ payload: { path: ["userId"], equals: id } })) },
  });
  await systemDb(WHY, client).user.deleteMany({ where: { id: { in: [...ids] } } });
}
