import { AS_OF, CARD, HULU, NETFLIX, input, monthly, tx } from "@/detection/__fixtures__/build";
import { detect } from "@/detection/detect";
import type { Candidate } from "@/detection/types";
import { addDays } from "@/detection/units";

// Seeded people for the price-rise and refund sheets (K1, K2): each finding is the detector's own output
// for a made-up person's transactions, never a hand-written shape, so the sheet's figures are checked
// against what the detector says.

const of = (type: Candidate["type"], data: Parameters<typeof input>[0]): Candidate => {
  const found = detect(input(data)).find((c) => c.type === type);
  if (!found) throw new Error(`the detector found no ${type} for the seeded person`);
  return found;
};

// Netflix went up from $15.49 to $17.99 on the latest charge.
export const priceRise = (): Candidate =>
  of("price_increase", {
    transactions: monthly(6, [1549, 1549, 1549, 1549, 1549, 1799], {
      ...NETFLIX,
      accountId: CARD.id,
    }),
  });

// Netflix went up from $15.49 to $17.99 and has charged the new price TWICE: the rise is still a rise, and
// it began on the fourth charge, not the fifth.
export const priceRiseTwice = (): Candidate =>
  of("price_increase", {
    transactions: monthly(5, [1549, 1549, 1549, 1799, 1799], { ...NETFLIX, accountId: CARD.id }),
  });

const GADGET = {
  accountId: CARD.id,
  amountCents: 4_999,
  description: "GADGET SHOP 12",
  merchantName: "Gadget Shop",
  pfcPrimary: "GENERAL_MERCHANDISE",
  pfcDetailed: "GENERAL_MERCHANDISE_ELECTRONICS",
};
// Gadget Shop charged $49.99 twice on one day.
export const doubleCharge = (): Candidate =>
  of("duplicate_charge", {
    transactions: [
      tx({ ...GADGET, date: addDays(AS_OF, -5) }),
      tx({ ...GADGET, date: addDays(AS_OF, -5) }),
    ],
  });

// Hulu charged $11.99 twice after it was cancelled.
export const afterCancel = (): Candidate => {
  const hulu = (daysAgo: number) =>
    tx({ ...HULU, accountId: CARD.id, date: addDays(AS_OF, -daysAgo), amountCents: 1_199 });
  return of("charge_after_cancel", {
    transactions: [hulu(70), hulu(40), hulu(10)],
    cancelledMerchants: [{ merchantKey: "hulu", cancelledOn: addDays(AS_OF, -50) }],
  });
};

// A $1 Streamflix trial that became a $12.99 charge.
export const trialCharge = (): Candidate => {
  const streamflix = (daysAgo: number, amountCents: number) =>
    tx({
      accountId: CARD.id,
      description: "STREAMFLIX TRIAL",
      merchantName: "Streamflix",
      pfcPrimary: "ENTERTAINMENT",
      pfcDetailed: "ENTERTAINMENT_TV_AND_MOVIES",
      date: addDays(AS_OF, -daysAgo),
      amountCents,
    });
  return of("trial_conversion", { transactions: [streamflix(20, 100), streamflix(6, 1_299)] });
};
