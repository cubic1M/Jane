import { createHash, randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import Anthropic from "@anthropic-ai/sdk";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BILL_READING_MAX_MINUTES } from "@/config/bills";
import { JOB_MAX_ATTEMPTS } from "@/config/jobs";
import { PrismaClient } from "@/generated/prisma/client";

const broken = vi.hoisted(() => ({ classify: false }));
vi.mock("./classify", async (original) => {
  const real = await original<typeof import("./classify")>();
  return {
    ...real,
    classifyLine: (...args: Parameters<typeof real.classifyLine>) => {
      if (broken.classify) throw new Error("something unexpected broke");
      return real.classifyLine(...args);
    },
  };
});
vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/track-quietly", () => ({ trackQuietly: vi.fn() }));
// The job's own handler reads through the app's client: here, the test database's. CI has no database
// behind DATABASE_URL.
const app = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return app.client;
  },
}));

import { logAudit } from "@/lib/audit";
import { decryptBytes } from "@/lib/crypto";
import { runJob } from "@/lib/jobs";
import { trackQuietly } from "@/lib/track-quietly";
import { deleteBill } from "./delete";
import { readBillFile } from "./file";
import { readBillJob } from "./read-job";
import { endStuckBill } from "./stuck";
import { addBill, retryBill } from "./upload";
import { loadFixture } from "./test-fixtures";

// The whole path against a real, migrated Postgres, with Claude always a stub: an upload is kept
// encrypted, a job reads it, the checks decide, the rows and findings are written in one transaction,
// and deleting a bill makes the findings of its account again. Nothing reaches Anthropic.

const url = process.env.TEST_DATABASE_URL;
const TODAY = "2026-12-09";

