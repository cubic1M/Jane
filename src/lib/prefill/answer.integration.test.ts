import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
// The flag is off for real accounts today; most tests are of a real person's answer, so it is turned
// on here, and one test turns it back off.
const flag = vi.hoisted(() => ({ real: true }));
vi.mock("@/config/prefill-flags", async (original) => ({
  ...(await original<typeof import("@/config/prefill-flags")>()),
  sheetOn: (sample: boolean) => flag.real || sample,
}));

import { RATE_LIMITS } from "@/config/rate-limits";
import { RECORD_LIMITS } from "@/config/record-facts";
import { hit } from "@/lib/rate-limit";
import { track } from "@/lib/analytics";
import { logAudit } from "@/lib/audit";
import { answerBlank, NOT_FOUND, type AnswerInput } from "@/lib/prefill/answer";
import { recordFillEvent } from "@/lib/prefill/event";
import { loadView } from "@/lib/prefill/view";

// Answering a blank and the funnel event, against a real, migrated Postgres: the subject comes from
// the person's own finding and never from the request, the value is checked by the blank's own type,
// a sample person and a sensitive company write nothing, and nothing a person typed is in the audit
// log, an event or a refusal.

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-12-01T18:00:00Z");

describe.runIf(url)("answering a blank on a fill sheet", () => {
  let client: PrismaClient;
  const made: string[] = [];

  const person = async (id?: string) => {
    const user = await client.user.create({
      data: {
        ...(id ? { id } : {}),
        email: `fill-answer-${crypto.randomUUID()}@example.com`,
        name: "Priya Raman",
      },
    });
    made.push(user.id);
    return user.id;
  };
  const evidence = (merchant = "Obscure Gadget Club") => ({
    merchant,
    frequency: "MONTHLY",
    lastAmountCents: 1549,
    annualCostCents: 18588,
    charges: [{ id: "t1", date: "2026-11-03", amountCents: 1549, description: "GADGET CLUB 01" }],
  });
  const finding = (userId: string, merchant?: string) =>
    client.finding.create({
      data: {
        userId,
        type: "subscription_review",
        key: `k-${crypto.randomUUID()}`,
        title: "A card",
        confidence: "high",
        evidence: evidence(merchant),
      },
    });
  const ask = (
    userId: string,
    input: Partial<AnswerInput> & Pick<AnswerInput, "ref">,
  ): ReturnType<typeof answerBlank> =>
    answerBlank(
      userId,
      {
        entry: "cancel-subscription-email",
        blank: "to",
        value: "help@gadgetclub.example",
        applied: [],
        ...input,
      },
      { client, now: NOW },
    );
  const rows = (userId: string) => client.recordFact.findMany({ where: { userId } });

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: made } } });
    await client.$disconnect();
  });

  it("keeps an answer through the store, about the person's own finding's company, and gives the fresh sheet", async () => {
    const userId = await person();
    const f = await finding(userId);
    const result = await ask(userId, { ref: f.id, value: " Help@GadgetClub.example " });
    expect(result).toMatchObject({ ok: true, kept: true, note: null });
    if (!result.ok) return;
    expect(result.view.sheet.blanks.find((b) => b.id === "to")).toMatchObject({
      value: "help@gadgetclub.example",
      source: "told",
    });
    expect(result.view.sheet.missing.map((m) => m.blankId)).not.toContain("to");
    const kept = await rows(userId);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      key: "merchant.support_email",
      subjectKind: "merchant",
      subjectKey: "obscure gadget club",
      origin: "told",
      sourceRef: "fill:cancel-subscription-email:to",
    });
    // The store's audit line holds the key and the area, not the subject or the value.
    expect(logAudit).toHaveBeenCalledWith(
      expect.anything(),
      "record_fact_saved",
      expect.anything(),
      { key: "merchant.support_email", area: "merchant" },
    );
    expect(JSON.stringify(vi.mocked(logAudit).mock.calls)).not.toContain("gadgetclub");
    // Opened again later, it is asked no more.
    const again = await loadView(userId, "cancel-subscription-email", f.id, { client, now: NOW });
    expect(again?.sheet.blanks.find((b) => b.id === "to")?.value).toBe("help@gadgetclub.example");
  });

  it("writes a bank's email under the person's own bank link, never a key from the request", async () => {
    const userId = await person();
    const item = await client.plaidItem.create({
      data: {
        userId,
        plaidItemId: `item-${crypto.randomUUID()}`,
        accessTokenEncrypted: "x",
        institutionName: "Harbor Credit Union",
      },
    });
    const account = await client.account.create({
      data: {
        userId,
        source: "plaid",
        itemId: item.id,
        name: "Checking",
        mask: "4821",
        type: "depository",
        subtype: "checking",
      },
    });
    const f = await client.finding.create({
      data: {
        userId,
        type: "bank_fees",
        key: `k-${crypto.randomUUID()}`,
        title: "Fees",
        confidence: "high",
        evidence: {
          accountId: account.id,
          totalCents: 6800,
          months: 3,
          transactions: [
            {
              id: "a",
              date: "2026-10-09",
              amountCents: 3400,
              description: "OVERDRAFT FEE",
              category: "BANK_FEES_OVERDRAFT_FEES",
            },
            {
              id: "b",
              date: "2026-10-21",
              amountCents: 3400,
              description: "OVERDRAFT FEE",
              category: "BANK_FEES_OVERDRAFT_FEES",
            },
          ],
        },
      },
    });
    const result = await ask(userId, {
      ref: f.id,
      entry: "fee-refund-request",
      value: "fees@harbor.example",
    });
    expect(result.ok && result.kept).toBe(true);
    const kept = await rows(userId);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      key: "bank.support_email",
      subjectKind: "bank",
      subjectKey: item.id,
      area: "bank",
    });
  });

  it("is the same 404 for a real person while the flag is off, and takes and keeps nothing", async () => {
    const userId = await person();
    const f = await finding(userId);
    flag.real = false;
    try {
      expect(await ask(userId, { ref: f.id })).toEqual({
        ok: false,
        status: 404,
        error: NOT_FOUND,
      });
      expect(
        await recordFillEvent(
          userId,
          { entry: "cancel-subscription-email", ref: f.id, action: "opened" },
          { client, now: NOW },
        ),
      ).toBe(false);
      expect(await rows(userId)).toHaveLength(0);
      // A sample person is not held back by it.
      const sample = await person(`trial_${crypto.randomUUID().replace(/-/g, "")}`);
      const g = await finding(sample);
      expect(await ask(sample, { ref: g.id })).toMatchObject({ ok: true, kept: false });
    } finally {
      flag.real = true;
    }
  });

  it("is the same 404 for another person's finding and a made-up one, and writes nothing for either", async () => {
    const owner = await person();
    const stranger = await person();
    const f = await finding(owner);
    for (const ref of [f.id, "made-up-id", "x".repeat(70), ""]) {
      expect(await ask(stranger, { ref })).toEqual({ ok: false, status: 404, error: NOT_FOUND });
    }
    expect(await rows(owner)).toHaveLength(0);
    expect(await rows(stranger)).toHaveLength(0);
    // A wrong entry for the finding is the same nothing.
    expect(await ask(owner, { ref: f.id, entry: "fee-refund-request" })).toMatchObject({
      status: 404,
    });
    expect(await ask(owner, { ref: f.id, entry: "no-such-entry" })).toMatchObject({ status: 404 });
  });

  it("refuses a value the blank's own type refuses, and says which rule without echoing it", async () => {
    const userId = await person();
    const f = await finding(userId);
    const cases: [Partial<AnswerInput>, RegExp][] = [
      [{ blank: "holder", value: "4111 1111 1111 1111" }, /long numbers/],
      [{ blank: "holder", value: "Priya 12" }, /Leave out long numbers|Use letters/],
      [{ blank: "holder", value: "<script>" }, /Use letters/],
      [{ blank: "account_email", value: "a@b.com?cc=x@y.com" }, /one email address/],
      [{ blank: "to", value: "a@b.com, c@d.com" }, /one email address/],
      [{ blank: "to", value: "pw is hunter2" }, /one email address/],
      [{ blank: "to", value: "123456789012" }, /long numbers/],
    ];
    for (const [input, says] of cases) {
      const result = await ask(userId, { ref: f.id, ...input });
      expect(result).toMatchObject({ ok: false, status: 400 });
      if (!result.ok) {
        expect(result.error).toMatch(says);
        expect(result.error).not.toContain(input.value ?? "?");
      }
    }
    expect(await rows(userId)).toHaveLength(0);
  });

  it("answers only a blank that has a question", async () => {
    const userId = await person();
    const f = await finding(userId);
    for (const blank of ["merchant", "last_charge", "no_such_blank"]) {
      expect(await ask(userId, { ref: f.id, blank, value: "Anything" })).toMatchObject({
        ok: false,
        status: 400,
      });
    }
  });

  it("applies the answer in memory for a company in a sensitive category, and writes nothing", async () => {
    const userId = await person();
    const f = await finding(userId, "Planned Parenthood");
    const result = await ask(userId, { ref: f.id, value: "help@clinic.example" });
    expect(result).toMatchObject({ ok: true, kept: false });
    if (!result.ok) return;
    expect(result.note).toMatch(/doesn't keep anything about this company/);
    expect(result.view.sheet.blanks.find((b) => b.id === "to")?.value).toBe("help@clinic.example");
    expect(result.view.sensitive).toBe(true);
    expect(await rows(userId)).toHaveLength(0);
  });

  it("applies a sample person's answer in memory, with the earlier ones, and writes nothing", async () => {
    const userId = await person(`trial_${crypto.randomUUID().replace(/-/g, "")}`);
    const f = await finding(userId);
    const first = await ask(userId, { ref: f.id, blank: "holder", value: "Sam Sample" });
    expect(first).toMatchObject({ ok: true, kept: false });
    if (!first.ok) return;
    // Said once at the top of the sheet, not after each answer.
    expect(first.note).toBeNull();
    const second = await ask(userId, {
      ref: f.id,
      blank: "to",
      value: "help@gadgetclub.example",
      applied: [{ blank: "holder", value: "Sam Sample" }],
    });
    expect(second.ok && second.view.sheet.blanks.find((b) => b.id === "holder")?.value).toBe(
      "Sam Sample",
    );
    expect(second.ok && second.view.sheet.blanks.find((b) => b.id === "to")?.value).toBe(
      "help@gadgetclub.example",
    );
    // No mail link for sample data.
    expect(second.ok && Object.keys(second.view.mailto)).toEqual([]);
    expect(await rows(userId)).toHaveLength(0);
    expect(logAudit).not.toHaveBeenCalledWith(
      expect.anything(),
      "record_fact_saved",
      expect.anything(),
      expect.anything(),
    );
  });

  it("answers the person's own name only for this page, since it is changed on What Jane knows", async () => {
    const userId = await person();
    const f = await client.finding.create({
      data: {
        userId,
        type: "bank_fees",
        key: `k-${crypto.randomUUID()}`,
        title: "Fees",
        confidence: "high",
        evidence: {
          totalCents: 3400,
          transactions: [
            {
              id: "a",
              date: "2026-10-09",
              amountCents: 3400,
              description: "OVERDRAFT FEE",
              category: "BANK_FEES_OVERDRAFT_FEES",
            },
          ],
        },
      },
    });
    const result = await ask(userId, {
      ref: f.id,
      entry: "fee-refund-request",
      blank: "holder",
      value: "Priya R Raman",
    });
    expect(result).toMatchObject({ ok: true, kept: false, note: "Used on this page only." });
    expect(result.ok && result.view.sheet.blanks.find((b) => b.id === "holder")).toMatchObject({
      value: "Priya R Raman",
      source: "told",
    });
    expect(await rows(userId)).toHaveLength(0);
  });

  it("counts answers per person in the database and refuses past the limit", async () => {
    const userId = await person();
    // This minute's window, not NOW's: any first use of a window may clean up the counters more than
    // a day old (src/lib/rate-limit.ts), and NOW's day is long past, so its counter could go mid-count.
    const now = new Date();
    const results: boolean[] = [];
    for (let i = 0; i < RATE_LIMITS.fillAnswers.limit + 5; i += 1) {
      results.push((await hit("fillAnswers", userId, { client, now })).ok);
    }
    expect(results.filter(Boolean)).toHaveLength(RATE_LIMITS.fillAnswers.limit);
    // Another person's count is their own.
    expect((await hit("fillAnswers", await person(), { client, now })).ok).toBe(true);
  });

  it("stops at the cap on the rows one person may hold in an area", async () => {
    const userId = await person();
    const f = await finding(userId);
    await client.recordFact.createMany({
      data: Array.from({ length: RECORD_LIMITS.rowsPerArea }, (_, i) => ({
        userId,
        area: "merchant",
        subjectKind: "merchant",
        subjectKey: `filler ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`,
        key: "merchant.support_email",
        value: { v: "a@b.example" },
        origin: "told",
        asOf: new Date("2026-11-01T00:00:00Z"),
        confidence: 100,
      })),
    });
    const result = await ask(userId, { ref: f.id });
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(await rows(userId)).toHaveLength(RECORD_LIMITS.rowsPerArea);
  });
});

