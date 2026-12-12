import { addMonths, monthlyPriceOf, paperFeeOf, type SnapLine, type Snapshot } from "../bill-math";
import type { Offer } from "../jane/offer";
import type { DeskSheet } from "./desk";

// Next month's bill, as the practice vendor issues it: the same account a month later, as data (no
// file, no reading). A desk that keeps its word shows the lower price; one that doesn't shows the
// old one. Pure.

const shift = (day: string | null): string | null => (day === null ? null : addMonths(day, 1));

export function issueNextBill(
  current: Snapshot,
  { desk, offer }: { desk: DeskSheet; offer: Offer | null },
): Snapshot {
  let lines: SnapLine[] = current.lines.map((l) => ({
    ...l,
    periodStart: shift(l.periodStart),
    periodEnd: shift(l.periodEnd),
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
        periodStart: shift(current.periodStart),
        periodEnd: shift(current.periodEnd),
        servicePosition: null,
        chargeClass: "discount",
        classSource: "words",
      });
    }
  }
  return {
    ...current,
    billDate: addMonths(current.billDate, 1),
    periodStart: shift(current.periodStart),
    periodEnd: shift(current.periodEnd),
    dueDate: shift(current.dueDate),
    lines,
  };
}
