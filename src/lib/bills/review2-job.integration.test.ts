import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/track-quietly", () => ({ trackQuietly: vi.fn() }));

import { deleteBill } from "./delete";
import { readBillJob } from "./read-job";
import { loadFixture } from "./test-fixtures";
import { addBill, retryBill } from "./upload";
import { listBills, loadBillView } from "./view";

// The second independent read, on a real database: F4 (two invoices on one day), F5 (a window as of the day
// a page is opened), F14 (try again), F16 (two bills of one person finishing together).

const url = process.env.TEST_DATABASE_URL;
const KEY = randomBytes(32).toString("base64");
const TODAY = "2026-12-09";
const done = (raw: unknown) => ({
  stop_reason: "end_turn",
  content: [{ type: "text", text: JSON.stringify(raw) }],
});
const stub = (raw: unknown) => (() => ({ messages: { create: async () => done(raw) } })) as never;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Raw = { header: Record<string, string>; lines: { amount: string }[] };

describe.runIf(url)("the bill check, second review: the job and the pages", () => {
  let client: PrismaClient;
  const people: string[] = [];
  let counter = 0;

  async function person() {
    const user = await client.user.create({
      data: { email: `review2-${crypto.randomUUID()}@example.com` },
    });
    people.push(user.id);
    return user.id;
  }
  // A picture of a bill, read as the stub says: a picture has no text to check, so what the reader wrote is
  // used as it is. Each is its own file (a byte more), so none is "the same file twice".
  async function picture(userId: string, change: (raw: Raw) => void = () => undefined) {
    const fixture = loadFixture("image-png");
    const raw = structuredClone(fixture.raw) as unknown as Raw;
    change(raw);
    counter += 1;
    const bytes = Buffer.concat([fixture.bytes, Buffer.from([counter % 256, counter >> 8])]);
    const added = await addBill(
      userId,
      { file: { name: `bill-${counter}.png`, type: "image/png", size: bytes.length }, bytes },
      { client },
    );
    if (!added.ok) throw new Error(added.error);
    const result = await readBillJob(userId, added.id, { client, claude: stub(raw), today: TODAY });
    return { id: added.id, result };
  }
  async function pdf(userId: string, name: string, raw: unknown = loadFixture(name).raw) {
    const fixture = loadFixture(name);
    const added = await addBill(
      userId,
      {
        file: { name: `${name}.pdf`, type: fixture.contentType, size: fixture.bytes.length },
        bytes: fixture.bytes,
      },
      { client },
    );
    if (!added.ok) throw new Error(added.error);
    await readBillJob(userId, added.id, { client, claude: stub(raw), today: TODAY });
    return added.id;
  }

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  beforeEach(() => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", KEY);
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await client.$executeRaw`DELETE FROM jobs WHERE payload->>'userId' = ANY(${people})`;
    await client.user.deleteMany({ where: { id: { in: people } } });
    await client.$disconnect();
  });

  describe("F4: 'Jane already has this bill' needs the same bill, not the same day", () => {
    it("reads two invoices of one account dated the same day, when their invoice numbers differ", async () => {
      const userId = await person();
      const first = await picture(userId, (raw) => void (raw.header.invoice_number = "INV-1001"));
      const second = await picture(userId, (raw) => void (raw.header.invoice_number = "INV-2002"));
      expect([first.result, second.result]).toEqual(["read", "read"]);
    });

    it("is the same bill when the invoice numbers are the same", async () => {
      const userId = await person();
      await picture(userId, (raw) => void (raw.header.invoice_number = "INV-1001"));
      const again = await picture(userId, (raw) => void (raw.header.invoice_number = "INV-1001"));
      expect(again.result).toBe("needs_review");
      expect(
        await client.businessBill.findUniqueOrThrow({ where: { id: again.id } }),
      ).toMatchObject({ statusReason: "same_bill_twice" });
    });

    it("compares the charges as well when either bill prints no invoice number", async () => {
      const userId = await person();
      await picture(userId);
      // The same charges and no number: the same bill.
      expect((await picture(userId)).result).toBe("needs_review");
      // One prints a number and the other none: the charges decide, and they are the same.
      expect(
        (await picture(userId, (raw) => void (raw.header.invoice_number = "INV-7"))).result,
      ).toBe("needs_review");
      // A different total due (internet and voice on one day come to different totals).
      const other = await picture(userId, (raw) => void (raw.header.total_due = "215.00"));
      expect(other.result).toBe("read");
    });
  });

  describe("F5: a window is as of the day the page is opened", () => {
    const NEAR = new Date("2026-12-22T20:00:00Z"); // 60 days before the promotion ends (Feb 20, 2027)
    const FAR = new Date("2026-12-09T20:00:00Z"); // 73 days before
    const AFTER = new Date("2027-02-21T20:00:00Z"); // the day after it ended

    it("shows a promotion when it comes inside the window, and not after its date has passed", async () => {
      const userId = await person();
      const id = await bill(userId);
      // Read when it was 73 days off: nothing was found, and nothing was stored.
      expect(await client.businessBillFinding.count({ where: { billId: id } })).toBe(0);
      const codes = async (now: Date) =>
        (await loadBillView(userId, id, { client, now }))?.items.map((i) => i.code);
      expect(await codes(FAR)).toEqual([]);
      expect(await codes(NEAR)).toEqual(["promo_ending"]);
      expect(await codes(AFTER)).toEqual([]);
      // The list says what the page says.
      const outcome = async (now: Date) => (await listBills(userId, { client, now }))[0].outcome;
      expect(await outcome(FAR)).toBe("Nothing to flag");
      expect(await outcome(NEAR)).toBe("1 to look at");
      expect(await outcome(AFTER)).toBe("Nothing to flag");
    });

    it("drops a promotion that had been found when the bill was read, once its date has passed", async () => {
      const userId = await person();
      const id = await bill(userId, "2026-12-22");
      expect(await client.businessBillFinding.count({ where: { billId: id } })).toBe(1);
      expect((await loadBillView(userId, id, { client, now: NEAR }))?.items).toHaveLength(1);
      const view = await loadBillView(userId, id, { client, now: AFTER });
      expect(view?.items).toEqual([]);
      expect(view?.report.state).toBe("nothing");
    });

    async function bill(userId: string, today = TODAY) {
      const fixture = loadFixture("cable-three-page");
      const added = await addBill(
        userId,
        {
          file: { name: "cable.pdf", type: fixture.contentType, size: fixture.bytes.length },
          bytes: fixture.bytes,
        },
        { client },
      );
      if (!added.ok) throw new Error(added.error);
      await readBillJob(userId, added.id, { client, claude: stub(fixture.raw), today });
      return added.id;
    }
  });

  describe("F14: try again", () => {
    async function failed(reason: string) {
      const userId = await person();
      const { id } = await picture(userId);
      await client.businessBill.update({
        where: { id },
        data: { status: "failed", statusReason: reason },
      });
      return { userId, id };
    }

    it("refuses a bill that fails the same way again (not a bill, too long), and sends nothing", async () => {
      for (const reason of ["not_a_bill", "too_long"]) {
        const { userId, id } = await failed(reason);
        const jobs = await client.job.count({
          where: { payload: { path: ["billId"], equals: id } },
        });
        expect(await retryBill(userId, id, { client })).toEqual({ ok: false, jobId: null });
        expect(
          await client.job.count({ where: { payload: { path: ["billId"], equals: id } } }),
        ).toBe(jobs);
        expect(await client.businessBill.findUniqueOrThrow({ where: { id } })).toMatchObject({
          status: "failed",
          statusReason: reason,
        });
        expect((await loadBillView(userId, id, { client, now: new Date() }))?.canRetry).toBe(false);
      }
    });

    it("tries a bill again when it failed for a reason a second read can change", async () => {
      const { userId, id } = await failed("read_failed");
      expect((await loadBillView(userId, id, { client, now: new Date() }))?.canRetry).toBe(true);
      const result = await retryBill(userId, id, { client });
      expect(result.ok).toBe(true);
      expect(await client.businessBill.findUniqueOrThrow({ where: { id } })).toMatchObject({
        status: "uploaded",
        statusReason: null,
      });
      // A bill that is not failed is left alone.
      expect(await retryBill(userId, id, { client })).toEqual({ ok: false, jobId: null });
    });

    it("retries a bill that failed with no reason recorded", async () => {
      const { userId, id } = await failed("read_failed");
      await client.businessBill.update({ where: { id }, data: { statusReason: null } });
      expect((await retryBill(userId, id, { client })).ok).toBe(true);
    });
  });

  describe("F16: one person's bills are put together one at a time", () => {
    // The lock a transaction of theirs takes (rebuild.ts), held here from outside.
    async function holdLock(userId: string) {
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let acquired!: () => void;
      const got = new Promise<void>((resolve) => (acquired = resolve));
      const holder = client.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`bills:${userId}`}, 0))::text`;
        acquired();
        await held;
      });
      await got;
      return async () => {
        release();
        await holder;
      };
    }
    const outcome = (work: Promise<unknown>) =>
      Promise.race([work.then(() => "finished"), sleep(600).then(() => "waiting")]);

    it("makes a bill that finishes reading wait while the person's findings are being made", async () => {
      const userId = await person();
      const fixture = loadFixture("cable-three-page");
      const added = await addBill(
        userId,
        {
          file: { name: "cable.pdf", type: fixture.contentType, size: fixture.bytes.length },
          bytes: fixture.bytes,
        },
        { client },
      );
      if (!added.ok) throw new Error(added.error);
      const release = await holdLock(userId);
      const reading = readBillJob(userId, added.id, {
        client,
        claude: stub(fixture.raw),
        today: TODAY,
      });
      expect(await outcome(reading)).toBe("waiting");
      await release();
      expect(await reading).toBe("read");
    });

    it("makes a deleted bill wait too, and then goes through", async () => {
      const userId = await person();
      const id = await pdf(userId, "cable-three-page");
      const release = await holdLock(userId);
      const deleting = deleteBill(userId, id, { client, today: TODAY });
      expect(await outcome(deleting)).toBe("waiting");
      await release();
      expect(await deleting).toBe(true);
      expect(await client.businessBill.count({ where: { id } })).toBe(0);
    });

    it("does not make one person wait for another's", async () => {
      const [alice, bob] = [await person(), await person()];
      const id = await pdf(bob, "cable-three-page");
      const release = await holdLock(alice);
      expect(await outcome(deleteBill(bob, id, { client, today: TODAY }))).toBe("finished");
      await release();
    });

    it("leaves both bills' findings made from both, when two finish at the same moment", async () => {
      const userId = await person();
      const [october, november] = [loadFixture("monthly-october"), loadFixture("monthly-november")];
      const add = async (f: typeof october, name: string) => {
        const added = await addBill(
          userId,
          { file: { name, type: f.contentType, size: f.bytes.length }, bytes: f.bytes },
          { client },
        );
        if (!added.ok) throw new Error(added.error);
        return added.id;
      };
      const [a, b] = [await add(october, "oct.pdf"), await add(november, "nov.pdf")];
      await Promise.all([
        readBillJob(userId, a, { client, claude: stub(october.raw), today: TODAY }),
        readBillJob(userId, b, { client, claude: stub(november.raw), today: TODAY }),
      ]);
      // The second bill's finding rests on the first: both were seen by whichever rebuilt last.
      const stored = await client.businessBillFinding.findMany({
        where: { userId },
        select: { billId: true, code: true },
      });
      expect(stored).toEqual([{ billId: b, code: "price_rose" }]);
    });
  });
});
