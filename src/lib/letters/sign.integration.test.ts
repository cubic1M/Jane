import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/track-quietly", () => ({ trackQuietly: vi.fn() }));

import { logAudit } from "@/lib/audit";
import { accountHash, normalizeAccount } from "@/lib/bills/account";
import { decrypt } from "@/lib/crypto";
import { trackQuietly } from "@/lib/track-quietly";
import { checkLetter } from "./check";
import { parseLetterForm, type LetterInput } from "./parse";
import { endLetter, prepareLetter, signLetter, startOf } from "./sign";
import { fillAccount, sha256 } from "./template";
import { listLetters, loadLetter } from "./view";

// The permission letter on a real database: who may sign, what is written, what is never written, and
// the days, across a month end, a leap day, a year end and an evening that is already tomorrow in UTC.

const url = process.env.TEST_DATABASE_URL;
const KEY = randomBytes(32).toString("base64");
const NUMBER = "8812 4470 0931";
const NORMALIZED = "881244700931";
const NOW = new Date("2026-12-10T20:00:00Z");

const input = (over: Partial<LetterInput> = {}): LetterInput => ({
  billId: "",
  intent: "sign",
  businessName: "Springfield Dental LLC",
  businessAddress: "12 Elm St, Springfield, CA 94000",
  serviceAddress: "",
  accountNumber: NUMBER,
  signerName: "Pat Owner",
  signerTitle: "Owner",
  phone: "415-555-0100",
  email: "pat@example.com",
  authorised: true,
  esign: true,
  signature: "Pat Owner",
  seen: "",
  ...over,
});

