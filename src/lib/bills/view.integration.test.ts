import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BILL_READING_MAX_MINUTES } from "@/config/bills";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/track-quietly", () => ({ trackQuietly: vi.fn() }));

import { readBillJob } from "./read-job";
import { loadFixture } from "./test-fixtures";
import { addBill } from "./upload";
import { billStatus, listBills, loadBillView, noteInterest } from "./view";

// What the pages show, read through the person's own scoped client: the list, a report with its
// evidence (some of it on an earlier bill), and the small answers the routes and buttons give.

const url = process.env.TEST_DATABASE_URL;
const KEY = randomBytes(32).toString("base64");
const TODAY = "2026-12-09";
const done = (raw: unknown) => ({
  stop_reason: "end_turn",
  content: [{ type: "text", text: JSON.stringify(raw) }],
});
const stub = (raw: unknown) => (() => ({ messages: { create: async () => done(raw) } })) as never;

describe.runIf(url)("what the bill pages read", () => {
  let client: PrismaClient;
  const people: string[] = [];

  async function person() {
    const user = await client.user.create({
      data: { email: `view-${crypto.randomUUID()}@example.com` },
    });
    people.push(user.id);
    return user.id;
  }
  async function bill(
    userId: string,
    fixtureName: string,
    raw: unknown = loadFixture(fixtureName).raw,
  ) {
    const fixture = loadFixture(fixtureName);
    const added = await addBill(
      userId,
      {
        file: { name: `${fixtureName}.pdf`, type: fixture.contentType, size: fixture.bytes.length },
        bytes: fixture.bytes,
      },
      { client },
    );
    if (!added.ok) throw new Error(added.error);
    await readBillJob(userId, added.id, { client, claude: stub(raw), today: TODAY });
    return added.id;
  }
  const month = (date: string, bump = 0) => {
    const raw = structuredClone(loadFixture("scan-pdf").raw) as {
      header: Record<string, string>;
      lines: { description: string; amount: string; quote: string; is_subtotal: boolean }[];
    };
    Object.assign(raw.header, { bill_date: date, period_start: "", period_end: "", due_date: "" });
    for (const line of raw.lines) {
      if (line.description === "Business Internet 300 Mbps") {
        const was = line.amount;
        line.amount = (89.99 + bump / 100).toFixed(2);
        // The bill that printed this amount prints it in its own line.
        line.quote = line.quote.replace(`$${was}`, `$${line.amount}`);
      }
    }
    const sum = raw.lines
      .filter((l) => !l.is_subtotal)
      .reduce((s, l) => s + Math.round(parseFloat(l.amount) * 100), 0);
    raw.header.new_charges = (sum / 100).toFixed(2);
    return raw;
  };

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

  it("says plainly that nothing is wrong, with what was and was not checked", async () => {
    const userId = await person();
    const id = await bill(userId, "cable-three-page");
    const view = await loadBillView(userId, id, { client });
    expect(view).toMatchObject({
      status: "read",
      statusLabel: "Checked",
      title: "Northline Business Internet",
      titleIsFromBill: true,
      accountLast4: "0931",
      billDate: "2026-11-12",
      checkLevel: "text_checked",
      items: [],
      report: { state: "nothing", headline: "Jane checked this bill and found nothing to flag." },
    });
    expect(view?.report.checked).toContain("The lines add up to the charges the bill states.");
    expect(view?.report.notChecked).toContain(
      "Price changes and ended discounts need an earlier bill from the same account.",
    );
    expect(view?.lines.length).toBeGreaterThan(10);
    expect(view?.services).toHaveLength(3);
    expect(view?.services[0]).toMatchObject({
      kind: "internet",
      speedDownMbps: 300,
      speedUpMbps: 30,
    });
    expect(JSON.stringify(view)).not.toContain("encrypted");
  });

  it("shows a finding with its evidence, including a line on an earlier bill", async () => {
    const userId = await person();
    const oct = await bill(userId, "scan-pdf", month("2026-10-12"));
    const nov = await bill(userId, "corrupt-pdf", month("2026-11-12", 1000));
    const view = await loadBillView(userId, nov, { client });
    expect(view?.report).toMatchObject({
      state: "findings",
      headline: "1 thing on this bill may be worth a look.",
    });
    const [item] = view!.items;
    expect(item).toMatchObject({
      code: "price_rose",
      title: "One monthly charge went up by about $10.00",
      amount: "about $10.00 a month",
    });
    expect(item.confidencePct).toBeLessThanOrEqual(70);
    expect(item.evidence).toHaveLength(2);
    const [now, was] = item.evidence;
    expect(now).toMatchObject({
      kind: "line",
      description: "Business Internet 300 Mbps",
      amountCents: 9999,
      onBillDated: null,
    });
    expect(was).toMatchObject({ kind: "line", amountCents: 8999, onBillDated: "2026-10-12" });
    // The earlier bill had no earlier one, and says so.
    expect((await loadBillView(userId, oct, { client }))?.report.notChecked).toContain(
      "Price changes and ended discounts need an earlier bill from the same account.",
    );
    expect((await loadBillView(userId, nov, { client }))?.report.notChecked).not.toContain(
      "Price changes and ended discounts need an earlier bill from the same account.",
    );
  });

  it("lists the person's bills newest first, with a plain word for each state", async () => {
    const userId = await person();
    await bill(userId, "scan-pdf", month("2026-10-12"));
    await bill(userId, "corrupt-pdf", month("2026-11-12", 1000));
    const waiting = loadFixture("image-png");
    const added = await addBill(
      userId,
      {
        file: { name: "photo.png", type: "image/png", size: waiting.bytes.length },
        bytes: waiting.bytes,
      },
      { client },
    );
    if (!added.ok) throw new Error("upload");
    const rows = await listBills(userId, { client });
    expect(rows.map((r) => [r.billDate, r.statusLabel, r.findingCount])).toEqual([
      [null, "Reading", 0],
      ["2026-11-12", "Checked", 1],
      ["2026-10-12", "Checked", 0],
    ]);
    expect(rows[1].title).toBe("Northline Business Internet");
  });

  it("shows a reading that could not be checked with why, and no findings", async () => {
    const userId = await person();
    const raw = structuredClone(loadFixture("cable-three-page").raw) as { lines: unknown[] };
    raw.lines.pop();
    const view = await loadBillView(userId, await bill(userId, "cable-three-page", raw), {
      client,
    });
    expect(view?.report).toMatchObject({ state: "needs_review", items: [] });
    expect(view?.statusLabel).toBe("Couldn't check");
    expect(view?.report.notChecked).toEqual([
      "The lines Jane read do not add up to the total on the bill, so a line may have been missed.",
    ]);
  });

  it("shows nothing of another person's bill", async () => {
    const [alice, bob] = [await person(), await person()];
    const id = await bill(alice, "cable-three-page");
    expect(await loadBillView(bob, id, { client })).toBeNull();
    expect(await billStatus(bob, id, { client })).toBeNull();
    expect(await listBills(bob, { client })).toEqual([]);
    expect(await noteInterest(bob, id, new Date(), { client })).toBe(false);
    expect((await loadBillView(alice, id, { client }))?.handleClicked).toBe(false);
  });

  it("notes interest once, keeps the first time, and does nothing else", async () => {
    const userId = await person();
    const id = await bill(userId, "cable-three-page");
    const first = new Date("2026-12-09T10:00:00Z");
    expect(await noteInterest(userId, id, first, { client })).toBe(true);
    expect(await noteInterest(userId, id, new Date("2026-12-10T10:00:00Z"), { client })).toBe(true);
    const row = await client.businessBill.findUniqueOrThrow({ where: { id } });
    expect(row.handleClickedAt?.toISOString()).toBe(first.toISOString());
    expect(row.status).toBe("read");
    expect(await client.job.count({ where: { payload: { path: ["billId"], equals: id } } })).toBe(
      1,
    );
    expect((await loadBillView(userId, id, { client }))?.handleClicked).toBe(true);
    expect(await billStatus(userId, id, { client })).toEqual({ status: "read", reason: null });
  });

  it("shows an earlier bill's own quote, amount and check level on its line, not this bill's", async () => {
    const userId = await person();
    // October read from a scan (nothing to check it against), $79.99; November a PDF found in its file, $89.99.
    const oct = await bill(userId, "scan-pdf", month("2026-10-12", -1000));
    const nov = await bill(userId, "cable-three-page");
    const view = await loadBillView(userId, nov, { client });
    const [item] = view!.items;
    expect(item.code).toBe("price_rose");
    const [now, was] = item.evidence;
    expect(now).toMatchObject({ kind: "line", amountCents: 8999, onBillDated: null });
    expect(now.kind === "line" && now.quote).toContain("$89.99");
    expect(["row", "page"]).toContain(now.checked);
    expect(was).toMatchObject({
      kind: "line",
      amountCents: 7999,
      onBillDated: "2026-10-12",
      checked: "none",
    });
    expect(was.kind === "line" && was.quote).toContain("$79.99");
    expect(was.kind === "line" && was.quote).not.toContain("$89.99");
    // It is the very row saved for the earlier bill.
    const row = await client.businessBillLine.findFirstOrThrow({
      where: { billId: oct, description: "Business Internet 300 Mbps" },
    });
    expect(was).toMatchObject({ id: row.id, quote: row.quote, page: row.page });
    expect(row.quoteLevel).toBeNull();
  });

  it("gives every line a fee list decided the provider's own page, in the evidence too", async () => {
    const userId = await person();
    const raw = structuredClone(loadFixture("blocks-three-col").raw) as {
      header: Record<string, string>;
    };
    raw.header.vendor_name = "AT&T Mobility LLC";
    const id = await bill(userId, "blocks-three-col", raw);
    const lines = await client.businessBillLine.findMany({ where: { billId: id } });
    const listed = lines.filter((l) => l.classSource === "label_list");
    expect(listed.length).toBeGreaterThanOrEqual(5);
    for (const line of listed) {
      expect(line.sourceUrl, line.description).toMatch(/^https:\/\/www\.att\.com\//);
    }
    // And none that no list decided has one.
    for (const line of lines.filter((l) => l.classSource !== "label_list")) {
      expect(line.sourceUrl).toBeNull();
    }
    const view = await loadBillView(userId, id, { client });
    const fees = view!.items.find((i) => i.code === "company_fee")!;
    expect(fees.evidence).toHaveLength(3);
    for (const e of fees.evidence) expect(e.kind === "line" && e.sourceUrl).toMatch(/att\.com/);
  });

  it("ends a bill that has read too long when its page or its status is asked for", async () => {
    const userId = await person();
    const id = await bill(userId, "cable-three-page");
    const stale = (minutes: number) =>
      client.$executeRaw`UPDATE business_bills SET status = 'reading', updated_at = now() - make_interval(mins => ${minutes}) WHERE id = ${id}`;
    await stale(BILL_READING_MAX_MINUTES - 1);
    expect(await billStatus(userId, id, { client })).toEqual({ status: "reading", reason: null });
    await stale(BILL_READING_MAX_MINUTES + 1);
    expect(await billStatus(userId, id, { client })).toEqual({
      status: "failed",
      reason: "read_failed",
    });
    await stale(BILL_READING_MAX_MINUTES + 1);
    const view = await loadBillView(userId, id, { client });
    expect(view).toMatchObject({ status: "failed", report: { state: "failed" } });
    expect(view?.report.headline).toBe(
      "Jane could not read this file. Try again later, or upload a clearer copy.",
    );
  });
});
