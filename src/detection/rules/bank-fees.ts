import { formatCents } from "@/lib/money";
import { bankFeesByAccount, type FeeTx } from "@/planning/bank-fees";
import { byDate, evidenceOf, inLookback } from "../helpers";
import { feeMonthsOf, lastMonths } from "./fee-totals";
import type { Candidate } from "../types";
import type { Rule } from "./rule";

// Fees in Plaid's bank-fee categories over the lookback window, one finding per account. What
// each is worth a year is bankFeesByAccount's (src/planning/bank-fees.ts), over the account's own
// months (feeMonthsOf): the figure the dock's suggestion and the chat add up, so the report says the same
// (gate B: the report paced fees only under 200 days of history and the dock under a year, so
// eight months of $12 fees read $96 a year here and $144 there).
export const bankFees: Rule = (input) => {
  const cash = new Set(input.accounts.filter((a) => a.type === "depository").map((a) => a.id));
  const rows = inLookback(input).map((t) => ({
    t,
    fee: {
      date: t.date,
      amountCents: t.amountCents,
      description: t.description,
      pfc: t.pfcDetailed,
      accountId: t.accountId,
      onCash: cash.has(t.accountId),
    },
  }));
  const byLine = new Map<FeeTx, (typeof rows)[number]["t"]>(rows.map((r) => [r.fee, r.t]));
  const counted = bankFeesByAccount(
    rows.map((r) => r.fee),
    (accountId) => feeMonthsOf(input, [accountId]),
  );
  return counted.flatMap(({ accountId, seenCents, yearCents, months, lines }): Candidate[] => {
    const account = input.accounts.find((a) => a.id === accountId);
    // The lines the figure is: each fee counted and the credits set against them, so the proof adds up.
    const charges = lines.flatMap((line) => byLine.get(line) ?? []).sort(byDate);
    // Keyword rules and Plaid are reliable on fee lines; an LLM guess is less certain.
    const sure = charges.every((c) => c.categorySource === "rule" || c.categorySource === "plaid");
    return [
      {
        type: "bank_fees",
        title: `${formatCents(seenCents)} in fees on ${account?.name ?? "your account"} in ${lastMonths(months)}`,
        key: `account:${accountId}`,
        annualSavingsCents: yearCents,
        amountCents: seenCents,
        confidence: sure ? "high" : "medium",
        evidence: {
          accountId: accountId ?? null,
          accountName: account?.name ?? null,
          totalCents: seenCents,
          // The months the total covers, for the card's words (night QA 10-30: "in the last 3
          // months" in the title, "over the last 12 months" in the explanation).
          months,
          transactions: charges.map((c) => ({ ...evidenceOf(c), category: c.pfcDetailed })),
        },
      },
    ];
  });
};
