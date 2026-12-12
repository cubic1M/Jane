import { monthlyPriceOf, type Snapshot } from "../bill-math";

// Did the next bill show what was agreed? Compares the two bills' lines. Pure.

export type Verified = {
  result: "proven" | "not_applied";
  // Why it was not applied, as a code; null when it was.
  why:
    | "dated_before_agreement"
    | "price_unchanged"
    | "price_higher_than_agreed"
    | "service_changed"
    | null;
  oldCents: number;
  newCents: number;
  agreedCents: number;
};

const SERVICE_CLASSES = ["recurring", "equipment"];
const services = (bill: Snapshot) =>
  bill.lines
    .filter((l) => !l.isSubtotal && SERVICE_CLASSES.includes(l.chargeClass))
    .map((l) => `${l.chargeClass}:${l.description.trim().toLowerCase()}`)
    .sort();

export function verifyNextBill(
  current: Snapshot,
  next: Snapshot,
  { agreedCents, acceptedOn }: { agreedCents: number; acceptedOn: string },
): Verified {
  const oldCents = monthlyPriceOf(current.lines);
  const newCents = monthlyPriceOf(next.lines);
  const base = { oldCents, newCents, agreedCents };
  // A bill from before the deal can't show the deal.
  if (next.billDate < acceptedOn)
    return { ...base, result: "not_applied", why: "dated_before_agreement" };
  if (services(current).join("|") !== services(next).join("|")) {
    return { ...base, result: "not_applied", why: "service_changed" };
  }
  if (newCents >= oldCents) return { ...base, result: "not_applied", why: "price_unchanged" };
  if (newCents > agreedCents)
    return { ...base, result: "not_applied", why: "price_higher_than_agreed" };
  return { ...base, result: "proven", why: null };
}
