import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));

import { CARD, CHECKING, input, tx } from "@/detection/__fixtures__/build";
import { bankFees } from "@/detection/rules/bank-fees";
import { formatCents } from "@/lib/money";
import { loadSheet } from "@/lib/prefill/load/sheet";

// The fee sheet against the DETECTOR'S OWN OUTPUT: a part-refunded fee is listed at what the bank has
// not given back, and the sheet's total is the card's figure for the same finding. The evidence below
// is what src/detection/rules/bank-fees.ts wrote for the transactions, not a shape written by hand.

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-12-01T18:00:00Z");

const line = (accountId: string, date: string, amountCents: number, label: string) =>
  tx({
    accountId,
    date,
    amountCents,
    description: label,
    pfcPrimary: "BANK_FEES",
    pfcDetailed: amountCents > 0 ? "BANK_FEES_OVERDRAFT_FEES" : "BANK_FEES_OTHER_BANK_FEES",
  });

describe.runIf(url)("the fee sheet's amounts are the card's", () => {
  let client: PrismaClient;
  const made: string[] = [];

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: made } } });
    await client.$disconnect();
  });

  // The person has the fixture's checking and card as real accounts; every finding the detector makes
  // is saved for them with its account id pointed at the real account, and opened as a sheet.
  async function sheetsFor(transactions: ReturnType<typeof line>[]) {
    const user = await client.user.create({
      data: { email: `fee-credits-${crypto.randomUUID()}@example.com` },
    });
    made.push(user.id);
    const item = await client.plaidItem.create({
      data: {
        userId: user.id,
        plaidItemId: `item-${crypto.randomUUID()}`,
        accessTokenEncrypted: "x",
        institutionName: "Harbor Credit Union",
      },
    });
    const real = new Map<string, string>();
    for (const [fixture, subtype] of [
      [CHECKING.id, "checking"],
      [CARD.id, "credit card"],
    ] as const) {
      const account = await client.account.create({
        data: {
          userId: user.id,
          source: "plaid",
          itemId: item.id,
          name: fixture,
          mask: "4821",
          type: "depository",
          subtype,
        },
      });
      real.set(fixture, account.id);
    }
    const found = bankFees(input({ transactions }), []);
    const out: Record<string, { cardCents: number; total: string | null; lines: string[] }> = {};
    for (const finding of found) {
      const fixture = String(finding.evidence.accountId);
      const saved = await client.finding.create({
        data: {
          userId: user.id,
          type: "bank_fees",
          key: finding.key,
          title: finding.title,
          confidence: "high",
          evidence: { ...finding.evidence, accountId: real.get(fixture) ?? null } as object,
        },
      });
      const loaded = await loadSheet(user.id, "fee-refund-request", saved.id, { client, now: NOW });
      const message = loaded?.sheet.parts.find((p) => p.kind === "message");
      out[fixture] = {
        cardCents: Number(finding.evidence.totalCents),
        total: loaded?.sheet.blanks.find((b) => b.id === "total")?.value ?? null,
        lines:
          message?.kind === "message"
            ? message.body.split("\n").filter((l) => /^[A-Z][a-z]{2} \d{1,2}, \d{4}: /.test(l))
            : [],
      };
    }
    return out;
  }

  it("lists a part-refunded fee at what is still open, and the total is the card's figure", async () => {
    // $34.00 charged Oct 9, $10.00 given back Oct 25: the card says $24.00.
    const out = await sheetsFor([
      line(CHECKING.id, "2026-09-02", 3400, "OVERDRAFT FEE"),
      line(CHECKING.id, "2026-09-10", -1000, "FEE REFUND"),
    ]);
    const sheet = out[CHECKING.id];
    expect(sheet.cardCents).toBe(2400);
    expect(sheet.total).toBe(formatCents(2400));
    expect(sheet.lines).toEqual(["Sep 2, 2026: $24.00, overdraft fee"]);
  });

  it("has no line for a fee given back whole, and a total that is the card's", async () => {
    const out = await sheetsFor([
      line(CHECKING.id, "2026-09-02", 3400, "OVERDRAFT FEE"),
      line(CHECKING.id, "2026-09-05", -3400, "FEE REFUND"),
      line(CHECKING.id, "2026-09-12", 1200, "OVERDRAFT FEE"),
    ]);
    const sheet = out[CHECKING.id];
    expect(sheet.cardCents).toBe(1200);
    expect(sheet.total).toBe(formatCents(1200));
    expect(sheet.lines).toEqual(["Sep 12, 2026: $12.00, overdraft fee"]);
  });

  it("keeps each account's sheet to its own fees: a credit on the other account changes nothing", async () => {
    const out = await sheetsFor([
      // Checking: $34.00 fee and a $10.00 part credit. The card: a $40.00 fee and, only there, nothing.
      line(CHECKING.id, "2026-09-02", 3400, "OVERDRAFT FEE"),
      line(CHECKING.id, "2026-09-10", -1000, "FEE REFUND"),
      line(CARD.id, "2026-09-14", 4000, "OVERDRAFT FEE"),
      // A credit of the card's fee amount on CHECKING does not reach the card's fee (other account).
      line(CHECKING.id, "2026-09-20", -4000, "FEE REFUND"),
    ]);
    for (const account of [CHECKING.id, CARD.id]) {
      const sheet = out[account];
      expect(sheet, account).toBeDefined();
      expect(sheet.total, account).toBe(formatCents(sheet.cardCents));
    }
    expect(out[CARD.id].cardCents).toBe(4000);
    expect(out[CARD.id].lines).toEqual(["Sep 14, 2026: $40.00, overdraft fee"]);
  });

  it("gives the card's figure for several fees with one part credit among them", async () => {
    const out = await sheetsFor([
      line(CHECKING.id, "2026-08-02", 3400, "OVERDRAFT FEE"),
      line(CHECKING.id, "2026-09-02", 3500, "OVERDRAFT FEE"),
      line(CHECKING.id, "2026-09-05", -500, "FEE REFUND"),
    ]);
    const sheet = out[CHECKING.id];
    expect(sheet.total).toBe(formatCents(sheet.cardCents));
    const listed = sheet.lines.map((l) => Number(/\$([\d.]+),/.exec(l)![1]) * 100);
    expect(listed.reduce((a, b) => a + b, 0)).toBe(sheet.cardCents);
  });
});