describe.runIf(url)("the sheet's funnel event", () => {
  let client: PrismaClient;
  const made: string[] = [];
  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: made } } });
    await client.$disconnect();
  });

  it("hands analytics the entry and the counts, and never a value, a name or a ref", async () => {
    const user = await client.user.create({
      data: { email: `fill-event-${crypto.randomUUID()}@example.com`, name: "Priya Raman" },
    });
    made.push(user.id);
    const f = await client.finding.create({
      data: {
        userId: user.id,
        type: "subscription_review",
        key: "k",
        title: "A card",
        confidence: "high",
        evidence: {
          merchant: "Obscure Gadget Club",
          lastAmountCents: 1549,
          charges: [{ id: "t", date: "2026-11-03", amountCents: 1549, description: "GADGET" }],
        },
      },
    });
    vi.mocked(track).mockClear();
    expect(
      await recordFillEvent(
        user.id,
        { entry: "cancel-subscription-email", ref: f.id, action: "copied" },
        { client, now: NOW },
      ),
    ).toBe(true);
    expect(track).toHaveBeenCalledTimes(1);
    const [who, name, properties] = vi.mocked(track).mock.calls[0];
    expect(who).toBe(user.id);
    expect(name).toBe("fill_copied");
    expect(properties).toEqual({
      entry: "cancel-subscription-email",
      filled: 2,
      total: 5,
      told: 0,
      bank: 2,
    });
    const everything = JSON.stringify(vi.mocked(track).mock.calls);
    for (const word of ["Gadget", "Priya", f.id, "priya", "example.com"])
      expect(everything).not.toContain(word);
  });

  it("writes one of each step per sheet per day, however often it is sent", async () => {
    const user = await client.user.create({
      data: { email: `fill-event-${crypto.randomUUID()}@example.com` },
    });
    made.push(user.id);
    const mine = (merchant: string) =>
      client.finding.create({
        data: {
          userId: user.id,
          type: "subscription_review",
          key: `k-${crypto.randomUUID()}`,
          title: "A",
          confidence: "high",
          evidence: { merchant },
        },
      });
    const [a, b] = [await mine("Gadget Club"), await mine("Other Club")];
    // The real clock: the rate counters are cleaned by it, so a date in the past can lose its row
    // to another test's hit on a shared database.
    const today = new Date();
    const send = (ref: string, action: "done" | "answered") =>
      recordFillEvent(
        user.id,
        { entry: "cancel-subscription-email", ref, action },
        { client, now: today },
      );
    vi.mocked(track).mockClear();
    for (let i = 0; i < 50; i += 1) {
      expect(await send(a.id, "done")).toBe(true);
      await send(a.id, "answered");
    }
    // Two steps on one sheet: two rows. Another sheet is its own.
    expect(track).toHaveBeenCalledTimes(2);
    await send(b.id, "done");
    expect(track).toHaveBeenCalledTimes(3);
    // Two windows on (a used window blocks the next), one more.
    await recordFillEvent(
      user.id,
      { entry: "cancel-subscription-email", ref: a.id, action: "done" },
      { client, now: new Date(today.getTime() + 49 * 3600_000) },
    );
    expect(track).toHaveBeenCalledTimes(4);
  });

  it("refuses another person's ref and a made-up one without recording anything", async () => {
    const owner = await client.user.create({
      data: { email: `fill-event-${crypto.randomUUID()}@example.com` },
    });
    const stranger = await client.user.create({
      data: { email: `fill-event-${crypto.randomUUID()}@example.com` },
    });
    made.push(owner.id, stranger.id);
    const f = await client.finding.create({
      data: {
        userId: owner.id,
        type: "subscription_review",
        key: "k",
        title: "A",
        confidence: "high",
        evidence: { merchant: "Gadget Club" },
      },
    });
    vi.mocked(track).mockClear();
    for (const ref of [f.id, "made-up-id"]) {
      expect(
        await recordFillEvent(
          stranger.id,
          { entry: "cancel-subscription-email", ref, action: "opened" },
          { client, now: NOW },
        ),
      ).toBe(false);
    }
    expect(track).not.toHaveBeenCalled();
  });
});