const done = (text: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });
function stub(responses: unknown[]) {
  let i = 0;
  const create = vi.fn(async () => {
    const next = responses[Math.min(i++, responses.length - 1)];
    if (next instanceof Error) throw next;
    return next;
  });
  return { create, claude: (() => ({ messages: { create } })) as never };
}
// A PDF with this many empty pages, written by hand (no xref: the reader rebuilds it).
function pdfOfPages(pages: number): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(" ")}] >>`,
    ...Array.from(
      { length: pages },
      () => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
    ),
  ];
  const body = objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join("");
  return Buffer.from(
    `%PDF-1.4\n${body}trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\n%%EOF\n`,
  );
}
const answerOf = (raw: unknown) => stub([done(JSON.stringify(raw))]);

describe.runIf(url)("a bill, from upload to findings, on a real database", () => {
  let client: PrismaClient;
  const people: string[] = [];

  async function person(id?: string) {
    const user = await client.user.create({
      data: { id, email: `bills-${crypto.randomUUID()}@example.com` },
    });
    people.push(user.id);
    return user.id;
  }
  const upload = (userId: string, bytes: Uint8Array, name = "bill.pdf", type = "application/pdf") =>
    addBill(userId, { file: { name, type, size: bytes.length }, bytes }, { client });

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    app.client = client;
  });
  const keys = () => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
  };
  beforeEach(() => {
    keys();
    vi.mocked(logAudit).mockClear();
    vi.mocked(trackQuietly).mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await client.$executeRaw`DELETE FROM jobs WHERE payload->>'userId' = ANY(${people})`;
    await client.user.deleteMany({ where: { id: { in: people } } });
    await client.$disconnect();
  });

  it("keeps the upload encrypted, reads it, and writes every row", async () => {
    const userId = await person();
    const fixture = loadFixture("cable-three-page");
    const added = await upload(userId, fixture.bytes);
    expect(added).toMatchObject({ ok: true, existing: false });
    if (!added.ok) return;

    // Stored encrypted, in its own table, never in the bill's row.
    const stored = await client.businessBillFile.findFirst({ where: { billId: added.id } });
    expect(Buffer.from(stored!.encryptedBytes).includes(fixture.bytes.subarray(0, 40))).toBe(false);
    expect(decryptBytes(stored!.encryptedBytes).equals(fixture.bytes)).toBe(true);
    const row = await client.businessBill.findUniqueOrThrow({ where: { id: added.id } });
    expect(row).toMatchObject({
      status: "uploaded",
      fileSha256: createHash("sha256").update(fixture.bytes).digest("hex"),
    });
    expect(Object.keys(row)).not.toContain("encryptedBytes");
    expect(await client.job.count({ where: { id: added.jobId! } })).toBe(1);

    const { claude, create } = answerOf(fixture.raw);
    expect(await readBillJob(userId, added.id, { client, claude, today: TODAY })).toBe("read");
    expect(create).toHaveBeenCalledTimes(1);

    const bill = await client.businessBill.findUniqueOrThrow({
      where: { id: added.id },
      include: { lines: true, services: true, notes: true, findings: true },
    });
    expect(bill).toMatchObject({
      status: "read",
      statusReason: null,
      checkLevel: "text_checked",
      vendorKey: "other",
      vendorNameOnBill: "Northline Business Internet",
      accountLast4: "0931",
      pageCount: 3,
      newChargesCents: fixture.expected.newChargesCents,
    });
    expect(bill.accountHash).toMatch(/^h1:[A-Za-z0-9_-]+:[0-9a-f]{64}$/);
    expect(bill.accountHash).not.toContain("881244700931");
    expect(bill.billDate?.toISOString()).toBe("2026-11-12T00:00:00.000Z");
    expect(bill.lines).toHaveLength(fixture.expected.lineCount as number);
    expect(bill.services).toHaveLength(3);
    expect(bill.notes).toHaveLength(fixture.expected.noteCount as number);
    expect(bill.lines.every((l) => l.quoteLevel === "row" || l.quoteLevel === "page")).toBe(true);
    // Classified by code: the fee heading is mixed with "taxes", the discount is a discount.
    const byDescription = Object.fromEntries(bill.lines.map((l) => [l.description, l.chargeClass]));
    expect(byDescription["New customer promotional discount"]).toBe("discount");
    expect(byDescription["Regulatory cost recovery"]).toBe("pass_through");
    expect(byDescription["Business Internet 300 Mbps"]).toBe("recurring");
    // The promotion's end is 73 days away on this day: nothing to flag.
    expect(bill.findings).toEqual([]);
    expect(bill.readerModel).toBeTruthy();
  });

  it("writes nothing about the bill's contents to the audit log or the analytics", async () => {
    const userId = await person();
    const fixture = loadFixture("voip-table");
    const added = await upload(userId, fixture.bytes);
    if (!added.ok) throw new Error("upload");
    await readBillJob(userId, added.id, {
      client,
      claude: answerOf(fixture.raw).claude,
      today: TODAY,
    });
    const text = JSON.stringify([
      vi.mocked(logAudit).mock.calls.map(([, event, target, meta]) => [event, target, meta]),
      vi.mocked(trackQuietly).mock.calls,
    ]);
    expect(text).toContain("business_bill_uploaded");
    expect(text).toContain("business_bill_read");
    for (const secret of [
      "Lakeside",
      "3590604",
      "Regulatory recovery",
      "Service location",
      "570.555",
      "Mill Lane",
      "40001234567",
    ]) {
      expect(text, secret).not.toContain(secret);
    }
  });

  it("reads a finished bill once, and replaces rows rather than doubling them when it runs again", async () => {
    const userId = await person();
    const fixture = loadFixture("carrier-invoice");
    const added = await upload(userId, fixture.bytes);
    if (!added.ok) throw new Error("upload");
    const { claude, create } = answerOf(fixture.raw);
    expect(await readBillJob(userId, added.id, { client, claude, today: TODAY })).toBe("read");
    expect(await readBillJob(userId, added.id, { client, claude, today: TODAY })).toBe("already");
    expect(create).toHaveBeenCalledTimes(1);
    // A job run again after a crash that left the bill "reading".
    await client.businessBill.update({ where: { id: added.id }, data: { status: "reading" } });
    expect(await readBillJob(userId, added.id, { client, claude, today: TODAY })).toBe("read");
    expect(await client.businessBillLine.count({ where: { billId: added.id } })).toBe(
      fixture.expected.lineCount,
    );
  });

  it("is a bill that is gone, or another person's, to anyone else", async () => {
    const [alice, bob] = [await person(), await person()];
    const fixture = loadFixture("cable-three-page");
    const added = await upload(alice, fixture.bytes);
    if (!added.ok) throw new Error("upload");
    const { claude, create } = answerOf(fixture.raw);
    expect(await readBillJob(bob, added.id, { client, claude, today: TODAY })).toBe("gone");
    expect(await readBillJob(alice, "nope", { client, claude, today: TODAY })).toBe("gone");
    expect(create).not.toHaveBeenCalled();
    expect(await readBillFile(bob, added.id, { client })).toBeNull();
    expect(await retryBill(bob, added.id, { client })).toEqual({ ok: false, jobId: null });
    expect(await deleteBill(bob, added.id, { client, today: TODAY })).toBe(false);
    expect(await client.businessBill.count({ where: { id: added.id } })).toBe(1);
  });

  describe("when the reading can't be used", () => {
    async function fresh(name = "cable-three-page") {
      const userId = await person();
      const fixture = loadFixture(name);
      const added = await upload(userId, fixture.bytes);
      if (!added.ok) throw new Error("upload");
      return { userId, id: added.id, fixture };
    }
    const status = (id: string) =>
      client.businessBill.findUniqueOrThrow({
        where: { id },
        select: { status: true, statusReason: true },
      });

    it("keeps a reading whose lines don't add up as needs_review, rows shown, no findings", async () => {
      const { userId, id, fixture } = await fresh();
      const raw = structuredClone(fixture.raw) as { lines: { description: string }[] };
      raw.lines = raw.lines.filter((l) => l.description !== "Cable modem rental");
      expect(
        await readBillJob(userId, id, { client, claude: answerOf(raw).claude, today: TODAY }),
      ).toBe("needs_review");
      expect(await status(id)).toEqual({ status: "needs_review", statusReason: "sum_mismatch" });
      expect(await client.businessBillLine.count({ where: { billId: id } })).toBeGreaterThan(10);
      expect(await client.businessBillFinding.count({ where: { billId: id } })).toBe(0);
    });

    it("keeps a reading with a line that isn't in the file as needs_review", async () => {
      const { userId, id, fixture } = await fresh();
      const raw = structuredClone(fixture.raw) as { lines: { description: string }[] };
      raw.lines[3].description = "Premium support plan";
      await readBillJob(userId, id, { client, claude: answerOf(raw).claude, today: TODAY });
      expect(await status(id)).toEqual({ status: "needs_review", statusReason: "quote_missing" });
      expect(
        (await client.businessBillLine.findMany({ where: { billId: id, quoteLevel: "missing" } }))
          .length,
      ).toBe(1);
    });

    it("fails a document that is not a bill", async () => {
      const { userId, id } = await fresh();
      expect(
        await readBillJob(userId, id, {
          client,
          claude: answerOf({ is_bill: false }).claude,
          today: TODAY,
        }),
      ).toBe("failed");
      expect(await status(id)).toEqual({ status: "failed", statusReason: "not_a_bill" });
    });

    it("fails an answer that was cut off as too long, without asking again", async () => {
      const { userId, id } = await fresh();
      const cut = stub([{ stop_reason: "max_tokens", content: [{ type: "text", text: "{" }] }]);
      expect(await readBillJob(userId, id, { client, claude: cut.claude, today: TODAY })).toBe(
        "failed",
      );
      expect(await status(id)).toEqual({ status: "failed", statusReason: "too_long" });
      expect(cut.create).toHaveBeenCalledTimes(1);
    });

    it("fails at once on an error that asking again won't fix", async () => {
      const { userId, id } = await fresh();
      const bad = stub([new Anthropic.APIError(400, undefined, "bad request", undefined)]);
      expect(await readBillJob(userId, id, { client, claude: bad.claude, today: TODAY })).toBe(
        "failed",
      );
      expect(await status(id)).toEqual({ status: "failed", statusReason: "read_failed" });
    });

    it("fails without a key, and says nothing was sent", async () => {
      const { userId, id } = await fresh();
      vi.stubEnv("ANTHROPIC_API_KEY", "");
      const none = answerOf({});
      expect(await readBillJob(userId, id, { client, claude: none.claude, today: TODAY })).toBe(
        "failed",
      );
      expect(none.create).not.toHaveBeenCalled();
    });

    it("tries again on a rate limit, counts its tries, and fails on the last", async () => {
      const { userId, id, fixture } = await fresh();
      const busy = stub([new Anthropic.APIError(429, undefined, "rate limited", undefined)]);
      for (let attempt = 1; attempt < JOB_MAX_ATTEMPTS; attempt++) {
        await expect(
          readBillJob(userId, id, { client, claude: busy.claude, today: TODAY }),
        ).rejects.toThrow(/api_429/);
        expect(await status(id)).toEqual({
          status: "reading",
          statusReason: `retrying_${attempt}`,
        });
      }
      expect(await readBillJob(userId, id, { client, claude: busy.claude, today: TODAY })).toBe(
        "failed",
      );
      expect(await status(id)).toEqual({ status: "failed", statusReason: "read_failed" });
      // A failed bill is tried again by its owner: back to the start, with a new job.
      const retried = await retryBill(userId, id, { client });
      expect(retried.ok).toBe(true);
      expect(await status(id)).toEqual({ status: "uploaded", statusReason: null });
      expect(
        await readBillJob(userId, id, {
          client,
          claude: answerOf(fixture.raw).claude,
          today: TODAY,
        }),
      ).toBe("read");
      expect(await retryBill(userId, id, { client })).toEqual({ ok: false, jobId: null });
    });

    it("recovers from a rate limit when the next try works", async () => {
      const { userId, id, fixture } = await fresh();
      const flaky = stub([
        new Anthropic.APIError(429, undefined, "rate limited", undefined),
        done(JSON.stringify(fixture.raw)),
      ]);
      await expect(
        readBillJob(userId, id, { client, claude: flaky.claude, today: TODAY }),
      ).rejects.toThrow();
      expect(await readBillJob(userId, id, { client, claude: flaky.claude, today: TODAY })).toBe(
        "read",
      );
      expect((await status(id)).statusReason).toBeNull();
    });
  });

  describe("the same bill twice", () => {
    it("opens the first when the same file comes again, with no second read", async () => {
      const userId = await person();
      const fixture = loadFixture("cable-three-page");
      const first = await upload(userId, fixture.bytes);
      const second = await upload(userId, fixture.bytes, "again.pdf");
      expect(
        first.ok && second.ok && second.id === first.id && second.existing && second.jobId === null,
      ).toBe(true);
      expect(await client.businessBill.count({ where: { userId } })).toBe(1);
      expect(
        await client.job.count({
          where: { payload: { path: ["billId"], equals: first.ok ? first.id : "" } },
        }),
      ).toBe(1);
    });

    it("makes no findings from a second copy of a bill (other bytes, same account and date)", async () => {
      const userId = await person();
      const [a, b] = [loadFixture("scan-pdf"), loadFixture("corrupt-pdf")];
      const first = await upload(userId, a.bytes);
      const second = await upload(userId, b.bytes, "copy.pdf");
      if (!first.ok || !second.ok) throw new Error("upload");
      await readBillJob(userId, first.id, { client, claude: answerOf(a.raw).claude, today: TODAY });
      expect(
        await readBillJob(userId, second.id, {
          client,
          claude: answerOf(a.raw).claude,
          today: TODAY,
        }),
      ).toBe("needs_review");
      const twin = await client.businessBill.findUniqueOrThrow({ where: { id: second.id } });
      expect(twin).toMatchObject({ status: "needs_review", statusReason: "same_bill_twice" });
    });
  });

  describe("findings across the bills of one account", () => {
    async function twoMonths() {
      const userId = await person();
      const [september, november] = [
        loadFixture("monthly-september"),
        loadFixture("monthly-november"),
      ];
      const sep = await upload(userId, september.bytes, "september.pdf");
      const nov = await upload(userId, november.bytes, "november.pdf");
      if (!sep.ok || !nov.ok) throw new Error("upload");
      const read = (id: string, fixture: typeof september, raw: unknown = fixture.raw) =>
        readBillJob(userId, id, { client, claude: answerOf(raw).claude, today: TODAY });
      return { userId, sep: sep.id, nov: nov.id, september, november, read };
    }
    const codes = async (billId: string) =>
      (await client.businessBillFinding.findMany({ where: { billId } })).map((f) => f.code);

    it("finds a price that rose once the second bill is read, and drops it when the first is deleted", async () => {
      const { userId, sep, nov, september, november, read } = await twoMonths();
      expect(await read(sep, september)).toBe("read");
      expect(await read(nov, november)).toBe("read");
      expect(await codes(nov)).toEqual(["price_rose"]);
      const finding = await client.businessBillFinding.findFirstOrThrow({ where: { billId: nov } });
      expect(finding).toMatchObject({
        amountCents: 1000,
        per: "month",
        ruleVersion: 1,
        confidencePct: 90,
      });
      expect(finding.lineIds).toHaveLength(2);
      expect(finding.facts).toMatchObject({ fromCents: 8999, toCents: 9999 });
      expect(await codes(sep)).toEqual([]);

      expect(await deleteBill(userId, sep, { client, today: TODAY })).toBe(true);
      expect(await codes(nov)).toEqual([]);
      expect(await client.businessBillLine.count({ where: { billId: sep } })).toBe(0);
      expect(await client.businessBillFile.count({ where: { billId: sep } })).toBe(0);
    });

    it("finds it just the same when the later bill is read first", async () => {
      const { sep, nov, september, november, read } = await twoMonths();
      await read(nov, november);
      expect(await codes(nov)).toEqual([]);
      await read(sep, september);
      expect(await codes(nov)).toEqual(["price_rose"]);
    });

    it("never compares bills of two accounts", async () => {
      const { sep, nov, september, november, read } = await twoMonths();
      const other = structuredClone(november.raw) as { header: Record<string, string> };
      // The same bill, but the reader saw another account number.
      other.header.account_number = "9999000";
      await read(sep, september);
      await read(nov, november, other);
      expect(await codes(nov)).toEqual([]);
    });

    it("never compares the same account number at two vendors", async () => {
      const { sep, nov, september, november, read } = await twoMonths();
      const other = structuredClone(november.raw) as { header: Record<string, string> };
      other.header.vendor_name = "Nextiva";
      await read(sep, september);
      await read(nov, november, other);
      expect(await codes(nov)).toEqual([]);
    });

    it("finds no price rise between two bills that could only be read from a scan", async () => {
      const userId = await person();
      const [a, b] = [loadFixture("scan-pdf"), loadFixture("corrupt-pdf")];
      const first = await upload(userId, a.bytes);
      const second = await upload(userId, b.bytes, "second.pdf");
      if (!first.ok || !second.ok) throw new Error("upload");
      // The monthly answers over files with no text layer: read, but never complete.
      for (const [id, name] of [
        [first.id, "monthly-september"],
        [second.id, "monthly-november"],
      ] as const) {
        const raw = loadFixture(name).raw;
        expect(
          await readBillJob(userId, id, { client, claude: answerOf(raw).claude, today: TODAY }),
        ).toBe("read");
      }
      expect(await codes(second.id)).toEqual([]);
    });
  });

  describe("the upload's checks", () => {
    it("refuses what is not a PDF or a picture, an empty file and one that is too big", async () => {
      const userId = await person();
      expect(await upload(userId, Buffer.from("hello world"), "a.pdf")).toEqual({
        ok: false,
        error: "Upload a PDF, JPEG, PNG or WebP file.",
      });
      expect(await upload(userId, new Uint8Array())).toMatchObject({
        ok: false,
        error: "That file is empty.",
      });
      const big = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(4 * 1024 * 1024)]);
      expect(await upload(userId, big)).toMatchObject({
        ok: false,
        error: expect.stringContaining("larger than 4 MB"),
      });
      expect(await client.businessBill.count({ where: { userId } })).toBe(0);
    });

    it("refuses a PDF of more than 40 pages, and lets a PDF that won't open through to be read as a scan", async () => {
      const userId = await person();
      const result = await upload(userId, pdfOfPages(41));
      expect(result).toEqual({
        ok: false,
        error: "That bill has 41 pages. Jane reads bills of up to 40 pages for now.",
      });
      expect((await upload(userId, loadFixture("corrupt-pdf").bytes)).ok).toBe(true);
    });

    it("refuses a PNG named as a PDF, and accepts a picture", async () => {
      const userId = await person();
      const png = loadFixture("image-png").bytes;
      expect(await upload(userId, png, "bill.pdf", "application/pdf")).toMatchObject({ ok: false });
      expect((await upload(userId, png, "bill.png", "image/png")).ok).toBe(true);
    });

    it("refuses while uploads are switched off, and for a sample person", async () => {
      const userId = await person();
      vi.stubEnv("KILL_UPLOADS", "1");
      expect(await upload(userId, loadFixture("cable-three-page").bytes)).toMatchObject({
        ok: false,
      });
      vi.unstubAllEnvs();
      keys();
      const sample = await person(`trial_${crypto.randomUUID()}`);
      expect(await upload(sample, loadFixture("cable-three-page").bytes)).toMatchObject({
        ok: false,
      });
      expect(await client.businessBill.count({ where: { userId: { in: [userId, sample] } } })).toBe(
        0,
      );
    });

    it("keeps one business for the person, whatever number of bills", async () => {
      const userId = await person();
      await upload(userId, loadFixture("scan-pdf").bytes);
      await upload(userId, loadFixture("corrupt-pdf").bytes);
      expect(await client.business.count({ where: { userId } })).toBe(1);
    });
  });

  describe("a bill never reads for ever", () => {
    afterEach(() => {
      broken.classify = false;
    });

    it("ends as failed on the job's last try when something unexpected breaks every time", async () => {
      const userId = await person();
      const fixture = loadFixture("cable-three-page");
      const added = await upload(userId, fixture.bytes);
      if (!added.ok) throw new Error("upload");
      broken.classify = true;
      const { claude } = answerOf(fixture.raw);
      const state = () =>
        client.businessBill.findUniqueOrThrow({
          where: { id: added.id },
          select: { status: true, statusReason: true },
        });
      for (let attempt = 1; attempt < JOB_MAX_ATTEMPTS; attempt++) {
        await expect(
          readBillJob(userId, added.id, { client, claude, today: TODAY }),
        ).rejects.toThrow("something unexpected broke");
        expect(await state()).toEqual({ status: "reading", statusReason: `retrying_${attempt}` });
      }
      expect(await readBillJob(userId, added.id, { client, claude, today: TODAY })).toBe("failed");
      expect(await state()).toEqual({ status: "failed", statusReason: "read_failed" });
      // Nothing half written, and the owner can try again.
      expect(await client.businessBillLine.count({ where: { billId: added.id } })).toBe(0);
      expect(
        vi
          .mocked(logAudit)
          .mock.calls.some(
            ([, event, , meta]) =>
              event === "business_bill_failed" &&
              (meta as { reason: string }).reason === "unexpected_error",
          ),
      ).toBe(true);
      expect((await retryBill(userId, added.id, { client })).ok).toBe(true);
      broken.classify = false;
      expect(await readBillJob(userId, added.id, { client, claude, today: TODAY })).toBe("read");
    });

    it("tries again after an unexpected break, and reads when it works", async () => {
      const userId = await person();
      const fixture = loadFixture("cable-three-page");
      const added = await upload(userId, fixture.bytes);
      if (!added.ok) throw new Error("upload");
      broken.classify = true;
      const { claude } = answerOf(fixture.raw);
      await expect(
        readBillJob(userId, added.id, { client, claude, today: TODAY }),
      ).rejects.toThrow();
      broken.classify = false;
      expect(await readBillJob(userId, added.id, { client, claude, today: TODAY })).toBe("read");
    });

    it("ends a bill that has read past the limit, and no sooner, whatever became of its job", async () => {
      const userId = await person();
      const added = await upload(userId, loadFixture("cable-three-page").bytes);
      if (!added.ok) throw new Error("upload");
      const [soon, late] = [BILL_READING_MAX_MINUTES - 1, BILL_READING_MAX_MINUTES + 1];
      const idle = async (minutes: number, status: string) =>
        client.$executeRaw`UPDATE business_bills SET status = ${status}, updated_at = now() - make_interval(mins => ${minutes}) WHERE id = ${added.id}`;
      const state = () =>
        client.businessBill.findUniqueOrThrow({
          where: { id: added.id },
          select: { status: true, statusReason: true },
        });

      await idle(soon, "reading");
      expect(await endStuckBill(userId, added.id, { client })).toBe(false);
      expect((await state()).status).toBe("reading");
      await idle(late, "reading");
      expect(await endStuckBill(userId, added.id, { client })).toBe(true);
      expect(await state()).toEqual({ status: "failed", statusReason: "read_failed" });
      // Once: a bill that is failed, or finished, is left alone.
      expect(await endStuckBill(userId, added.id, { client })).toBe(false);
      await idle(late, "read");
      expect(await endStuckBill(userId, added.id, { client })).toBe(false);
      await idle(late, "uploaded");
      expect(await endStuckBill(userId, added.id, { client })).toBe(true);
      // Someone else's bill is not theirs to end.
      await idle(late, "reading");
      expect(await endStuckBill(await person(), added.id, { client })).toBe(false);
    });
  });

  it("makes one business when a person's first two uploads arrive at the same moment", async () => {
    for (let round = 0; round < 5; round++) {
      const userId = await person();
      const [a, b] = [loadFixture("scan-pdf"), loadFixture("corrupt-pdf")];
      const [first, second] = await Promise.all([
        upload(userId, a.bytes),
        upload(userId, b.bytes, "other.pdf"),
      ]);
      expect(first.ok && second.ok).toBe(true);
      expect(await client.business.count({ where: { userId } })).toBe(1);
      const businesses = await client.businessBill.findMany({
        where: { userId },
        select: { businessId: true },
      });
      expect(new Set(businesses.map((x) => x.businessId)).size).toBe(1);
      expect(businesses).toHaveLength(2);
    }
  });

  it("runs from the job queue: the job's own handler reads the bill (and with no key, fails it plainly)", async () => {
    const userId = await person();
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const added = await upload(userId, loadFixture("cable-three-page").bytes);
    if (!added.ok || !added.jobId) throw new Error("upload");
    expect(await runJob(added.jobId, { client })).toBe("done");
    expect(
      await client.businessBill.findUniqueOrThrow({
        where: { id: added.id },
        select: { status: true },
      }),
    ).toEqual({ status: "failed" });
  });
});
