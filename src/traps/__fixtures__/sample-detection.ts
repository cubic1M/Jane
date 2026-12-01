import { categoryOf } from "@/categorize/taxonomy";
import type { DetectionInput } from "@/detection/types";
import type { PersonId } from "@/config/people";
import { inputFor } from "@/profile/sample";

// A sample person's charges and accounts as the Finding rules read them (the rows the sweeps and
// the detector harness already use, src/profile/sample.ts), so the gates can run the 13 Finding
// types on the same eight people.
export function detectionInputOfSample(person: PersonId): DetectionInput {
  const data = inputFor(person);
  return {
    asOf: data.today,
    accounts: data.accounts.map((a) => ({
      id: a.id,
      name: a.name ?? a.id,
      type: a.type,
      subtype: a.subtype,
      currentBalanceCents: a.balanceCents,
    })),
    transactions: data.transactions.map((t, i) => ({
      id: `${person}-${i}`,
      accountId: t.accountId,
      plaidTransactionId: null,
      date: t.date,
      amountCents: t.amountCents,
      description: t.description,
      merchantName: t.merchantName ?? null,
      pfcPrimary: t.pfc ? (categoryOf(t.pfc)?.primary ?? null) : null,
      pfcDetailed: t.pfc,
      categorySource: null,
    })),
    recurringStreams: [],
  };
}
