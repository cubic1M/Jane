import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import { ownerStamp } from "../ids";

// A practice person holds a copy of the owner's bill, so it goes with what it was copied from: when the
// owner deletes that bill, or their account. Its queued jobs go with it (a job's payload is JSON, which
// the cascade can't reach).

const WHY =
  "An owner's practice people go with the bill they were copied from, or with the account";

export async function removePractice(
  ids: string[],
  client: PrismaClient = defaultClient,
): Promise<number> {
  if (ids.length === 0) return 0;
  const system = systemDb(WHY, client);
  await system.$executeRaw`DELETE FROM jobs WHERE payload->>'userId' = ANY(${ids}) AND status <> 'running'`;
  return (await system.user.deleteMany({ where: { id: { in: ids } } })).count;
}

// The owner's practice people: all of them, or only those made from one bill.
export async function removePracticeOf(
  ownerId: string,
  { billId }: { billId?: string } = {},
  client: PrismaClient = defaultClient,
): Promise<number> {
  const system = systemDb(WHY, client);
  const stamp = ownerStamp(ownerId);
  const ids = billId
    ? (
        await system.finding.findMany({
          where: {
            userId: { startsWith: stamp },
            type: "bill_negotiation",
            evidence: { path: ["sourceBillId"], equals: billId },
          },
          select: { userId: true },
        })
      ).map((f) => f.userId)
    : (
        await system.user.findMany({ where: { id: { startsWith: stamp } }, select: { id: true } })
      ).map((u) => u.id);
  return removePractice(ids, client);
}
