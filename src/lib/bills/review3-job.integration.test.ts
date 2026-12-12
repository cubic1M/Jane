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
import { addBill } from "./upload";
import { listBills, loadBillView } from "./view";

// Round 3, on a real database: G1 (two copies of one bill read together), G2 (the person's lock comes
// before any row is touched), G6 and G8 as the pages show them.

const url = process.env.TEST_DATABASE_URL;
const KEY = randomBytes(32).toString("base64");
const TODAY = "2026-12-09";
const NOW = new Date("2026-12-09T20:00:00Z");
const stub = (raw: unknown) =>
  (() => ({
    messages: {
      create: async () => ({
        stop_reason: "end_turn",
        content: [{ type: "text", text: JSON.stringify(raw) }],
      }),
    },
  })) as never;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.runIf(url)("the bill check, round 3, on a real database", () => {
  let client: PrismaClient;
  const people: string[] = [];

  async function person() {
    const user = await client.user.create({
      data: { email: `review3-${crypto.randomUUID()}@example.com` },
    });
    people.push(user.id);
    return user.id;
  }
  async function upload(userId: string, name: string, bytes: Uint8Array, type: string) {
    const added = await addBill(
      userId,
      { file: { name, type, size: bytes.length }, bytes },
      { client },
    );
    if (!added.ok) throw new Error(added.error);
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

  // The lock a transaction of the person's takes (rebuild.ts lockBills), held here from outside.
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
  // Whether the bill's row is free for anyone to lock right now: a transaction that has already written or
  // deleted it (and so holds its row) makes this fail at once.
  const rowIsFree = (id: string) =>
    client.$queryRaw`SELECT id FROM business_bills WHERE id = ${id} FOR UPDATE NOWAIT`.then(
      () => true,
      () => false,
    );

  describe("G1: the same bill uploaded twice at the same moment is one bill and one copy", () => {
    it("ends with exactly one read and one same_bill_twice", async () => {
      const userId = await person();
      // Two files of one bill (other bytes), read together, as two uploads in one second would be.
      const [a, b] = [loadFixture("scan-pdf"), loadFixture("corrupt-pdf")];
      const [first, second] = [
        await upload(userId, "a.pdf", a.bytes, "application/pdf"),
        await upload(userId, "b.pdf", b.bytes, "application/pdf"),
      ];
      const results = await Promise.all([
        readBillJob(userId, first, { client, claude: stub(a.raw), today: TODAY }),
        readBillJob(userId, second, { client, claude: stub(a.raw), today: TODAY }),
      ]);
      expect([...results].sort()).toEqual(["needs_review", "read"]);
      const rows = await client.businessBill.findMany({
        where: { userId },
        select: { status: true, statusReason: true },
      });
      expect(rows.map((r) => `${r.status}:${r.statusReason}`).sort()).toEqual([
        "needs_review:same_bill_twice",
        "read:null",
      ]);
    });

    it("does the same for three at once, and for the same invoice number", async () => {
      const userId = await person();
      const png = loadFixture("image-png");
      const raw = structuredClone(png.raw) as { header: Record<string, string> };
      raw.header.invoice_number = "INV-5150";
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        const bytes = Buffer.concat([png.bytes, Buffer.from([i + 1])]);
        ids.push(await upload(userId, `p${i}.png`, bytes, "image/png"));
      }
      const results = await Promise.all(
        ids.map((id) => readBillJob(userId, id, { client, claude: stub(raw), today: TODAY })),
      );
      expect(results.filter((r) => r === "read")).toHaveLength(1);
      expect(results.filter((r) => r === "needs_review")).toHaveLength(2);
    });
  });

  describe("G2: the person's lock is the first thing a transaction takes", () => {
    it("a read that finishes while the lock is held has touched no row of the bill yet", async () => {
      const userId = await person();
      const fixture = loadFixture("cable-three-page");
      const id = await upload(userId, "c.pdf", fixture.bytes, "application/pdf");
      const release = await holdLock(userId);
      const reading = readBillJob(userId, id, { client, claude: stub(fixture.raw), today: TODAY });
      await sleep(600);
      expect(await rowIsFree(id)).toBe(true);
      await release();
      expect(await reading).toBe("read");
    });

    it("a delete that waits for the lock has deleted nothing, and holds no row", async () => {
      const userId = await person();
      const fixture = loadFixture("cable-three-page");
      const id = await upload(userId, "c.pdf", fixture.bytes, "application/pdf");
      await readBillJob(userId, id, { client, claude: stub(fixture.raw), today: TODAY });
      const release = await holdLock(userId);
      const deleting = deleteBill(userId, id, { client, today: TODAY });
      await sleep(600);
      expect(await rowIsFree(id)).toBe(true);
      await release();
      expect(await deleting).toBe(true);
    });

    it("a delete and a read of one account at the same moment both finish", async () => {
      const userId = await person();
      const [oct, nov] = [loadFixture("monthly-october"), loadFixture("monthly-november")];
      const [a, b] = [
        await upload(userId, "oct.pdf", oct.bytes, "application/pdf"),
        await upload(userId, "nov.pdf", nov.bytes, "application/pdf"),
      ];
      await readBillJob(userId, a, { client, claude: stub(oct.raw), today: TODAY });
      const [deleted, read] = await Promise.all([
        deleteBill(userId, a, { client, today: TODAY }),
        readBillJob(userId, b, { client, claude: stub(nov.raw), today: TODAY }),
      ]);
      expect(deleted).toBe(true);
      expect(read).toBe("read");
    });
  });

  describe("G8: what the list says of a bill read from a picture", () => {
    it("says so, and the page's headline says the same", async () => {
      const userId = await person();
      const png = loadFixture("image-png");
      const id = await upload(userId, "p.png", png.bytes, "image/png");
      await readBillJob(userId, id, { client, claude: stub(png.raw), today: TODAY });
      const [row] = await listBills(userId, { client, now: NOW });
      expect(row.outcome).toBe("Read from a picture: nothing to flag");
      const view = await loadBillView(userId, id, { client, now: NOW });
      expect(view?.report.outcome).toBe(row.outcome);
    });
  });
});
