import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
// A counting stand-in: what the loaders hand to analytics is checked, and nothing goes out.
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import { APP_STORE_STEPS } from "@/config/cancel-methods";
import { CONTEXT_PATHS } from "@/lib/prefill/paths";
import { track } from "@/lib/analytics";
import { log } from "@/lib/log";
import { loadBankContext } from "@/lib/prefill/load/bank";
import { loadMerchantContext } from "@/lib/prefill/load/merchant";
import { accountDetails, loadSheet, type AppliedAnswer } from "@/lib/prefill/load/sheet";
import { loadTaxContext } from "@/lib/prefill/load/tax";
import { recordTaxFact } from "@/lib/tax-facts/write";

// The three loaders and loadSheet against a real, migrated Postgres: what each fills, that a
// transaction's description and an account's last four reach the sheet's text and nothing else, that
// another person's or a made-up id finds the same nothing, and that opening a sheet writes nothing.

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-12-01T18:00:00Z");
// A distinctive description that must never appear in a sheet, whole or in part.
const SECRET = "ZEBRAQUARTZ";
const MASK = "4821";
const COMPANY = "Equinox";

const fees = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `fee-${i}`,
    date: `2026-${String(1 + Math.floor(i / 2)).padStart(2, "0")}-${i % 2 === 0 ? "09" : "21"}`,
    amountCents: 3400 + i,
    description: `OVERDRAFT FEE ${SECRET} ${i}`,
    category: "BANK_FEES_OVERDRAFT_FEES",
  }));

