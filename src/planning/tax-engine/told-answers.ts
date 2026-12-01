import { isFilingStatus } from "@/config/tax";
import {
  RESIDENCY_FROM_TOLD,
  TAX_FACT_CONFIDENCE,
  taxFactSpec,
  type TaxFactKey,
} from "@/config/tax-facts";
import { factId, type TaxFact, type TaxHousehold } from "@/planning/tax-engine/facts";

// What a tap answer says in the household record, pure (tax roadmap T14, closing T12's note on what an
// answer is worth): the told fact's name and the choice tapped (src/profile/facts.ts) as the tax facts
// they write. The record's writers (src/lib/tax-facts/legacy.ts factsFromTold) and the question
// ranking (src/profile/questions.ts, which asks "what would this answer change?" of the rule cards)
// both read it, so the answer a card would be worth is the answer the record would hold.

export type TaxFactValue = { key: TaxFactKey; value: string | number | boolean };

// A band of years of college is the largest it can be (the rules only compare against four and
// three): "1st to 3rd year" is 2 years behind, "4th year" 3, "5th year or later" 4.
const YEARS_BEHIND: Readonly<Record<string, number>> = { "2": 2, "3": 3, "4": 4 };

export function toldTaxFacts(name: string, value: string | number | boolean): TaxFactValue[] {
  const text = String(value);
  switch (name) {
    case "enrollment": {
      const halfTime = text === "undergrad" || text === "grad";
      if (!halfTime && text !== "less_than_half" && text !== "not_enrolled") return [];
      return [
        { key: "person.half_time", value: halfTime },
        ...(halfTime ? [{ key: "person.degree_program", value: text } as const] : []),
      ];
    }
    case "claimed_as_dependent":
      return ["yes", "no", "unsure"].includes(text)
        ? [{ key: "filing.claimed_as_dependent", value: text }]
        : [];
    case "tax_residency":
      return RESIDENCY_FROM_TOLD[text]
        ? [{ key: "residency.status", value: RESIDENCY_FROM_TOLD[text] }]
        : [];
    case "first_visa_year": {
      // A pair of years is stored as the earlier one (the answer that counts more years against the
      // person); "before 2022" is far enough back that no supported year counts it as one of the five.
      const FIRST_YEAR: Readonly<Record<string, number>> = {
        "2025_or_2026": 2025,
        "2023_or_2024": 2023,
        "2022": 2022,
        before_2022: 2000,
      };
      return text in FIRST_YEAR
        ? [{ key: "residency.first_visa_year", value: FIRST_YEAR[text]! }]
        : [];
    }
    case "filing_status":
      return isFilingStatus(text) ? [{ key: "filing.status", value: text }] : [];
    case "college_year":
      return text in YEARS_BEHIND
        ? [{ key: "person.postsecondary_years_before", value: YEARS_BEHIND[text] }]
        : [];
    case "ssn_valid_for_work":
      // "Not sure" is stored as unknown (the rule flags it and does not stop on it).
      return ["yes", "no", "unsure"].includes(text)
        ? [{ key: "person.ssn_valid_for_work", value: text === "unsure" ? "unknown" : text }]
        : [];
    case "aotc_years":
      // "Taken for four years already" or not: the rules only ask whether it is under four.
      return text === "yes" || text === "no"
        ? [{ key: "person.aotc_years_claimed", value: text === "yes" ? 4 : 0 }]
        : [];
    default:
      return [];
  }
}

// The household as it would be had the person given these answers (each a told fact and the tapped
// value): the answers replace what the record holds of those facts. A new household object, so a
// verdict worked out from it is its own.
export function withToldAnswers(
  h: TaxHousehold,
  answers: Readonly<Record<string, string | number | boolean>>,
): TaxHousehold {
  const facts = new Map(h.facts);
  for (const [name, value] of Object.entries(answers))
    for (const f of toldTaxFacts(name, value)) {
      const fact: TaxFact<unknown> = {
        key: f.key,
        member: "self",
        value: f.value,
        status: "known",
        origin: "answer",
        sourceRef: `question:${name}`,
        confidence: TAX_FACT_CONFIDENCE.answer,
        asOf: h.today,
        conflicts: [],
      };
      // A fact of a spec the record does not know is never written (taxFactSpec throws for it).
      taxFactSpec(f.key);
      facts.set(factId("self", f.key), fact);
    }
  return { ...h, facts };
}
