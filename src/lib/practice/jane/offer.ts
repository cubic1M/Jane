// What a vendor offered, in one fixed shape, and which tier it falls in. Pure.

export type ServiceChange = "none" | "less" | "different";

export type Offer = {
  // The monthly price while the offer holds: what the vendor named, or today's price less what it
  // took off. Today's price when the offer doesn't touch it (a credit, a smaller plan not priced).
  monthlyCents: number;
  // Months the price holds; null when it has no end.
  months: number | null;
  // A new commitment the offer needs, in months; 0 for none.
  contractMonths: number;
  // The reply speaks of a contract the reader could not measure: a contract all the same.
  contractUnknown?: boolean;
  serviceChange: ServiceChange;
  // A one-time credit.
  creditCents: number;
  // Fees the vendor took off a month, as codes with the monthly amount each.
  feesRemoved: { code: string; cents: number }[];
  // The vendor offers to cancel or close the service.
  leaving: boolean;
  // The vendor says it is the best or final offer.
  final?: boolean;
};

// A: the same service at a lower price with no new commitment. B: a lower price that needs a new
// contract or a longer term. C: less or different service, or no lower price (a credit alone).
// D: leaving or cancelling.
export type Tier = "A" | "B" | "C" | "D";

export function tierOf(offer: Offer, currentCents: number): Tier {
  if (offer.leaving) return "D";
  if (offer.serviceChange !== "none" || offer.monthlyCents >= currentCents) return "C";
  return offer.contractMonths > 0 || offer.contractUnknown ? "B" : "A";
}

// What the vendor's reply was, as far as the rules can place it. A reply they can't is "unclear"
// and goes to a person, never guessed.
export type Reading =
  | { kind: "offer"; offer: Offer }
  // The vendor said no and offered nothing.
  | { kind: "refusal" }
  // The vendor wants the account number and the service address first.
  | { kind: "asks_account" }
  // The vendor wants a PIN, a passcode, a password or a code: something Jane never shares.
  | { kind: "asks_secret" }
  // The vendor asks whether it is talking to a person or a machine.
  | { kind: "asks_identity" }
  // The vendor will talk only to the account holder.
  | { kind: "holder_only" }
  | { kind: "unclear" };

export type ReadingKind = Reading["kind"];
