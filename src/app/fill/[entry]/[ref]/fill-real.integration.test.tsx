import { PrismaPg } from "@prisma/adapter-pg";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";

// The sheet as a REAL (non-sample) person will meet it once the flag is on. The shipped constant stays
// false (src/config/prefill-flags.ts); here a test-only override turns it on for real accounts, and one
// test leaves it as shipped.
const flag = vi.hoisted(() => ({ real: true }));
vi.mock("@/config/prefill-flags", async (original) => ({
  ...(await original<typeof import("@/config/prefill-flags")>()),
  sheetOn: (sample: boolean) => flag.real || sample,
}));
const session = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/session", () => ({
  requireUser: vi.fn(async () => ({
    id: session.id,
    name: "Priya Raman",
    email: "priya@gmail.com",
  })),
}));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/components/app-header", () => ({ AppHeader: () => null, PageLoading: () => null }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));

import { PREFILL_SHEET } from "@/config/prefill-flags";
import { findingOfType } from "@/lib/__fixtures__/findings";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { recordDecision } from "@/lib/decisions";
import { selfServe } from "@/lib/diy";
import { answerBlank } from "@/lib/prefill/answer";
import { loadView, sheetForPage } from "@/lib/prefill/view";
import { forgetRecordFacts } from "@/lib/record/forget";
import { listRecordFacts } from "@/lib/record/list";
import { FillBody } from "./fill-body";

const url = process.env.TEST_DATABASE_URL;
const ENTRY = "cancel-subscription-email";

// What a thrown notFound() or redirect() carries.
const digestOf = (error: unknown) => String((error as { digest?: unknown })?.digest ?? "");