describe.runIf(url)("the permission letter, on a real database", () => {
  let client: PrismaClient;
  const people: string[] = [];
  const logs: unknown[][] = [];

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  beforeEach(() => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", KEY);
    vi.mocked(logAudit).mockClear();
    vi.mocked(trackQuietly).mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: people } } });
    await client.$disconnect();
  });

  async function seed(
    over: { timezone?: string | null; status?: string; vendorKey?: string } = {},
  ) {
    const user = await client.user.create({
      data: {
        email: `letter-${crypto.randomUUID()}@example.com`,
        timezone: over.timezone === undefined ? "America/Los_Angeles" : over.timezone,
      },
    });
    people.push(user.id);
    const business = await client.business.create({
      data: { userId: user.id, name: "Springfield Dental" },
    });
    const vendorKey = over.vendorKey ?? "comcast";
    const bill = await client.businessBill.create({
      data: {
        userId: user.id,
        businessId: business.id,
        status: over.status ?? "read",
        vendorKey,
        vendorNameOnBill: "Comcast Business",
        accountHash: accountHash(normalizeAccount(NUMBER)!.normalized, vendorKey),
        accountLast4: "0931",
        fileName: "bill.pdf",
        contentType: "application/pdf",
        sizeBytes: 10,
        fileSha256: `sha-${crypto.randomUUID()}`,
      },
    });
    await client.businessBillService.create({
      data: {
        userId: user.id,
        billId: bill.id,
        position: 0,
        page: 1,
        quote: "Internet",
        kind: "internet",
        serviceAddress: "9 Oak Ave",
      },
    });
    return { userId: user.id, billId: bill.id, hash: bill.accountHash!, vendorKey };
  }

  // The owner reads the letter, then signs what they read.
  async function sign(
    s: Awaited<ReturnType<typeof seed>>,
    now = NOW,
    over: Partial<LetterInput> = {},
  ) {
    const base = input({ billId: s.billId, ...over });
    const prepared = await prepareLetter(
      s.userId,
      { ...base, intent: "preview", signature: "" },
      { client, now },
    );
    if (!prepared.ok) return prepared;
    return signLetter(s.userId, { ...base, seen: prepared.seen }, { client, now });
  }

  it("signs: the record holds the words as signed, the hash of them with the number, and the number only encrypted", async () => {
    const s = await seed();
    const signed = await sign(s);
    expect(signed.ok).toBe(true);
    const row = await client.permissionLetter.findFirstOrThrow({ where: { userId: s.userId } });
    expect(row).toMatchObject({
      vendorKey: "comcast",
      vendorName: "Comcast Business",
      accountLast4: "0931",
      businessName: "Springfield Dental LLC",
      signerName: "Pat Owner",
      signerTitle: "Owner",
      contactPhone: "415-555-0100",
      contactEmail: "pat@example.com",
      templateVersion: "1",
      agentLegalName: "",
      billId: s.billId,
      revokedAt: null,
    });
    expect(row.signerSignInEmail).toMatch(/^letter-.*@example\.com$/);
    expect(row.signedAt.toISOString()).toBe(NOW.toISOString());
    expect(row.text).toContain("{ACCOUNT}");
    expect(row.text).toContain("Signed: Pat Owner, Dec 10, 2026.");
    // The number is in no plain column, and the encrypted one opens to it.
    expect(JSON.stringify({ ...row, accountNumberEnc: "" })).not.toContain(NORMALIZED);
    expect(row.accountNumberEnc).not.toContain(NORMALIZED);
    expect(decrypt(row.accountNumberEnc)).toBe(NORMALIZED);
    expect(row.textSha256).toBe(sha256(fillAccount(row.text, NORMALIZED)));
  });

  it("counts the person's own day: an evening signing at 02:30Z is the day before, and 90 days start from it", async () => {
    const cases: [string, string, string][] = [
      ["2027-01-01T02:30:00Z", "2026-12-31", "2027-03-30"],
      ["2026-12-31T02:30:00Z", "2026-12-30", "2027-03-29"],
      ["2027-02-01T02:30:00Z", "2027-01-31", "2027-04-30"],
      ["2027-03-01T02:30:00Z", "2027-02-28", "2027-05-28"],
      ["2028-03-01T02:30:00Z", "2028-02-29", "2028-05-28"],
    ];
    for (const [at, signedOn, lastDay] of cases) {
      const s = await seed();
      expect((await sign(s, new Date(at))).ok, at).toBe(true);
      const row = await client.permissionLetter.findFirstOrThrow({ where: { userId: s.userId } });
      expect(row.signedOn.toISOString().slice(0, 10), at).toBe(signedOn);
      expect(row.expiresOn.toISOString().slice(0, 10), at).toBe(lastDay);
    }
  });

  it("refuses a number that is not the bill's, and writes nothing", async () => {
    const s = await seed();
    const refused = await sign(s, NOW, { accountNumber: "8812 4470 0932" });
    expect(refused).toMatchObject({ ok: false, code: "wrong_account" });
    expect(await client.permissionLetter.count({ where: { userId: s.userId } })).toBe(0);
    // The number of the right account at another vendor is another account.
    const other = await seed({ vendorKey: "spectrum" });
    expect(await sign({ ...other, billId: s.billId, userId: other.userId })).toMatchObject({
      ok: false,
      code: "no_bill",
    });
  });

  it("is a missing bill for anyone but its owner", async () => {
    const alice = await seed();
    const bob = await seed();
    const asBob = await prepareLetter(
      bob.userId,
      input({ billId: alice.billId, intent: "preview" }),
      { client, now: NOW },
    );
    expect(asBob).toMatchObject({ ok: false, code: "no_bill" });
    expect(await startOf(bob.userId, alice.billId, { client })).toBeNull();
    expect(await startOf(alice.userId, alice.billId, { client })).toMatchObject({
      usable: true,
      vendorName: "Comcast Business",
      last4: "0931",
      serviceAddress: "9 Oak Ave",
    });
  });

  it("refuses sample, practice and statement-trial people", async () => {
    const s = await seed();
    for (const id of [
      "trial_abc",
      "trial_practice_0123456789ab_0123456789abcdef01234567",
      "trial_own_x",
    ]) {
      expect(
        await prepareLetter(id, input({ billId: s.billId }), { client, now: NOW }),
      ).toMatchObject({ ok: false, code: "trial" });
      expect(await startOf(id, s.billId, { client })).toBeNull();
      expect(await listLetters(id, { client })).toEqual([]);
      expect(await loadLetter(id, "any", { client })).toBeNull();
    }
  });

  it("refuses a bill that was not read, or has no account", async () => {
    const s = await seed({ status: "needs_review" });
    expect(await sign(s)).toMatchObject({ ok: false, code: "bill_unusable" });
    expect((await startOf(s.userId, s.billId, { client }))?.usable).toBe(false);
  });

  it("refuses a letter that is not the one that was read, or that was changed after it", async () => {
    const s = await seed();
    const base = input({ billId: s.billId });
    expect(
      await signLetter(s.userId, { ...base, seen: "0".repeat(64) }, { client, now: NOW }),
    ).toMatchObject({ ok: false, code: "changed" });
    const prepared = await prepareLetter(
      s.userId,
      { ...base, intent: "preview" },
      { client, now: NOW },
    );
    if (!prepared.ok) throw new Error("not prepared");
    // Another title than the one that was read.
    expect(
      await signLetter(
        s.userId,
        { ...base, signerTitle: "Manager", seen: prepared.seen },
        { client, now: NOW },
      ),
    ).toMatchObject({ code: "changed" });
    // The next day, the letter's days are not the ones that were read.
    expect(
      await signLetter(
        s.userId,
        { ...base, seen: prepared.seen },
        { client, now: new Date("2026-12-12T20:00:00Z") },
      ),
    ).toMatchObject({ code: "changed" });
    expect(await client.permissionLetter.count({ where: { userId: s.userId } })).toBe(0);
  });

  it("keeps one standing letter per account, two at once included, and lets a new one follow an ended one", async () => {
    const s = await seed();
    const results = await Promise.all([sign(s), sign(s)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({ code: "already_valid" });
    const first = await client.permissionLetter.findFirstOrThrow({ where: { userId: s.userId } });
    expect(await endLetter(s.userId, first.id, { client, now: NOW })).toEqual({
      ok: true,
      already: false,
    });
    expect((await sign(s)).ok).toBe(true);
    expect(await client.permissionLetter.count({ where: { userId: s.userId } })).toBe(2);
    // And once the first has run out, a new one may be signed.
    const t = await seed();
    expect((await sign(t, new Date("2026-12-10T20:00:00Z"))).ok).toBe(true);
    expect((await sign(t, new Date("2027-03-09T20:00:00Z"))).ok).toBe(false); // the last day still counts
    expect((await sign(t, new Date("2027-03-10T20:00:00Z"))).ok).toBe(true);
  });

  it("signs only after the person's letters lock is free, so two at once cannot both stand", async () => {
    const s = await seed();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let acquired!: () => void;
    const got = new Promise<void>((resolve) => (acquired = resolve));
    const holder = client.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`letters:${s.userId}`}, 0))::text`;
      acquired();
      await held;
    });
    await got;
    const signing = sign(s);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await client.permissionLetter.count({ where: { userId: s.userId } })).toBe(0);
    release();
    await holder;
    expect((await signing).ok).toBe(true);
    expect(await client.permissionLetter.count({ where: { userId: s.userId } })).toBe(1);
  });

  it("ends at once, with the day, once; and another person cannot end it", async () => {
    const s = await seed();
    const other = await seed();
    await sign(s);
    const row = await client.permissionLetter.findFirstOrThrow({ where: { userId: s.userId } });
    expect(await endLetter(other.userId, row.id, { client, now: NOW })).toEqual({ ok: false });
    expect(
      await endLetter(s.userId, row.id, { client, now: new Date("2026-12-11T03:00:00Z") }),
    ).toEqual({ ok: true, already: false });
    expect(
      await endLetter(s.userId, row.id, { client, now: new Date("2026-12-15T03:00:00Z") }),
    ).toEqual({ ok: true, already: true });
    const ended = await client.permissionLetter.findUniqueOrThrow({ where: { id: row.id } });
    expect(ended.revokedAt?.toISOString()).toBe("2026-12-11T03:00:00.000Z");
    // 03:00Z is the evening before in Los Angeles.
    expect(ended.revokedOn?.toISOString().slice(0, 10)).toBe("2026-12-10");
    const view = await loadLetter(s.userId, row.id, {
      client,
      now: new Date("2026-12-20T20:00:00Z"),
    });
    expect(view).toMatchObject({ life: "ended", endedOn: "2026-12-10" });
    expect(view?.text).not.toContain(NORMALIZED);
    expect(view?.text).toContain("account number on file, ending 0931");
  });

  it("shows the number only while the letter counts, and another person nothing", async () => {
    const s = await seed();
    const bob = await seed();
    await sign(s);
    const row = await client.permissionLetter.findFirstOrThrow({ where: { userId: s.userId } });
    expect((await loadLetter(s.userId, row.id, { client, now: NOW }))?.text).toContain(
      `account number ${NORMALIZED}, ending 0931`,
    );
    const expired = await loadLetter(s.userId, row.id, {
      client,
      now: new Date("2027-03-12T20:00:00Z"),
    });
    expect(expired?.life).toBe("expired");
    expect(expired?.text).not.toContain(NORMALIZED);
    expect(await loadLetter(bob.userId, row.id, { client, now: NOW })).toBeNull();
    expect(await listLetters(bob.userId, { client, now: NOW })).toEqual([]);
    expect(await listLetters(s.userId, { client, now: NOW })).toHaveLength(1);
  });

  it("checkLetter: none, then never valid while a block holds, then ended, then expired", async () => {
    const s = await seed();
    const check = (at: Date) => checkLetter(s.userId, s.vendorKey, s.hash, at, { client });
    expect(await check(NOW)).toEqual({ ok: false, reason: "none" });
    await sign(s);
    // Signed and standing, yet never "valid" for a real vendor: no lawyer has read the words.
    expect(await check(NOW)).toEqual({ ok: false, reason: "wording_unreviewed" });
    expect(await check(new Date("2027-03-09T20:00:00Z"))).toEqual({
      ok: false,
      reason: "wording_unreviewed",
    });
    expect(await check(new Date("2027-03-10T20:00:00Z"))).toEqual({ ok: false, reason: "expired" });
    const row = await client.permissionLetter.findFirstOrThrow({ where: { userId: s.userId } });
    await endLetter(s.userId, row.id, { client, now: NOW });
    expect(await check(NOW)).toEqual({ ok: false, reason: "ended" });
    // Another person's letter for the same vendor and account is not this person's.
    const bob = await seed();
    expect(await checkLetter(bob.userId, s.vendorKey, s.hash, NOW, { client })).toEqual({
      ok: false,
      reason: "none",
    });
  });

  it("writes the account number, the letter's words and the names to no audit event and no analytics event", async () => {
    const s = await seed();
    await sign(s);
    const row = await client.permissionLetter.findFirstOrThrow({ where: { userId: s.userId } });
    await endLetter(s.userId, row.id, { client, now: NOW });
    const calls = [...vi.mocked(logAudit).mock.calls, ...vi.mocked(trackQuietly).mock.calls];
    expect(calls.length).toBeGreaterThanOrEqual(4);
    const everything = JSON.stringify(calls);
    for (const secret of [
      NORMALIZED,
      NUMBER,
      "Pat Owner",
      "Springfield Dental",
      "415-555-0100",
      "pat@example.com",
      "Jane may",
      "12 Elm St",
    ])
      expect(everything, secret).not.toContain(secret);
    expect(vi.mocked(logAudit).mock.calls.map((c) => c[1])).toEqual([
      "business_letter_signed",
      "business_letter_ended",
    ]);
    logs.push(...calls);
  });

  it("a form typed by an owner makes the same letter the rules expect", () => {
    const f = new FormData();
    for (const [k, v] of Object.entries({
      bill: "b",
      businessName: "A Co",
      businessAddress: "1 St",
      accountNumber: NUMBER,
      signerName: "A B",
      signerTitle: "Owner",
      phone: "415-555-0100",
      email: "a@b.co",
      intent: "preview",
    }))
      f.set(k, v);
    expect(parseLetterForm(f).ok).toBe(true);
  });
});
