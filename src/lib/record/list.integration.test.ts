import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import { dayWords, listRecordFacts } from "./list";
import { writeRecordFact } from "./store";

// What the page lists: each fact with where it came from, merchants and banks by the name the person
// knows them by, the person's own words ahead of a copy of their account, and only their own rows.

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-12-01T15:00:00Z");

describe("the day a fact was true", () => {
  it("is month and day, with the year only when it is not this year", () => {
    expect(dayWords("2026-10-03", "2026-12-01")).toBe("Oct 3");
    expect(dayWords("2025-10-03", "2026-12-01")).toBe("Oct 3, 2025");
  });
});

describe.runIf(url)("listing the record for What Jane knows", () => {
  let client: PrismaClient;
  const made: string[] = [];
  const person = async () => {
    const user = await client.user.create({
      data: { email: `record-list-${crypto.randomUUID()}@example.com` },
    });
    made.push(user.id);
    return user.id;
  };

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: made } } });
    await client.$disconnect();
  });

  it("lists facts with their source and day, about the person, a company and a bank by name", async () => {
    const id = await person();
    const bank = await client.plaidItem.create({
      data: {
        userId: id,
        plaidItemId: `item-${crypto.randomUUID()}`,
        accessTokenEncrypted: "x",
        institutionName: "Harbor Credit Union",
      },
    });
    const w = (
      key: string,
      subject: Parameters<typeof writeRecordFact>[1]["subject"],
      value: string,
      origin: "told" | "account",
    ) =>
      writeRecordFact(
        id,
        { key, subject, value, origin },
        { client, now: new Date("2026-10-03T18:00:00Z") },
      );
    await w("contact.full_name", { kind: "self" }, "Priya Raman", "told");
    await w(
      "merchant.account_email",
      { kind: "merchant", key: "streamflix" },
      "p@example.com",
      "told",
    );
    await w(
      "merchant.account_holder_name",
      { kind: "merchant", key: "streamflix" },
      "Priya Raman",
      "account",
    );
    await w("bank.support_email", { kind: "bank", key: bank.id }, "help@harbor.example", "told");

    const facts = await listRecordFacts(id, "2026-12-01", { client });
    // By who it is about (the person first), then by what it is.
    expect(facts.map((f) => [f.label, f.about, f.value, f.from, f.checkIt])).toEqual([
      ["Your name", null, "Priya Raman", "Your answer, Oct 3", false],
      [
        "Their support email",
        "Harbor Credit Union",
        "help@harbor.example",
        "Your answer, Oct 3",
        false,
      ],
      ["Email on the account", "Streamflix", "p@example.com", "Your answer, Oct 3", false],
      ["Name on the account", "Streamflix", "Priya Raman", "From your account name, Oct 3", true],
    ]);
    expect(facts.every((f) => f.id.length > 0)).toBe(true);
    // The listing never carries a stored source reference, a subject key or a bank id.
    expect(JSON.stringify(facts)).not.toContain(bank.id);
  });

  it("tells two banks with the same name apart by what they hold, never by an id", async () => {
    const id = await person();
    const link = async (account: { subtype: string; mask: string } | null) => {
      const item = await client.plaidItem.create({
        data: {
          userId: id,
          plaidItemId: `item-${crypto.randomUUID()}`,
          accessTokenEncrypted: "x",
          institutionName: "Chase",
        },
      });
      if (account) {
        await client.account.create({
          data: {
            userId: id,
            source: "plaid",
            itemId: item.id,
            name: "Acct",
            type: "depository",
            ...account,
          },
        });
      }
      await writeRecordFact(
        id,
        {
          key: "bank.support_email",
          subject: { kind: "bank", key: item.id },
          value: `help${account?.mask ?? "x"}@chase.example`,
          origin: "told",
        },
        { client, now: NOW },
      );
      return item.id;
    };
    const first = await link({ subtype: "checking", mask: "4821" });
    const second = await link({ subtype: "savings", mask: "9930" });
    const third = await link(null);
    const fourth = await link({ subtype: "checking", mask: "" });
    const fifth = await link({ subtype: "checking", mask: "" });
    const facts = await listRecordFacts(id, "2026-12-01", { client });
    expect(facts.map((f) => f.about)).toEqual(
      [
        "Chase (checking ending 4821)",
        "Chase (savings ending 9930)",
        "Chase",
        "Chase (checking), link 1",
        "Chase (checking), link 2",
      ].sort((x, y) => x.localeCompare(y)),
    );
    expect(JSON.stringify(facts)).not.toMatch(
      new RegExp(`${first}|${second}|${third}|${fourth}|${fifth}`),
    );
  });

  it("shows what they told Jane, not a copy of their account, when it has both", async () => {
    const id = await person();
    for (const [origin, value] of [
      ["account", "Account Name"],
      ["told", "Told Name"],
    ] as const) {
      await writeRecordFact(
        id,
        { key: "contact.full_name", subject: { kind: "self" }, value, origin },
        { client, now: NOW },
      );
    }
    const facts = await listRecordFacts(id, "2026-12-01", { client });
    expect(facts.map((f) => [f.value, f.source])).toEqual([["Told Name", "told"]]);
  });

  it("lists only the signed-in person's own rows", async () => {
    const mine = await person();
    const theirs = await person();
    await writeRecordFact(
      theirs,
      {
        key: "contact.email",
        subject: { kind: "self" },
        value: "theirs@example.com",
        origin: "told",
      },
      { client, now: NOW },
    );
    expect(await listRecordFacts(mine, "2026-12-01", { client })).toEqual([]);
  });
});
