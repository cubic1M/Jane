import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

const mocks = vi.hoisted(() => ({ requireUser: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/track-quietly", () => ({ trackQuietly: vi.fn() }));
// The pages and actions read through the app's own client: here, the test database's. CI has no database
// behind DATABASE_URL.
const app = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return app.client;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

import { accountHash, normalizeAccount } from "@/lib/bills/account";
import { endLetterNow, letterStep } from "./actions";
import LetterPage from "./[id]/page";
import LettersPage from "./page";
import NewLetterPage from "./new/page";

// The permission letter's pages and actions, against a real database: only the owner gets anything,
// everyone else the same 404 as a missing letter; nothing at all while the bill check is off; and the
// limits on trying and ending hold.

const url = process.env.TEST_DATABASE_URL;
const KEY = randomBytes(32).toString("base64");
const NUMBER = "8812 4470 0931";

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};

describe.runIf(url)("the permission letter's pages and actions", () => {
  let client: PrismaClient;
  const people: string[] = [];
  let alice: { id: string; billId: string; letterId: string };
  let bob: string;

  async function person(timezone = "UTC") {
    const user = await client.user.create({
      data: { email: `pages-${crypto.randomUUID()}@example.com`, timezone },
    });
    people.push(user.id);
    return user.id;
  }
  const typed = (billId: string, over: Record<string, string> = {}) => ({
    bill: billId,
    businessName: "Springfield Dental LLC",
    businessAddress: "12 Elm St",
    accountNumber: NUMBER,
    signerName: "Pat Owner",
    signerTitle: "Owner",
    phone: "415-555-0100",
    email: "pat@example.com",
    intent: "preview",
    ...over,
  });

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    app.client = client;
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", KEY);
    vi.stubEnv("BUSINESS", "1");
    const id = await person();
    const business = await client.business.create({ data: { userId: id, name: "Dental" } });
    const bill = await client.businessBill.create({
      data: {
        userId: id,
        businessId: business.id,
        status: "read",
        vendorKey: "comcast",
        vendorNameOnBill: "Comcast Business",
        accountHash: accountHash(normalizeAccount(NUMBER)!.normalized, "comcast"),
        accountLast4: "0931",
        fileName: "bill.pdf",
        contentType: "application/pdf",
        sizeBytes: 10,
        fileSha256: `sha-${crypto.randomUUID()}`,
      },
    });
    mocks.requireUser.mockResolvedValue({ id });
    const preview = await letterStep(null, form(typed(bill.id)));
    if (!preview?.ok) throw new Error("no preview");
    await expect(
      letterStep(
        null,
        form(
          typed(bill.id, {
            intent: "sign",
            authorised: "on",
            esign: "on",
            signature: "Pat Owner",
            seen: preview.seen,
          }),
        ),
      ),
    ).rejects.toThrow(/REDIRECT \/business\/letters\//);
    const letter = await client.permissionLetter.findFirstOrThrow({ where: { userId: id } });
    alice = { id, billId: bill.id, letterId: letter.id };
    bob = await person();
  });
  beforeEach(() => {
    mocks.requireUser.mockResolvedValue({ id: alice.id });
    vi.stubEnv("BUSINESS", "1");
  });
  afterAll(async () => {
    await client.$executeRaw`DELETE FROM rate_limits WHERE key LIKE ANY(${people.map((p) => `%${p}%`)})`.catch(
      () => 0,
    );
    await client.user.deleteMany({ where: { id: { in: people } } });
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  const letterPage = (id: string) =>
    LetterPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) } as never);
  const newPage = (bill: string) =>
    NewLetterPage({ searchParams: Promise.resolve({ bill }) } as never);

  it("shows the owner their letter, the list and the form", async () => {
    await expect(letterPage(alice.letterId)).resolves.toBeTruthy();
    await expect(LettersPage()).resolves.toBeTruthy();
    await expect(newPage(alice.billId)).resolves.toBeTruthy();
  });

  it("is a 404 for another person: the letter, the new form for their bill, and ending it", async () => {
    mocks.requireUser.mockResolvedValue({ id: bob });
    await expect(letterPage(alice.letterId)).rejects.toThrow("NOT_FOUND");
    await expect(newPage(alice.billId)).rejects.toThrow("NOT_FOUND");
    await expect(endLetterNow(alice.letterId)).rejects.toThrow("NOT_FOUND");
    await expect(letterStep(null, form(typed(alice.billId)))).rejects.toThrow("NOT_FOUND");
    const still = await client.permissionLetter.findUniqueOrThrow({
      where: { id: alice.letterId },
    });
    expect(still.revokedAt).toBeNull();
    // A letter id that does not exist is the same 404.
    mocks.requireUser.mockResolvedValue({ id: alice.id });
    await expect(letterPage("nope")).rejects.toThrow("NOT_FOUND");
    await expect(newPage(undefined as unknown as string)).rejects.toThrow("NOT_FOUND");
  });

  it("is a 404 for a sample or practice person, and while the bill check is off", async () => {
    mocks.requireUser.mockResolvedValue({
      id: "trial_practice_0123456789ab_0123456789abcdef01234567",
    });
    await expect(letterPage(alice.letterId)).rejects.toThrow("NOT_FOUND");
    await expect(LettersPage()).rejects.toThrow("NOT_FOUND");
    await expect(newPage(alice.billId)).rejects.toThrow("NOT_FOUND");
    mocks.requireUser.mockResolvedValue({ id: alice.id });
    vi.stubEnv("BUSINESS", "");
    await expect(letterPage(alice.letterId)).rejects.toThrow("NOT_FOUND");
    await expect(LettersPage()).rejects.toThrow("NOT_FOUND");
    await expect(newPage(alice.billId)).rejects.toThrow("NOT_FOUND");
  });

  it("limits trying to 30 an hour, and says so in words", async () => {
    const id = await person();
    mocks.requireUser.mockResolvedValue({ id });
    const bad = form({ ...typed("x"), phone: "1" });
    let last: unknown = null;
    for (let i = 0; i < 31; i++) last = await letterStep(null, bad);
    expect(last).toMatchObject({
      ok: false,
      message: expect.stringContaining("Try again in an hour"),
    });
  });

  it("limits ending to 20 an hour, and sends the person back to the letter", async () => {
    const id = await person();
    mocks.requireUser.mockResolvedValue({ id });
    let last = "";
    for (let i = 0; i < 21; i++) {
      try {
        await endLetterNow("missing");
      } catch (error) {
        last = (error as Error).message;
      }
    }
    expect(last).toBe("REDIRECT /business/letters/missing?slow=1");
  });
});
