import type { ChargeClass } from "@/config/bills";
import type { RuleBill, RuleLine, RuleNote } from "./findings";

// Hand-built rows for the rule tests: no PDF, no reader, no database.
let n = 0;
export const resetIds = () => void (n = 0);

export function line(over: Partial<RuleLine> & { chargeClass?: ChargeClass } = {}): RuleLine {
  n += 1;
  return {
    id: `line_${n}`,
    position: n,
    description: `Charge ${n}`,
    sectionHeading: "Monthly charges",
    amountCents: 1000,
    isSubtotal: false,
    chargeClass: "recurring",
    classSource: "heading",
    pageRead: null,
    periodStart: null,
    periodEnd: null,
    servicePosition: null,
    quoteLevel: "row",
    ...over,
  };
}

export function note(over: Partial<RuleNote> = {}): RuleNote {
  n += 1;
  return {
    id: `note_${n}`,
    position: n,
    kind: "promo_end",
    onDate: null,
    linePosition: null,
    quoteLevel: "row",
    ...over,
  };
}

export function bill(over: Partial<RuleBill> = {}): RuleBill {
  n += 1;
  return {
    id: `bill_${n}`,
    billDate: "2026-11-12",
    accountHash: "h1:legacy:aaaa",
    status: "read",
    checkLevel: "text_checked",
    sumChecked: true,
    contractEndDate: null,
    serviceCount: 0,
    lines: [],
    notes: [],
    ...over,
  };
}
