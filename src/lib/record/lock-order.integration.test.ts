import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import { personTransaction } from "@/lib/db-scoped";
import { forgetRecordFacts } from "./forget";
import { moveBankFactsIn } from "./rekey";
import { writeRecordFact } from "./store";

// Lock order between the record's writes and a bank link's replacement (src/lib/plaid/replace.ts).
// The replacement takes row locks on the links first and the person's record lock last
// (moveBankFactsIn); a write reads the links before it takes the record lock and takes no other row
// lock inside it. So there is no circle to deadlock on. This runs them together, many times, with
// random pauses where the replacement holds its row lock, and checks that nothing fails with a lock
// error and that no write is lost: each ends either saved on the NEW link, or refused (said, so the
// next tap lands on the new link), never left on the old link and never gone without a word.

const url = process.env.TEST_DATABASE_URL;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.runIf(url)("record lock order against a bank link replacement", () => {
  let client: PrismaClient;
  const made: string[] = [];

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: made } } });
    await client.$disconnect();
  });

  async function setup() {
    const user = await client.user.create({
      data: { email: `lock-order-${crypto.randomUUID()}@example.com` },
    });
    made.push(user.id);
    const item = (status: string) =>
      client.plaidItem.create({
        data: {
          userId: user.id,
          plaidItemId: `item-${crypto.randomUUID()}`,
          accessTokenEncrypted: "x",
          status,
        },
      });
    const [oldLink, newLink] = [await item("active"), await item("replacing")];
    const told = await writeRecordFact(
      user.id,
      {
        key: "bank.support_email",
        subject: { kind: "bank", key: oldLink.id },
        value: "first@bank.example",
        origin: "told",
      },
      { client },
    );
    expect(told.ok).toBe(true);
    return { userId: user.id, oldId: oldLink.id, newId: newLink.id };
  }

  // The replacement's own transaction, as replace.ts orders it: the old link's row lock first, a
  // pause (it reads and writes much more there), the new link turned active, then the facts move.
  const replace = (userId: string, oldId: string, newId: string, wait: number) =>
    personTransaction(
      userId,
      async (tx) => {
        await tx.plaidItem.updateMany({
          where: { id: oldId, userId },
          data: { status: "replaced" },
        });
        await pause(wait);
        await tx.plaidItem.updateMany({ where: { id: newId, userId }, data: { status: "active" } });
        await moveBankFactsIn(tx, userId, oldId, newId);
      },
      client,
    );

  it("never deadlocks, and a write is saved on the new link or refused, never lost or left behind", async () => {
    const runs = await Promise.all(
      Array.from({ length: 12 }, async (_, i) => {
        const { userId, oldId, newId } = await setup();
        const value = `second${i}@bank.example`;
        const replacing = replace(userId, oldId, newId, Math.floor(Math.random() * 120));
        await pause(Math.floor(Math.random() * 80));
        const writing = writeRecordFact(
          userId,
          {
            key: "bank.support_email",
            subject: { kind: "bank", key: oldId },
            value,
            origin: "told",
          },
          { client },
        );
        // A lock error would reject one of these.
        const [, written] = await Promise.all([replacing, writing]);
        return { userId, oldId, newId, value, written };
      }),
    );
    for (const { userId, oldId, newId, value, written } of runs) {
      const rows = await client.recordFact.findMany({ where: { userId, subjectKind: "bank" } });
      // Nothing is left on the replaced link.
      expect(rows.filter((r) => r.subjectKey === oldId)).toEqual([]);
      const there = rows.find((r) => r.subjectKey === newId && r.key === "bank.support_email");
      if (written.ok) {
        // Saved: and it is on the new link, as the person's newest value.
        expect(there?.value).toEqual({ v: value });
      } else {
        // Refused, with the reason said; the earlier fact moved to the new link intact.
        expect(written).toEqual({ ok: false, reason: "subject" });
        expect(there?.value).toEqual({ v: "first@bank.example" });
      }
    }
  });

  it("a write about a link that was already replaced is refused, and leaves nothing behind", async () => {
    const { userId, oldId, newId } = await setup();
    await replace(userId, oldId, newId, 0);
    const late = await writeRecordFact(
      userId,
      {
        key: "bank.support_email",
        subject: { kind: "bank", key: oldId },
        value: "late@bank.example",
        origin: "told",
      },
      { client },
    );
    expect(late).toEqual({ ok: false, reason: "subject" });
    expect(await client.recordFact.count({ where: { userId, subjectKey: oldId } })).toBe(0);
    // The new link takes a write.
    const fresh = await writeRecordFact(
      userId,
      {
        key: "bank.support_email",
        subject: { kind: "bank", key: newId },
        value: "new@bank.example",
        origin: "told",
      },
      { client },
    );
    expect(fresh).toEqual({ ok: true, outcome: "replaced" });
  });

  it("a forget that runs beside a replacement also waits its turn without a lock error", async () => {
    const { userId, oldId, newId } = await setup();
    const replacing = replace(userId, oldId, newId, 60);
    await pause(20);
    const forgetting = forgetRecordFacts(userId, { subject: "all" }, { client });
    await Promise.all([replacing, forgetting]);
    expect(await client.recordFact.count({ where: { userId } })).toBe(0);
  });
});