describe.runIf(url)("the fill sheet for a real person", () => {
  let client: PrismaClient;
  let userId: string;
  let findingId: string;
  const made: string[] = [];

  const params = (entry: string, ref: string) => Promise.resolve({ entry, ref });
  const html = async (entry: string, ref: string) =>
    renderToStaticMarkup(await FillBody({ params: params(entry, ref), client }));

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const user = await client.user.create({
      data: { email: `real-sheet-${crypto.randomUUID()}@example.com`, name: "Priya Raman" },
    });
    userId = user.id;
    session.id = user.id;
    made.push(user.id);
    // A real account: an import, so its yes is theirs to do and shows the steps.
    await client.account.create({
      data: { userId, name: "Checking", type: "depository", source: "csv" },
    });
    const fixture = findingOfType("subscription_review");
    const f = await client.finding.create({
      data: {
        userId,
        type: fixture.type,
        key: `${fixture.key}-real-sheet`,
        title: fixture.title,
        annualSavingsCents: fixture.annualSavingsCents,
        amountCents: fixture.amountCents,
        confidence: fixture.confidence,
        evidence: {
          ...(fixture.evidence as object),
          merchant: "Obscure Gadget Club",
        } as Prisma.InputJsonObject,
      },
      select: { ...CARD_SELECT, status: true },
    });
    findingId = f.id;
    // "Show me how": a real account's yes is a do-it-yourself answer.
    await recordDecision(
      userId,
      { findingId, choice: "yes", cardHash: cardHash(buildCard(f)) },
      { client },
    );
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: made } } });
    await client.$disconnect();
  });

  it("the constant ships off for real accounts", () => {
    expect(PREFILL_SHEET).toEqual({ realAccounts: false, sample: true });
  });

  describe("with the flag on (a test-only override)", () => {
    it("shows the sheet after Show me how, with the mail link and no 'We' line on the card", async () => {
      const page = await sheetForPage(userId, ENTRY, findingId, { client });
      expect(page.state).toBe("ok");
      const markup = await html(ENTRY, findingId);
      expect(markup).toContain("data-fill-sheet");
      expect(markup).toContain("Open in your mail app");
      expect(markup).toMatch(/href="mailto:/);
      expect(markup).toContain("I did it");
      // The card above it says what the person may do, not what "we" do.
      const f = await client.finding.findUniqueOrThrow({
        where: { id: findingId },
        select: CARD_SELECT,
      });
      const words = selfServe(buildCard(f)).whatChanges;
      expect(words).not.toMatch(/^We |\bwe\b|our team/i);
      expect(words).toMatch(/^If you want to/);
    });

    it("keeps an answer, lists it in Settings, and forgetting it empties the sheet's value", async () => {
      const answered = await answerBlank(
        userId,
        {
          entry: ENTRY,
          ref: findingId,
          blank: "to",
          value: "help@gadgetclub.example",
          applied: [],
        },
        { client },
      );
      expect(answered).toMatchObject({ ok: true, kept: true });
      const rows = await client.recordFact.findMany({ where: { userId } });
      expect(rows.map((r) => r.key)).toEqual(["merchant.support_email"]);

      const view = await loadView(userId, ENTRY, findingId, { client });
      expect(view?.sheet.blanks.find((b) => b.id === "to")?.value).toBe("help@gadgetclub.example");
      // What Jane knows lists it, with a name a person can read.
      const listed = await listRecordFacts(userId, "2026-12-02", { client });
      expect(listed.map((r) => [r.label, r.value])).toContainEqual([
        "Their support email",
        "help@gadgetclub.example",
      ]);

      // Forgetting it: the sheet asks again.
      await forgetRecordFacts(userId, { keys: ["merchant.support_email"] }, { client });
      const after = await loadView(userId, ENTRY, findingId, { client });
      expect(after?.sheet.blanks.find((b) => b.id === "to")?.value).toBeNull();
      expect(after?.sheet.missing.map((m) => m.blankId)).toContain("to");
    });

    it("opens /fill/... for the person's own finding, and goes back to the card with no Yes", async () => {
      expect(await html(ENTRY, findingId)).toContain("data-fill-sheet");
      // A finding the person has not said yes to.
      const fixture = findingOfType("subscription_review");
      const g = await client.finding.create({
        data: {
          userId,
          type: fixture.type,
          key: `${fixture.key}-no-yes`,
          title: fixture.title,
          annualSavingsCents: fixture.annualSavingsCents,
          amountCents: fixture.amountCents,
          confidence: fixture.confidence,
          evidence: fixture.evidence as Prisma.InputJsonObject,
        },
      });
      await expect(html(ENTRY, g.id)).rejects.toSatisfy((e) =>
        digestOf(e).startsWith("NEXT_REDIRECT"),
      );
    });

    it("has a sheet for a person with no name on a magic-link account: it asks, and prints no 'undefined' or address as a name", async () => {
      const unnamed = await client.user.create({
        data: { email: `magic-${crypto.randomUUID()}@gmail.com`, name: null },
      });
      made.push(unnamed.id);
      session.id = unnamed.id;
      try {
        await client.account.create({
          data: { userId: unnamed.id, name: "Checking", type: "depository", source: "csv" },
        });
        const fixture = findingOfType("subscription_review");
        const f = await client.finding.create({
          data: {
            userId: unnamed.id,
            type: fixture.type,
            key: `${fixture.key}-unnamed`,
            title: fixture.title,
            annualSavingsCents: fixture.annualSavingsCents,
            amountCents: fixture.amountCents,
            confidence: fixture.confidence,
            evidence: {
              ...(fixture.evidence as object),
              merchant: "Obscure Gadget Club",
            } as Prisma.InputJsonObject,
          },
          select: { ...CARD_SELECT, status: true },
        });
        await recordDecision(
          unnamed.id,
          { findingId: f.id, choice: "yes", cardHash: cardHash(buildCard(f)) },
          { client },
        );
        const view = await loadView(unnamed.id, ENTRY, f.id, { client });
        const holder = view!.sheet.blanks.find((b) => b.id === "holder");
        // No name: the blank asks, and nothing stands in for it.
        expect(holder?.value).toBeNull();
        expect(view!.sheet.missing.map((m) => m.blankId)).toContain("holder");
        const message = view!.sheet.parts.find((p) => p.kind === "message");
        if (message?.kind !== "message") throw new Error("no message");
        expect(message.body).not.toMatch(/undefined|null/);
        const lines = message.body.split("\n");
        // The address is the account's, in its own sentence; it is not the signature.
        expect(lines.at(-1)).toBe("Thank you,");
        expect(message.body).toContain("on the account for magic-");
        expect(view!.sheet.text).not.toMatch(/undefined|null/);
      } finally {
        session.id = userId;
      }
    });
  });

  describe("with the flag as shipped", () => {
    it("is off for a real person: sheetForPage says so and /fill is not found", async () => {
      flag.real = false;
      try {
        expect((await sheetForPage(userId, ENTRY, findingId, { client })).state).toBe("off");
        await expect(html(ENTRY, findingId)).rejects.toSatisfy((e) => digestOf(e).includes("404"));
        // And the answer door keeps nothing.
        const refused = await answerBlank(
          userId,
          { entry: ENTRY, ref: findingId, blank: "to", value: "x@y.example", applied: [] },
          { client },
        );
        expect(refused).toMatchObject({ ok: false, status: 404 });
      } finally {
        flag.real = true;
      }
    });
  });
});
