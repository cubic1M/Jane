import { STUDENT_EXEMPT_CALENDAR_YEARS } from "@/config/tax-facts";
import { fact, type TaxHousehold } from "@/planning/tax-engine/facts";
import { RESIDENCY_NOTE, RESIDENCY_SOURCE } from "@/planning/tax-engine/residency-gate";
import type { Missing } from "@/planning/tax-engine/rule";

// The engine's residency gate (tax roadmap 1.6, step T11). A rule that is for residents only is not
// run on conditions until this says the person is a resident: a nonresident alien generally can't
// take it (Publication 519), and when Jane doesn't know, the answer is "can't tell yet", never a
// guess either way. Pure: it reads only the household record.
//
//   resident            told "citizen or green card".
//   likely_nonresident  told a student visa, and the first year on the visa is one of the five
//                       calendar years a student is exempt from the days test.
//   unknown             everything else: nothing told, "not sure", another visa (it turns on days in
//                       the US that Jane does not know), a student past the five years.
//
// The facts the gate reads (declared for every resident-only rule's fingerprint).
export const GATE_NEEDS = [
  { key: "residency.status" },
  { key: "residency.first_visa_year" },
] as const;

export type Residency = Readonly<{
  kind: "resident" | "likely_nonresident" | "unknown";
  // What would settle it, when a fact Jane could ask for is missing.
  missing: readonly Missing[];
}>;

export function residencyGate(h: TaxHousehold): Residency {
  const status = fact<string>(h, "residency.status");
  if (status.value === "citizen_or_green_card") return { kind: "resident", missing: [] };
  if (status.value === "student_visa") {
    const first = fact<number>(h, "residency.first_visa_year");
    if (typeof first.value !== "number")
      return {
        kind: "unknown",
        missing: [{ key: "residency.first_visa_year", member: "self" }],
      };
    const yearsCounted = h.taxYear - first.value + 1;
    return {
      // A first year after the tax year (a typo, or a visa not yet begun) settles nothing.
      kind:
        yearsCounted >= 1 && yearsCounted <= STUDENT_EXEMPT_CALENDAR_YEARS
          ? "likely_nonresident"
          : "unknown",
      missing: [],
    };
  }
  // "unsure" and no answer can be asked again; another visa has nothing Jane asks for.
  const askable = status.value === null || status.value === "unsure";
  return {
    kind: "unknown",
    missing: askable ? [{ key: "residency.status", member: "self" }] : [],
  };
}

// The condition the gate reports when it says no (Publication 519; wording W-F).
export const GATE_FAILED = {
  conditionId: "residency",
  text: RESIDENCY_NOTE,
  source: RESIDENCY_SOURCE.url,
} as const;
