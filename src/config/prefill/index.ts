import { cancelSubscriptionEmail } from "@/config/prefill/cancel-subscription-email";
import { feeRefundRequest } from "@/config/prefill/fee-refund-request";
import { fightPriceIncrease } from "@/config/prefill/fight-price-increase";
import { requestRefund } from "@/config/prefill/request-refund";
import { taxPapersAndAnswers } from "@/config/prefill/tax-papers-and-answers";
import type { FindingType } from "@/generated/prisma/client";
import type { Entry } from "@/lib/prefill/types";

// The prefill catalog (design note, section D): every kind of fix that has a sheet. Not wired to any
// card yet. A new fix is a new entry here (src/config/prefill/<id>.ts) when it reuses context paths
// that exist; a new kind of subject or a new path needs a loader as well.
export const PREFILL_CATALOG: readonly Entry[] = [
  cancelSubscriptionEmail,
  feeRefundRequest,
  fightPriceIncrease,
  requestRefund,
  taxPapersAndAnswers,
];

export const entryById = (id: string, catalog: readonly Entry[] = PREFILL_CATALOG): Entry | null =>
  catalog.find((entry) => entry.id === id) ?? null;

// The entry a finding of this type leads to, or null (the old kit stays).
export const entryForFinding = (
  type: FindingType,
  catalog: readonly Entry[] = PREFILL_CATALOG,
): Entry | null => catalog.find((entry) => entry.leadsFrom.findingTypes?.includes(type)) ?? null;
