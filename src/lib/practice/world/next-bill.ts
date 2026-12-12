import {
  addDays,
  addMonths,
  monthlyPriceOf,
  paperFeeOf,
  type SnapLine,
  type Snapshot,
} from "../bill-math";
import type { Offer } from "../jane/offer";
import type { DeskSheet } from "./desk";

// The bill the practice vendor issues next, as data (no file, no reading). It is dated on the day the
// case wakes for it (`billOn`), and its period is the month before that day: one date, so the bill can
// never be from before the deal. A desk that keeps its word shows the lower price; one that doesn't
// shows the old one. Pure.

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export function issueNextBill(
  current: Snapshot,
  { desk, offer, billOn }: { desk: DeskSheet; offer: Offer | null; billOn: string },
): Snapshot {
  const periodStart = addMonths(billOn, -1);
  const periodEnd = addDays(billOn, -1);
  // Lines that print a period print the new one.
  let lines: SnapLine[] = current.lines.map((l) => ({
    ...l,
    periodStart: l.periodStart === null ? null : periodStart,
    periodEnd: l.periodEnd === null ? null : periodEnd,
  }));
  if (offer && desk.appliesDiscount) {
    // The fees the vendor said it removed go; the rest of the cut is one discount line.
    const removed = new Set(offer.feesRemoved.map((f) => f.code));
    if (removed.has("paper_bill")) {
      const fee = paperFeeOf(lines);
      if (fee) lines = lines.filter((l) => l.position !== fee.position);
    }
    const gap = monthlyPriceOf(lines) - offer.monthlyCents;
    if (gap > 0) {
      const position = Math.max(0, ...lines.map((l) => l.position)) + 1;
      lines.push({
        position,
        page: 1,
        sectionHeading: "Discounts",
        description: "Customer discount",
        quote: "Customer discount",
        amountCents: -gap,
        isSubtotal: false,
        periodStart,
        periodEnd,
        servicePosition: null,
        chargeClass: "discount",
        classSource: "words",
      });
    }
  }
  return {
    ...current,
    billDate: billOn,
    periodStart,
    periodEnd,
    // Due as long after the bill as the last one was.
    dueDate:
      current.dueDate === null
        ? null
        : addDays(billOn, daysBetween(current.billDate, current.dueDate)),
    lines,
  };
}
