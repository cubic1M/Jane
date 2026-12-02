import { describe, expect, it } from "vitest";
import { categorizeByRules } from "@/categorize/rules";
import {
  BANK_REFUNDS,
  COBRAND,
  SHOP_ANNUAL_PLANS,
  INTEREST_FIRST_GIVES_BACK,
  INTEREST_ONLY,
  SHOP_BY_CATEGORY,
  SHOP_REFUNDS,
} from "@/traps/__fixtures__/fee-credit-lines-5";
import { allocateFeeCredits, bankFeesYear, type FeeTx } from "./bank-fees";

// Matching fix 5 (walker 12-02 on 3869a69). A refund is a third party's only on positive evidence: words Jane's
// own category rules know as a shop or a service, the line's own shop category, or a school, gym or ticket word.
// With none it is the bank's and gives the fee back, whatever bank, credit union or card product it names.

const pfcOf = (description: string, amountCents: number): string | null =>
  categorizeByRules({ description, amountCents, hints: {} })?.detailed ?? null;

// Uploaded (Jane's own category), a linked bank's line under other bank fees, a linked line with no category.
const SOURCES = [
  { name: "uploaded", pfc: (d: string, c: number) => pfcOf(d, c) },
  { name: "linked, other bank fees", pfc: () => "BANK_FEES_OTHER_BANK_FEES" as string | null },
  { name: "linked, no category", pfc: () => null as string | null },
] as const;

const fee = (description: string, cents: number, over: Partial<FeeTx> = {}): FeeTx => ({
  date: "2026-10-01",
  amountCents: cents,
  description,
  pfc: pfcOf(description, cents) ?? "BANK_FEES_OTHER_BANK_FEES",
  accountId: "chk",
  ...over,
});
const credit = (description: string, cents: number, pfc: string | null): FeeTx => ({
  date: "2026-10-11",
  amountCents: -cents,
  description,
  pfc,
  accountId: "chk",
});
const left = (txs: FeeTx[]) => allocateFeeCredits(txs).map((r) => r.leftCents);

describe("a bank's refund cancels its fee, whatever bank, credit union or card product it names", () => {
  // The walker's four modes: the credit filed by rules, as other bank fees or with no category, and the fee filed
  // as the rules file it or as other bank fees.
  const FEE_MODES = [
    { name: "fee by rules", pfc: null },
    { name: "fee filed as other bank fees", pfc: "BANK_FEES_OTHER_BANK_FEES" },
  ] as const;
  for (const [feeText, feeCents, creditText] of BANK_REFUNDS) {
    for (const source of SOURCES) {
      for (const mode of FEE_MODES) {
        it(`${feeText} $${feeCents / 100} and "${creditText}" (${source.name}, ${mode.name})`, () => {
          const txs = [
            fee(feeText, feeCents, mode.pfc ? { pfc: mode.pfc } : {}),
            credit(creditText, feeCents, source.pfc(creditText, -feeCents)),
          ];
          expect(left(txs)).toEqual([0]);
          expect(bankFeesYear(txs, 3)).toBeNull();
        });
      }
    }
  }
});

describe("a co-branded card's annual fee refund gives the card's annual fee back", () => {
  // The words in front are an airline, a hotel, a shop Jane knows; the fee line has no product name. Four modes
  // (the credit by rules, other bank fees, none; the fee by rules or as other bank fees), on a checking account
  // and on the card itself.
  for (const creditText of COBRAND) {
    for (const feeText of ["ANNUAL FEE", "ANNUAL MEMBERSHIP FEE"]) {
      for (const source of SOURCES) {
        for (const feePfc of [null, "BANK_FEES_OTHER_BANK_FEES"] as const) {
          for (const accountId of ["chk", "card"]) {
            it(`${feeText} and "${creditText}" (${source.name}, fee ${feePfc ?? "by rules"}, ${accountId})`, () => {
              const txs = [
                { ...fee(feeText, 9_500, feePfc ? { pfc: feePfc } : {}), accountId },
                { ...credit(creditText, 9_500, source.pfc(creditText, -9_500)), accountId },
              ];
              expect(left(txs)).toEqual([0]);
            });
          }
        }
      }
    }
  }
});

describe("a shop's own annual plan refunded cancels no service fee", () => {
  for (const creditText of SHOP_ANNUAL_PLANS)
    for (const source of SOURCES)
      it(`MONTHLY SERVICE FEE and "${creditText}" (${source.name})`, () => {
        expect(
          left([
            fee("MONTHLY SERVICE FEE", 1_200),
            credit(creditText, 1_200, source.pfc(creditText, -1_200)),
          ]),
        ).toEqual([1_200]);
      });
});

