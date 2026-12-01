import { describe, expect, it } from "vitest";
import { buildProfile, type ProfileInput } from "./build";
import { FACT_SPECS, appliesTo } from "./facts";
import { splitFacts } from "./not-known";

// Walk fault 3 (Nov 28): "Your spouse itemizes" and "You lived with your spouse at some time in
// the year" sat under "Not known yet" for every person, a single one too (27 rows before, 28 after
// Tax T6). A told-only fact lists as not known only to people it can apply to; the rule is data
// beside the fact's spec.

const input = (told: ProfileInput["told"]): ProfileInput => ({
  today: "2026-06-15",
  transactions: [],
  accounts: [],
  liabilities: [],
  told,
});
const SPOUSE = ["spouse_itemizes", "lived_with_spouse"];
const keys = (list: { key: string }[]) => list.map((f) => f.key);

describe("who a not-known fact is listed to", () => {
  it("a single person, or one who has not said how they file, is not asked about a spouse", () => {
    for (const told of [{}, { filing_status: "single" }, { filing_status: "married_joint" }]) {
      const { unknown } = splitFacts(buildProfile(input(told)));
      for (const key of SPOUSE) expect(keys(unknown), JSON.stringify(told)).not.toContain(key);
    }
  });

  it("someone who files separately is asked, and the count is two more than a single person's", () => {
    const single = splitFacts(buildProfile(input({ filing_status: "single" }))).unknown;
    const separate = splitFacts(buildProfile(input({ filing_status: "married_separate" }))).unknown;
    for (const key of SPOUSE) expect(keys(separate)).toContain(key);
    // The only differences are the two spouse rows (and filing status itself, told in both).
    expect(separate.length - single.length).toBe(2);
  });

  it("a told answer still shows, whoever it is for", () => {
    const { known, unknown } = splitFacts(
      buildProfile(input({ filing_status: "single", spouse_itemizes: "yes" })),
    );
    expect(keys(known)).toContain("spouse_itemizes");
    expect(keys(unknown)).not.toContain("spouse_itemizes");
  });

  it("the count of rows for a single person is every row but the spouse ones", () => {
    const profile = buildProfile(input({ filing_status: "single" }));
    // With no months of data only what was told is known: every other row is not known yet.
    const all = Object.values(profile.facts).filter((f) => f.source !== "told" || f.value === null);
    // The year of the first visa is asked only of someone on a student visa.
    expect(splitFacts(profile).unknown).toHaveLength(all.length - SPOUSE.length - 1);
  });
});

describe("the rule, as data beside the fact's spec", () => {
  it("is declared for the two spouse facts and the first visa year, and only names facts and values that exist", () => {
    const declared = FACT_SPECS.filter((f) => f.appliesWhen);
    expect(declared.map((f) => f.key).sort()).toEqual([...SPOUSE, "first_visa_year"].sort());
    for (const spec of declared) {
      for (const [other, values] of Object.entries(spec.appliesWhen!)) {
        const target = FACT_SPECS.find((f) => f.key === other);
        expect(target, `${spec.key} depends on ${other}`).toBeDefined();
        for (const v of values) expect(target!.choices ?? [], `${spec.key}`).toContain(v);
      }
    }
  });

  it("a fact with no rule applies to everyone", () => {
    expect(appliesTo("age", {})).toBe(true);
    expect(appliesTo("spouse_itemizes", {})).toBe(false);
    expect(appliesTo("spouse_itemizes", { filing_status: { value: "married_separate" } })).toBe(
      true,
    );
  });
});