describe.runIf(url)("the prefill loaders", () => {
  let client: PrismaClient;
  const made: string[] = [];
  const merchants: string[] = [];
  // A directory row that was already there under a key a test uses: put away while the test runs,
  // and put back after, so the test owns its fixture and leaves the database as it found it.
  const saved: Awaited<ReturnType<PrismaClient["merchant"]["findMany"]>> = [];
  const ownMerchant = async (data: Parameters<PrismaClient["merchant"]["create"]>[0]["data"]) => {
    const before = await client.merchant.findUnique({ where: { key: data.key } });
    if (before) {
      saved.push(before);
      await client.merchant.delete({ where: { key: data.key } });
    }
    await client.merchant.create({ data });
    merchants.push(data.key);
  };

  const person = async (id?: string) => {
    const user = await client.user.create({
      data: {
        ...(id ? { id } : {}),
        email: `loaders-${crypto.randomUUID()}@example.com`,
        name: "Priya Raman",
      },
    });
    made.push(user.id);
    return user.id;
  };
  const finding = (
    userId: string,
    type: "subscription_review" | "bank_fees",
    evidence: Record<string, unknown>,
  ) =>
    client.finding.create({
      data: {
        userId,
        type,
        key: `k-${crypto.randomUUID()}`,
        title: "A card",
        confidence: "high",
        evidence: evidence as object,
      },
    });
  // A real bank link with one checking account.
  const bank = async (userId: string, name = "Harbor Credit Union") => {
    const item = await client.plaidItem.create({
      data: {
        userId,
        plaidItemId: `item-${crypto.randomUUID()}`,
        accessTokenEncrypted: "x",
        institutionName: name,
      },
    });
    const account = await client.account.create({
      data: {
        userId,
        source: "plaid",
        itemId: item.id,
        name: "Secret Account Nickname",
        mask: MASK,
        type: "depository",
        subtype: "checking",
      },
    });
    return { item, account };
  };
  const equinox = (descriptor = `EQUINOX CLUB ${SECRET}`) => ({
    merchant: COMPANY,
    frequency: "MONTHLY",
    lastAmountCents: 25000,
    annualCostCents: 300000,
    charges: [
      { id: "t1", date: "2026-10-03", amountCents: 25000, description: descriptor },
      { id: "t2", date: "2026-11-03", amountCents: 25000, description: descriptor },
    ],
  });
  const feeFinding = async (userId: string, n = 2) => {
    const { item, account } = await bank(userId);
    const f = await finding(userId, "bank_fees", {
      accountId: account.id,
      accountName: account.name,
      totalCents: 6800,
      months: 3,
      // (Part credits are in fee-credits.integration.test.ts, from the detector's own output.)
      transactions: fees(n),
    });
    return { f, item, account };
  };
  const open = (userId: string, entry: string, ref: string, applied: AppliedAnswer[] = []) =>
    loadSheet(userId, entry, ref, { client, now: NOW, applied });

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    // The company's directory row: a reviewed support email, and a suggested one that is never used.
    await ownMerchant({
      key: "equinox",
      name: COMPANY,
      cancelUrl: "https://www.equinox.example/cancel",
      supportEmail: "Support@Equinox.example",
      suggestedSupportEmail: "guess@equinox.example",
      reviewedAt: NOW,
    });
  });
  afterAll(async () => {
    await client.auditLog.deleteMany({ where: { actorId: { in: made } } });
    await client.user.deleteMany({ where: { id: { in: made } } });
    // Our rows go and any row that was there before comes back as it was.
    await client.merchant.deleteMany({ where: { key: { in: merchants } } });
    if (saved.length > 0) await client.merchant.createMany({ data: saved });
    await client.$disconnect();
  });

  describe("the merchant loader", () => {
    it("fills the company, its latest charge, its own steps and a documented email", async () => {
      const found = await loadMerchantContext(
        { type: "subscription_review", evidence: equinox() },
        { client },
      );
      expect(found.context["merchant.name"]).toEqual({ value: COMPANY, source: "bank" });
      expect(found.context["stream.lastCharge"]).toEqual({ value: "2026-11-03", source: "bank" });
      expect(found.context["stream.lastAmount"]).toEqual({ value: 25000, source: "bank" });
      expect(found.context["merchant.billedVia"]).toEqual({ value: "direct" });
      expect(found.context["merchant.cancelEmail"]).toEqual({
        value: "cancellations@equinox.com",
      });
      expect(found.context["merchant.supportEmail"]).toEqual({ value: "support@equinox.example" });
      expect(found.context["merchant.cancelUrl"]).toEqual({
        value: "https://www.equinox.example/cancel",
      });
      expect(String(found.context["merchant.cancelSource"]?.value)).toMatch(
        /^Equinox's help page, https:\/\//,
      );
      expect(found.subject).toEqual({ kind: "merchant", key: "equinox" });
      // The suggested address, found by a model, is nowhere in it.
      expect(JSON.stringify(found)).not.toContain("guess@equinox");
    });

    it("uses a directory email only when the team has reviewed the row", async () => {
      await ownMerchant({
        key: "unreviewedco",
        name: "Unreviewedco",
        supportEmail: "help@unreviewedco.example",
      });
      const found = await loadMerchantContext(
        {
          type: "subscription_review",
          evidence: { ...equinox(), merchant: "Unreviewedco" },
        },
        { client },
      );
      expect(found.context["merchant.supportEmail"]).toBeUndefined();
      expect(JSON.stringify(found)).not.toContain("help@unreviewedco");
    });

    it("shows a directory cancel page without waiting for a review, as the kit does today (the founder's decision)", async () => {
      await ownMerchant({
        key: "cancelurlco",
        name: "Cancelurlco",
        cancelUrl: "https://www.cancelurlco.example/cancel",
      });
      const found = await loadMerchantContext(
        { type: "subscription_review", evidence: { ...equinox(), merchant: "Cancelurlco" } },
        { client },
      );
      expect(found.context["merchant.cancelUrl"]).toEqual({
        value: "https://www.cancelurlco.example/cancel",
      });
    });

    it("leaves out steps it cannot name a source for, and a company it does not know", async () => {
      const found = await loadMerchantContext(
        {
          type: "subscription_review",
          evidence: { ...equinox(), merchant: "Obscure Gadget Club" },
        },
        { client },
      );
      expect(found.context["merchant.cancelSteps"]).toBeUndefined();
      expect(found.context["merchant.cancelEmail"]).toBeUndefined();
      expect(found.context["merchant.name"]?.value).toBe("Obscure Gadget Club");
    });

    it("leaves a phone line out of a company's steps, and keeps the rest with their source", async () => {
      const found = await loadMerchantContext(
        { type: "subscription_review", evidence: { ...equinox(), merchant: "Audible" } },
        { client },
      );
      const steps = found.context["merchant.cancelSteps"]?.value as string[];
      expect(steps.length).toBeGreaterThan(0);
      expect(steps.filter((s) => /^phone:/i.test(s))).toEqual([]);
      expect(steps.some((s) => /^online:/i.test(s))).toBe(true);
      expect(String(found.context["merchant.cancelSource"]?.value)).toMatch(/help page, https:/);
    });

    it("reads Apple's descriptor into one word and no more", async () => {
      const found = await loadMerchantContext(
        { type: "subscription_review", evidence: equinox(`APPLE.COM/BILL ${SECRET}`) },
        { client },
      );
      expect(found.context["merchant.billedVia"]).toEqual({ value: "apple" });
      expect(JSON.stringify(found)).not.toContain(SECRET);
      // The store's own steps and where they were read, from the config, not from memory.
      expect(found.context["merchant.storeSteps"]?.value).toEqual([...APP_STORE_STEPS.apple.steps]);
      expect(found.context["merchant.storeSource"]?.value).toBe(
        "Apple's help page, https://support.apple.com/en-us/118428, read Dec 2, 2026",
      );
    });

    it("gives a direct charge no store steps, and a Google Play charge Google's", async () => {
      const direct = await loadMerchantContext(
        { type: "subscription_review", evidence: equinox() },
        { client },
      );
      expect(direct.context["merchant.storeSteps"]).toBeUndefined();
      const google = await loadMerchantContext(
        { type: "subscription_review", evidence: equinox("GOOGLE *NETFLIX") },
        { client },
      );
      expect(google.context["merchant.billedVia"]).toEqual({ value: "google" });
      expect(google.context["merchant.storeSteps"]?.value).toEqual([
        ...APP_STORE_STEPS.google.steps,
      ]);
    });
  });

  describe("the bank loader", () => {
    it("fills the bank, the account, the fee lines and a total that is their sum", async () => {
      const userId = await person();
      const { f, item } = await feeFinding(userId, 3);
      const found = await loadBankContext(userId, f, { client });
      expect(found?.context["bank.name"]).toEqual({ value: "Harbor Credit Union", source: "bank" });
      expect(found?.context["account.phrase"]).toEqual({
        value: `checking account ending in ${MASK}`,
        source: "bank",
      });
      expect(found?.context["fees.shown"]?.value).toBe(3);
      // 3400 + 3401 + 3402.
      expect(found?.context["fees.total"]?.value).toBe(10203);
      expect(found?.subject).toEqual({ kind: "bank", key: item.id });
    });

    it("says the total of the lines it lists, with 14 fees: the 12 most recent", async () => {
      const userId = await person();
      const { f } = await feeFinding(userId, 14);
      const loaded = await open(userId, "fee-refund-request", f.id);
      const message = loaded!.sheet.parts.find((p) => p.kind === "message");
      if (message?.kind !== "message") throw new Error("no message");
      const lines = message.body
        .split("\n")
        .map((l) => /^[A-Z][a-z]{2} \d{1,2}, \d{4}: \$([\d,]+\.\d{2}),/.exec(l)?.[1])
        .filter((m): m is string => m !== undefined)
        .map((m) => Math.round(Number(m.replace(/,/g, "")) * 100));
      expect(lines).toHaveLength(12);
      const total = lines.reduce((a, b) => a + b, 0);
      const said = /total of these is \$([\d,]+\.\d{2})/.exec(message.body)?.[1] ?? "";
      expect(Math.round(Number(said.replace(/,/g, "")) * 100)).toBe(total);
      expect(message.body).toContain("These are the 12 most recent of 14 on this account.");
      expect(loaded!.sheet.blanks.find((b) => b.id === "total")?.source).toBe("bank");
    });

    it("keeps a card's annual fee out of the sheet (it keeps its call script)", async () => {
      const userId = await person();
      const { account } = await bank(userId);
      const f = await finding(userId, "bank_fees", {
        accountId: account.id,
        totalCents: 32500,
        transactions: [
          {
            id: "a",
            date: "2026-09-01",
            amountCents: 32500,
            description: "ANNUAL MEMBERSHIP FEE",
            category: "BANK_FEES_OTHER_BANK_FEES",
          },
        ],
      });
      expect(await open(userId, "fee-refund-request", f.id)).toBeNull();
    });

    it("gives back a sheet with no bank name when the account is not a linked bank", async () => {
      const userId = await person();
      const account = await client.account.create({
        data: { userId, source: "csv", name: "Imported", type: "depository", subtype: "checking" },
      });
      const f = await finding(userId, "bank_fees", {
        accountId: account.id,
        totalCents: 3400,
        transactions: fees(1),
      });
      const found = await loadBankContext(userId, f, { client });
      expect(found?.context["bank.name"]).toBeUndefined();
      expect(found?.subject).toBeNull();
    });
  });

  describe("the tax loader", () => {
    it("fills the year, the papers and each answer with where it came from", async () => {
      const userId = await person();
      const account = await client.account.create({
        data: { userId, source: "plaid", name: "Pay", type: "depository", subtype: "checking" },
      });
      await client.transaction.create({
        data: {
          userId,
          accountId: account.id,
          source: "plaid",
          date: new Date("2026-06-15T00:00:00Z"),
          amountCents: -500000,
          description: "BRIGHTLINE LABS PAYROLL",
          pfcDetailed: "INCOME_SALARY",
        },
      });
      const told = (
        key: Parameters<typeof recordTaxFact>[1]["key"],
        value: string | number | boolean,
      ) =>
        recordTaxFact(
          userId,
          { key, value, taxYear: 2026, origin: "answer", asOf: "2026-09-12" },
          { client, now: NOW },
        );
      await told("filing.status", "single");
      await told("person.half_time", true);
      await told("person.degree_program", "undergrad");
      await told("person.postsecondary_years_before", 2);
      await told("person.aotc_years_claimed", 1);

      const found = await loadTaxContext(userId, 2026, { client, now: NOW });
      expect(found.context["told.filing.status"]).toEqual({
        value: "Single",
        source: "told",
        asOf: "2026-09-12",
      });
      expect(found.context["told.person.half_time"]).toMatchObject({ value: true, source: "told" });
      expect(found.context["told.person.postsecondary_years_before"]?.value).toBe("2");
      const rows = found.context["papers.rows"]?.value as { form: string }[];
      expect(rows.map((r) => r.form)).toContain("W-2");
      expect(found.subject).toBeNull();
      // The year is what the sheet is about.
      expect(found.aboutName).toBe("2026");

      const loaded = await open(userId, "tax-papers-and-answers", "2026");
      const told_ = loaded!.sheet.parts.find((p) => p.kind === "told");
      expect(told_?.kind === "told" && told_.rows.map((r) => r.value)).toEqual([
        "Single",
        "yes",
        "Undergraduate",
        "2",
        "1",
      ]);
      // A real account gets no form lines and no "filled N of M" here: the fields part is flagged off.
      expect(loaded!.sheet.parts.some((p) => p.kind === "fields")).toBe(false);
    });

    it("answers nothing for a year that is not a year or is far from this one", async () => {
      const userId = await person();
      for (const ref of ["abcd", "199", "1999", "2060", "2026-1", "../2026"]) {
        expect(await open(userId, "tax-papers-and-answers", ref)).toBeNull();
      }
    });
  });

  describe("opening a sheet", () => {
    it("fills a cancel sheet for a real person from their bank, their account and their record", async () => {
      const userId = await person();
      const f = await finding(userId, "subscription_review", equinox());
      const loaded = await open(userId, "cancel-subscription-email", f.id);
      expect(loaded).toMatchObject({ sample: false, canStore: true, sensitive: false });
      expect(loaded!.sheet.blanks.find((b) => b.id === "merchant")).toMatchObject({
        value: COMPANY,
        source: "bank",
      });
      // The person's account name and email fill the message, labelled and not counted.
      expect(loaded!.sheet.accountUsed.sort()).toEqual(["account_email", "holder"]);
      expect(loaded!.sheet.counts).toMatchObject({ filled: 2, told: 0, bank: 2 });
      // The documented cancellation email is the message's To.
      const message = loaded!.sheet.parts.find((p) => p.kind === "message");
      expect(message?.kind === "message" && message.to).toBe("cancellations@equinox.com");
    });

    it("never shows a transaction description, anywhere in the sheet", async () => {
      const userId = await person();
      const subscription = await finding(userId, "subscription_review", equinox());
      const { f: feeCard } = await feeFinding(userId, 4);
      for (const [entry, ref] of [
        ["cancel-subscription-email", subscription.id],
        ["fee-refund-request", feeCard.id],
      ] as const) {
        const loaded = await open(userId, entry, ref);
        expect(loaded).not.toBeNull();
        const everything = JSON.stringify(loaded);
        // The sheet has real content (the check below is not vacuous).
        expect(everything).toMatch(/Equinox|overdraft fee/);
        expect(everything).not.toContain(SECRET);
        expect(everything.toLowerCase()).not.toContain("quartz");
        expect(everything).not.toContain("OVERDRAFT FEE ZEBRA");
        // The account's own name is never read either.
        expect(everything).not.toContain("Secret Account Nickname");
      }
    });

    it("puts the account's last four in the sheet's text only, and keeps it nowhere", async () => {
      const userId = await person();
      const { f } = await feeFinding(userId, 2);
      const spies = (["info", "warn", "error", "json", "dev"] as const).map((level) =>
        vi.spyOn(log, level).mockImplementation(() => undefined),
      );
      vi.mocked(track).mockClear();
      const loaded = await open(userId, "fee-refund-request", f.id);
      expect(loaded!.sheet.text).toContain(`ending in ${MASK}`);

      // Not written to the record, the audit log, analytics or any log.
      expect(await client.recordFact.count({ where: { userId } })).toBe(0);
      const audit = await client.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM audit_log WHERE actor_id = ${userId} OR target_id = ${userId}`;
      expect(Number(audit[0].n)).toBe(0);
      expect(await client.analyticsEvent.count({ where: { userId } })).toBe(0);
      expect(track).not.toHaveBeenCalled();
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    });

    it("gives a sensitive company a sheet that can keep nothing", async () => {
      const userId = await person();
      const f = await finding(userId, "subscription_review", {
        ...equinox(),
        merchant: "Planned Parenthood",
      });
      const loaded = await open(userId, "cancel-subscription-email", f.id);
      expect(loaded).toMatchObject({ sensitive: true, canStore: false });
      // It still fills and still asks: only keeping is off.
      expect(loaded!.sheet.blanks.find((b) => b.id === "merchant")?.value).toBe(
        "Planned Parenthood",
      );
      expect(loaded!.sheet.missing.map((m) => m.blankId)).toContain("to");
      expect(await client.recordFact.count({ where: { userId } })).toBe(0);
    });

    it("applies an answer in memory, and writes nothing", async () => {
      const userId = await person();
      const f = await finding(userId, "subscription_review", {
        ...equinox(),
        merchant: "Obscure Gadget Club",
      });
      const before = await open(userId, "cancel-subscription-email", f.id);
      expect(before!.sheet.missing.map((m) => m.blankId)).toContain("to");
      const after = await open(userId, "cancel-subscription-email", f.id, [
        { blank: "to", value: "help@gadgetclub.example" },
        // A value the store would refuse is not applied.
        { blank: "holder", value: "4111 1111 1111 1111" },
      ]);
      expect(after!.sheet.blanks.find((b) => b.id === "to")).toMatchObject({
        value: "help@gadgetclub.example",
        source: "told",
      });
      expect(after!.sheet.blanks.find((b) => b.id === "holder")?.source).toBe("account");
      expect(await client.recordFact.count({ where: { userId } })).toBe(0);
    });

    it("writes a statement-like company name as the company's own name, in the subject and the body", async () => {
      const userId = await person();
      const f = await finding(userId, "subscription_review", {
        ...equinox(),
        merchant: "SQ *GYM 4821",
      });
      const loaded = await open(userId, "cancel-subscription-email", f.id);
      const message = loaded!.sheet.parts.find((p) => p.kind === "message");
      if (message?.kind !== "message") throw new Error("no message");
      for (const text of [message.subject, message.body, loaded!.sheet.text]) {
        expect(text).not.toMatch(/SQ|\*|4821/);
      }
      expect(message.subject).toMatch(/Please cancel my .*Gym.* subscription/);
    });

    it("is a sample person only when every bank is the demo bank: one demo and one real is real", async () => {
      const item = (userId: string, demo: boolean) =>
        client.plaidItem.create({
          data: {
            userId,
            plaidItemId: `${demo ? "demo-" : "item-"}${crypto.randomUUID()}`,
            accessTokenEncrypted: "x",
          },
        });
      const kinds: [string, boolean[], boolean][] = [
        ["only the demo bank", [true], true],
        ["a demo bank and a real one", [true, false], false],
        ["a real bank", [false], false],
      ];
      for (const [, banks, sample] of kinds) {
        const userId = await person();
        for (const demo of banks) await item(userId, demo);
        const f = await finding(userId, "subscription_review", equinox());
        const loaded = await open(userId, "cancel-subscription-email", f.id);
        expect(loaded?.sample).toBe(sample);
        expect(loaded?.canStore).toBe(!sample);
      }
    });

    it("builds a sample person's sheet from their sample data and reads no record", async () => {
      const userId = await person(`trial_${crypto.randomUUID().replace(/-/g, "")}`);
      const f = await finding(userId, "subscription_review", equinox());
      const loaded = await open(userId, "cancel-subscription-email", f.id);
      expect(loaded).toMatchObject({ sample: true, canStore: false });
      expect(loaded!.sheet.blanks.find((b) => b.id === "merchant")?.value).toBe(COMPANY);
    });

    it("never fills a Try person's internal address or a name that is not a person's: the blanks ask", async () => {
      const id = `trial_${crypto.randomUUID().replace(/-/g, "")}`;
      const userId = await person(id);
      await client.user.update({
        where: { id: userId },
        data: { email: `${id}@try.jane.invalid`, name: "Sample person" },
      });
      const f = await finding(userId, "subscription_review", equinox());
      const loaded = await open(userId, "cancel-subscription-email", f.id);
      expect(loaded!.sheet.accountUsed).toEqual([]);
      expect(loaded!.sheet.missing.map((m) => m.blankId)).toEqual(
        expect.arrayContaining(["holder", "account_email"]),
      );
      const everything = JSON.stringify(loaded!.sheet);
      expect(everything).not.toMatch(/try\.jane\.invalid|trial_|Sample person/);
    });

    it("keeps a real person's own name and address on a real domain, and drops a reserved one", () => {
      const keep = accountDetails("real1", { name: "Priya Raman", email: "priya@gmail.com" });
      expect(keep).toEqual({ name: "Priya Raman", email: "priya@gmail.com" });
      for (const email of [
        "a@b.invalid",
        "a@b.test",
        "a@b.example",
        "a@host.localhost",
        "x@TRY.JANE.INVALID",
      ]) {
        expect(accountDetails("real1", { name: "Priya Raman", email }).email, email).toBeNull();
      }
      // A trial person's own address is never used, whatever its domain.
      expect(
        accountDetails("trial_abc", { name: "Pat Lee", email: "pat@gmail.com" }).email,
      ).toBeNull();
      expect(accountDetails("real1", { name: "  ", email: null })).toEqual({
        name: null,
        email: null,
      });
      expect(
        accountDetails("real1", { name: "Sample Person", email: "p@gmail.com" }).name,
      ).toBeNull();
    });

    it("writes the name the card shows, and gives a different product no other product's page", async () => {
      await ownMerchant({
        key: "youtube premium",
        name: "YouTube Premium",
        aliases: ["youtubepremium", "youtube tv"],
        cancelUrl: "https://www.youtube.com/paid_memberships",
        supportEmail: "help@youtube.example",
        reviewedAt: NOW,
      });
      const tv = await loadMerchantContext(
        { type: "subscription_review", evidence: { ...equinox(), merchant: "YouTube TV" } },
        { client },
      );
      expect(tv.context["merchant.name"]?.value).toBe("YouTube TV");
      expect(tv.aboutName).toBe("YouTube TV");
      expect(tv.context["merchant.cancelUrl"]).toBeUndefined();
      expect(tv.context["merchant.supportEmail"]).toBeUndefined();
      const premium = await loadMerchantContext(
        { type: "subscription_review", evidence: { ...equinox(), merchant: "YouTube Premium" } },
        { client },
      );
      expect(premium.context["merchant.name"]?.value).toBe("YouTube Premium");
      expect(premium.context["merchant.cancelUrl"]?.value).toBe(
        "https://www.youtube.com/paid_memberships",
      );
    });

    it("finds the same nothing for another person's finding and a made-up one", async () => {
      const owner = await person();
      const stranger = await person();
      const f = await finding(owner, "subscription_review", equinox());
      const { f: feeCard } = await feeFinding(owner, 2);
      const refs = [
        f.id,
        feeCard.id,
        "made-up-id",
        "x".repeat(200),
        "'; DROP TABLE findings;--",
        "",
      ];
      for (const entry of ["cancel-subscription-email", "fee-refund-request"]) {
        for (const ref of refs) expect(await open(stranger, entry, ref)).toBeNull();
      }
      // The owner still opens their own.
      expect(await open(owner, "cancel-subscription-email", f.id)).not.toBeNull();
      expect(await open(owner, "fee-refund-request", feeCard.id)).not.toBeNull();
    });

    it("opens an entry only for the finding types it leads from, and knows no other entry", async () => {
      const userId = await person();
      const f = await finding(userId, "subscription_review", equinox());
      expect(await open(userId, "fee-refund-request", f.id)).toBeNull();
      expect(await open(userId, "no-such-entry", f.id)).toBeNull();
    });
  });

  describe("the registry", () => {
    // Paths a loader may leave out, and why: they come from a list Jane does not have for every
    // company, or from facts that only some people have.
    // Only for a charge that looks billed through an app store (checked in the merchant loader tests).
    const OPTIONAL_MERCHANT = new Set([
      "merchant.storeSteps",
      "merchant.storeSource",
      // Only for a price rise or a refund request (pinned by merchant-kinds.integration.test.ts).
      "merchant.supportUrl",
      "price.before",
      "price.now",
      "price.rose_on",
      "charges.lines",
      "charges.total",
      "charges.why",
      "cancelled.on",
    ]);
    const OPTIONAL_BANK = new Set<string>();
    const OPTIONAL_TAX = new Set<string>();

    it("every path a loader returns is in the registry, and every registry path is returned (fully known company)", async () => {
      const merchant = await loadMerchantContext(
        { type: "subscription_review", evidence: equinox() },
        { client },
      );
      const registry = (about: keyof typeof CONTEXT_PATHS) =>
        new Set(Object.keys(CONTEXT_PATHS[about]));
      expect(
        [...Object.keys(merchant.context)].filter((p) => !registry("merchant").has(p)),
      ).toEqual([]);
      expect(
        [...registry("merchant")].filter(
          (p) => !(p in merchant.context) && !OPTIONAL_MERCHANT.has(p),
        ),
      ).toEqual([]);

      const userId = await person();
      const { f } = await feeFinding(userId, 14);
      const bankFound = await loadBankContext(userId, f, { client });
      const bankPaths = Object.keys(bankFound!.context);
      expect(bankPaths.filter((p) => !registry("bank_account").has(p))).toEqual([]);
      expect(
        [...registry("bank_account")].filter(
          (p) => !bankPaths.includes(p) && !OPTIONAL_BANK.has(p),
        ),
      ).toEqual([]);

      const taxUser = await person();
      const account = await client.account.create({
        data: { userId: taxUser, source: "plaid", name: "Pay", type: "depository" },
      });
      await client.transaction.create({
        data: {
          userId: taxUser,
          accountId: account.id,
          source: "plaid",
          date: new Date("2026-06-15T00:00:00Z"),
          amountCents: -500000,
          description: "BRIGHTLINE LABS PAYROLL",
          pfcDetailed: "INCOME_SALARY",
        },
      });
      for (const [key, value] of [
        ["filing.status", "single"],
        ["person.half_time", true],
        ["person.degree_program", "grad"],
        ["person.postsecondary_years_before", 1],
        ["person.aotc_years_claimed", 0],
      ] as const) {
        await recordTaxFact(
          taxUser,
          { key, value, taxYear: 2026, origin: "answer" },
          { client, now: NOW },
        );
      }
      const tax = await loadTaxContext(taxUser, 2026, { client, now: NOW });
      const taxPaths = Object.keys(tax.context);
      expect(taxPaths.filter((p) => !registry("tax_year").has(p))).toEqual([]);
      expect(
        [...registry("tax_year")].filter((p) => !taxPaths.includes(p) && !OPTIONAL_TAX.has(p)),
      ).toEqual([]);
    });

    it("a person with fewer facts gets fewer paths, never one the registry lacks", async () => {
      const userId = await person();
      const taxPaths = Object.keys(
        (await loadTaxContext(userId, 2026, { client, now: NOW })).context,
      );
      expect(taxPaths).toEqual(["tax.year"]);
      const known = new Set(Object.keys(CONTEXT_PATHS.tax_year));
      expect(taxPaths.every((p) => known.has(p))).toBe(true);
    });
  });
});
