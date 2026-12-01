import type { TaxFactKey } from "@/config/tax-facts";

// The facts a told answer writes to the household record (src/lib/tax-facts/legacy.ts
// factsFromTold), by the told fact's name in src/profile/facts.ts. Kept apart from the writers so
// the memory can ask the question without loading them.
export const KEYS_OF_TOLD: Readonly<Record<string, readonly TaxFactKey[]>> = {
  filing_status: ["filing.status"],
  claimed_as_dependent: ["filing.claimed_as_dependent"],
  tax_residency: ["residency.status"],
  first_visa_year: ["residency.first_visa_year"],
  enrollment: ["person.half_time", "person.degree_program"],
  college_year: ["person.postsecondary_years_before"],
  aotc_years: ["person.aotc_years_claimed"],
  ssn_valid_for_work: ["person.ssn_valid_for_work"],
  age: ["person.birth_date"],
  home_state: ["home.state"],
  has_children: ["household.dependants_stated"],
};

// Whether a told fact of this name has anything to do with the tax record.
export const isTaxToldFact = (name: string) => name in KEYS_OF_TOLD;