describe("a shop's or a service's refund leaves the fee owed", () => {
  for (const creditText of SHOP_REFUNDS) {
    for (const [feeText, feeCents] of [
      ["MONTHLY SERVICE FEE", 1_200],
      ["ANNUAL FEE", 9_500],
    ] as const) {
      SOURCES.forEach((source) => {
        it(`${feeText} and "${creditText}" (${source.name})`, () => {
          expect(
            left([
              fee(feeText, feeCents),
              credit(creditText, feeCents, source.pfc(creditText, -feeCents)),
            ]),
          ).toEqual([feeCents]);
        });
      });
    }
  }
  for (const [creditText, category] of SHOP_BY_CATEGORY) {
    for (const [feeText, feeCents] of [
      ["MONTHLY SERVICE FEE", 1_200],
      ["LATE FEE", 3_900],
    ] as const) {
      it(`${feeText} and "${creditText}" filed as ${category}`, () => {
        expect(left([fee(feeText, feeCents), credit(creditText, feeCents, category)])).toEqual([
          feeCents,
        ]);
      });
    }
  }
});

describe("the worked example, by hand and by the code", () => {
  // On checking: a $12 monthly service fee (Oct 2) and "WF MONTHLY SERVICE FEE REFUND" $12 (Oct 6); a $95 annual fee
  // (Oct 3) and "FREEDOM UNLIMITED ANNUAL FEE REFUND" $95 (Oct 7); a $34 overdraft fee (Oct 4) and a shop's $34
  // "DOORDASH SERVICE FEE REFUND" (Oct 8). On the card: a $39 late fee (Oct 9) and "INTEREST AND LATE FEE REVERSAL"
  // for $91.10, the fee and $52.10 of interest (Oct 12). By hand: WF and Freedom Unlimited name no shop Jane knows,
  // so they are the bank's and give back $12 and $95; DoorDash is a restaurant in Jane's rules, so the $34 stays;
  // the card's line names the late fee and is under 3 x $39 = $117, so the $39 is given back. Paid: $34.00 in one
  // fee, and one fee counts once, so $34.00 a year.
  it("adds up to $34.00 in one fee, $34.00 a year", () => {
    for (const source of SOURCES) {
      const line = (
        date: string,
        description: string,
        cents: number,
        pfc: string | null,
        accountId = "chk",
      ): FeeTx => ({ date, amountCents: cents, description, pfc, accountId });
      const credit5 = (date: string, description: string, cents: number, accountId = "chk") =>
        line(date, description, -cents, source.pfc(description, -cents), accountId);
      const OTHER = "BANK_FEES_OTHER_BANK_FEES";
      const txs: FeeTx[] = [
        line("2026-10-02", "MONTHLY SERVICE FEE", 1_200, OTHER),
        credit5("2026-10-06", "WF MONTHLY SERVICE FEE REFUND", 1_200),
        line("2026-10-03", "ANNUAL FEE", 9_500, OTHER),
        credit5("2026-10-07", "FREEDOM UNLIMITED ANNUAL FEE REFUND", 9_500),
        line("2026-10-04", "OVERDRAFT FEE", 3_400, "BANK_FEES_OVERDRAFT_FEES"),
        credit5("2026-10-08", "DOORDASH SERVICE FEE REFUND", 3_400),
        line("2026-10-09", "LATE FEE", 3_900, "BANK_FEES_LATE_FEES", "card"),
        credit5("2026-10-12", "INTEREST AND LATE FEE REVERSAL", 9_110, "card"),
      ];
      const year = bankFeesYear(txs, 3);
      expect(year?.seenCents, source.name).toBe(3_400);
      expect(year?.yearCents, source.name).toBe(3_400);
      expect(year?.count, source.name).toBe(1);
    }
  });
});

describe("interest and a fee in one line", () => {
  it("a line that names both gives the fee back; interest named alone, or first with 'on', does not", () => {
    for (const source of SOURCES) {
      const give = (text: string, cents = 3_900) =>
        left([fee("LATE FEE", 3_900), credit(text, cents, source.pfc(text, -cents))]);
      for (const text of INTEREST_FIRST_GIVES_BACK)
        expect(give(text), `${text} (${source.name})`).toEqual([0]);
      for (const text of INTEREST_ONLY)
        expect(give(text), `${text} (${source.name})`).toEqual([3_900]);
      expect(give("INTEREST AND LATE FEE REVERSAL"), source.name).toEqual([0]);
      expect(give("INTEREST & LATE FEE REVERSAL")).toEqual([0]);
      expect(give("LATE FEE AND INTEREST REVERSAL")).toEqual([0]);
      expect(give("LATE FEE/INTEREST ADJUSTMENT")).toEqual([0]);
      expect(give("INTEREST ON LATE FEE REFUND")).toEqual([3_900]);
      expect(give("INTEREST CHARGE REVERSAL")).toEqual([3_900]);
      expect(give("INTEREST CHARGE AND LATE FEE REVERSAL")).toEqual([0]);
      expect(give("INTEREST AND FINANCE CHARGE ON LATE FEE REFUND")).toEqual([3_900]);
      expect(give("RETURNED CHECK FEE REFUND")).toEqual([3_900]);
    }
  });
});
