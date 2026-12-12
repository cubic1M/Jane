import type { DeskContext } from "./world/desk";
import type { JaneFacts } from "./jane/messages";
import { monthlyPriceOf, type SnapLine, type Snapshot } from "./bill-math";

// A made-up business bill for the practice's rules and tests: internet and a phone line, a paper bill
// fee, a tax, and a promotion that has just ended (so the price went up by $10).

const line = (position: number, over: Partial<SnapLine>): SnapLine => ({
  position,
  page: 1,
  sectionHeading: "Monthly charges",
  description: "Line",
  quote: "Line",
  amountCents: 0,
  isSubtotal: false,
  periodStart: "2026-11-18",
  periodEnd: "2026-12-17",
  servicePosition: null,
  chargeClass: "recurring",
  classSource: "heading",
  ...over,
});

export const SNAPSHOT: Snapshot = {
  vendorName: "Practice Vendor",
  accountLast4: "4821",
  serviceAddress: "12 Main Street, Springfield",
  billDate: "2026-12-18",
  periodStart: "2026-11-18",
  periodEnd: "2026-12-17",
  dueDate: "2027-01-08",
  lines: [
    line(1, {
      description: "Business Internet 500",
      quote: "Business Internet 500",
      amountCents: 8000,
    }),
    line(2, { description: "Voice line", quote: "Voice line", amountCents: 1500 }),
    line(3, {
      description: "Paper bill fee",
      quote: "Paper bill fee",
      amountCents: 299,
      chargeClass: "company_fee",
      sectionHeading: "Fees",
    }),
    line(4, {
      description: "State tax",
      quote: "State tax",
      amountCents: 900,
      chargeClass: "tax",
      sectionHeading: "Taxes",
    }),
  ],
};

export const CURRENT = monthlyPriceOf(SNAPSHOT.lines);

export const FACTS: JaneFacts = {
  businessName: "Springfield Dental",
  vendorName: "Practice Vendor",
  accountLast4: "4821",
  serviceAddress: "12 Main Street, Springfield",
  currentCents: CURRENT,
  priceBeforeCents: CURRENT - 1000,
  promoEndedCents: 1000,
  paperFeeCents: 299,
};

export const DESK_CTX: DeskContext = {
  seed: "case_fixture",
  currentCents: CURRENT,
  priceBeforeCents: CURRENT - 1000,
  paperFeeCents: 299,
  accountLast4: "4821",
  serviceAddress: "12 Main Street, Springfield",
};
