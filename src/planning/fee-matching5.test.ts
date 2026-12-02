import { describe, expect, it } from "vitest";
import { categorizeByRules } from "@/categorize/rules";
import {
  BANK_REFUNDS,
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
