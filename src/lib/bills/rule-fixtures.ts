import type { ChargeClass } from "@/config/bills";
import type { RuleBill, RuleLine, RuleNote, RuleService } from "./findings";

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
    // A printed month, the same length on every bill unless a test says otherwise.
    periodStart: "2026-11-01",
    periodEnd: "2026-11-30",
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
    totalInFile: true,
    services: [],
    lines: [],
    notes: [],
    ...over,
  };
}

// A service the bill says is bought: not a count of seats or lines unless asked.
export function service(over: Partial<RuleService> = {}): RuleService {
  n += 1;
  return {
    position: n,
    kind: "internet",
    name: "Business Internet 300",
    speedDownMbps: 300,
    speedUpMbps: 30,
    lineCount: null,
    ...over,
  };
}
