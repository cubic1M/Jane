// The facts in a person's profile (spec step 253). Each has a plain label, a kind (so a
// correction can be checked) and whether the person may correct it. Detectors (step 254)
// ask for these by key.

import { formatRate } from "@/lib/percent";

type FactKind = "choice" | "boolean" | "number" | "text" | "cents";

export type FactSpec = {
  key: string;
  label: string;
  kind: FactKind;
  choices?: readonly string[];
  // False for what the bank itself reports (balances).
  correctable: boolean;
  // Who the fact is for: it is listed as "not known yet" only to a person whose other facts are among
  // these values ({ filing_status: ["married_separate"] }). A fact someone has told always shows. Absent:
  // everyone. A told-only fact that applies to a few people declares them here, beside its spec.
  appliesWhen?: Readonly<Record<string, readonly string[]>>;
};

const F = (
  key: string,
  label: string,
  kind: FactKind,
  extra: {
    choices?: readonly string[];
    correctable?: boolean;
    appliesWhen?: Readonly<Record<string, readonly string[]>>;
  } = {},
): FactSpec => ({
  key,
  label,
  kind,
  choices: extra.choices,
  correctable: extra.correctable ?? true,
  appliesWhen: extra.appliesWhen,
});

export const FACT_SPECS = [
  F("income_pattern", "How you're paid", "choice", {
    choices: ["salary", "uneven", "business", "pension", "unknown"],
  }),
  F("employer", "Your employer", "text"),
  F("earners", "People in your household earning a salary", "number"),
  F("monthly_income", "Money coming in each month", "cents"),
  F("household", "Your household", "choice", { choices: ["single", "couple", "family"] }),
  F("has_children", "You have children at home", "boolean"),
  // Seen from a joint account or two employers paying together (the signs the tax estimate takes as a
  // couple), or told. It decides whether a person who has not said how they file is read as married.
  F("has_partner", "You share your finances with a partner", "boolean"),
  F("housing", "Where you live", "choice", { choices: ["own", "rent", "unknown"] }),
  F("county", "The county you live in", "text"),
  F("mortgage_rate_bps", "Your mortgage rate", "number", { correctable: false }),
  F("has_pmi", "Your mortgage includes PMI", "boolean", { correctable: false }),
  F("has_car", "You have a car", "boolean"),
  F("has_pet", "You have a pet", "boolean"),
  // Worked out from payments (src/profile/life-facts.ts): a rough picture of the person's life.
  F("new_baby", "You have a new baby", "boolean"),
  F("is_student", "You're a student", "boolean"),
  F("work_style", "How you get to work", "choice", { choices: ["commuter", "remote"] }),
  F("travels_often", "You travel often", "boolean"),
  F("goes_to_gym", "You go to a gym or fitness class", "boolean"),
  F("eating_style", "How you eat", "choice", { choices: ["cooks", "eats_out", "mixed"] }),
  F("side_gig", "You have a side gig", "boolean"),
  F("health_costs", "You spend a lot on health care", "boolean"),
  F("moved_recently", "You moved recently", "boolean"),
  F("card_debt_cents", "Credit card debt", "cents", { correctable: false }),
  F("has_payday_loan", "You use a payday or cash-advance loan", "boolean"),
  F("debt_trouble", "You're struggling with debt", "boolean"),
  F("has_401k", "You have a 401(k)", "boolean"),
  F("has_hsa", "You have an HSA", "boolean"),
  F("has_stock_plan", "You get company stock", "boolean"),
  F("insurance_auto", "You pay for car insurance", "boolean"),
  F("insurance_home", "You pay for home insurance", "boolean"),
  F("insurance_life", "You pay for life insurance", "boolean"),
  F("insurance_health", "You pay for health insurance yourself", "boolean"),
  F("insurance_medigap", "You pay for Medicare supplement cover", "boolean"),
  F("age", "Your age", "number"),
  F("inherited_ira_death_year", "The year the person you inherited an IRA from died", "number"),
  F("inherited_from_spouse", "You inherited the IRA from your spouse", "boolean"),
  F("marketplace_aptc_monthly", "The advance premium tax credit you get each month", "cents"),
  F(
    "marketplace_benchmark_monthly",
    "The monthly premium of the benchmark plan on your Marketplace quote",
    "cents",
  ),
  F("age_band", "Your age, roughly", "choice", {
    choices: ["under_30", "30_to_49", "50_to_57", "58_to_65", "66_to_72", "73_plus"],
  }),
  F("employer_match", "Your job matches your 401(k) contributions", "choice", {
    choices: ["yes", "no"],
  }),
  F("filing_status", "How you file taxes", "choice", {
    choices: ["single", "married_joint", "married_separate", "head_of_household"],
  }),
  F("business_structure", "How your business is set up", "choice", {
    choices: ["sole_proprietor", "llc", "s_corp", "other"],
  }),
  F("hardship_reason", "What put you in debt trouble", "choice", {
    choices: ["job_loss", "medical", "overspending", "other"],
  }),
  F("risk", "How you feel about investment ups and downs", "text"),
  F("life_stage", "Where you are in life", "choice", {
    choices: ["starting", "raising", "peak", "approaching", "retired"],
  }),
  // Students' taxes (suggest-taxes, 11-18): told only, each decides which credits and dates apply.
  // "unsure" is an answer: asked once, and treated as not known.
  F("claimed_as_dependent", "Someone can claim you as a dependent", "choice", {
    choices: ["yes", "no", "unsure"],
  }),
  // Married filing separately only (Tax T6): whether the spouse itemizes (then the person has no
  // standard deduction, 26 USC 63(c)(6)(A)). Told only; "unsure" reads as not known.
  F("spouse_itemizes", "Your spouse itemizes", "choice", {
    choices: ["yes", "no", "unsure"],
    appliesWhen: { filing_status: ["married_separate"] },
  }),
  // Married filing separately only (Tax T6): lived with the spouse at any time in the year, which sets
  // the base amount for taxing Social Security benefits (Pub. 915). Told only.
  F("lived_with_spouse", "You lived with your spouse at some time in the year", "choice", {
    choices: ["yes", "no", "unsure"],
    appliesWhen: { filing_status: ["married_separate"] },
  }),
  // At least half time decides the American opportunity credit; an undergraduate is in the first
  // four years it covers. Either is a student for the Saver's Credit.
  F("enrollment", "How you're enrolled in school", "choice", {
    choices: ["undergrad", "grad", "less_than_half", "not_enrolled"],
  }),
  // Years of college finished before the tax year (the American opportunity credit's first four years):
  // 2 is two or fewer, 3 is three, 4 is four or more (step T14).
  F("college_year", "Years of college finished before this tax year", "choice", {
    choices: ["2", "3", "4"],
  }),
  // Whether the credit was already taken for four tax years (step T14).
  F("aotc_years", "You already took the American opportunity credit for four years", "choice", {
    choices: ["yes", "no", "unsure"],
  }),
  // From 2026 an education credit needs a Social Security number valid for work: only whether it
  // is, never the number (step T14).
  F("ssn_valid_for_work", "Your Social Security number is valid for work", "choice", {
    choices: ["yes", "no", "unsure"],
  }),
  F("age_25_plus", "You're 25 or older", "choice", { choices: ["yes", "no", "unsure"] }),
  F("tax_residency", "Your status for US tax", "choice", {
    choices: ["citizen", "student_visa", "other_visa", "unsure"],
  }),
  // Asked of a student-visa holder: the year they first came on the visa, as a tap. A year within the
  // last five calendar years is still exempt from the days test (IRS Publication 519, chapter 1,
  // "Students"); the answers are stored as the earlier year of the pair (2025, 2023, 2022), and "before 2022" as year 2000, past the five for every supported year.
  F("first_visa_year", "The year you first came to the US on a visa", "choice", {
    choices: ["2025_or_2026", "2023_or_2024", "2022", "before_2022"],
    appliesWhen: { tax_residency: ["student_visa"] },
  }),
  F("school_deposit", "What your school's deposits are", "choice", {
    choices: ["fellowship", "wage", "aid_refund", "unsure"],
  }),
  F("owed_tax_last_year", "You owed federal income tax last year", "choice", {
    choices: ["yes", "no", "unsure"],
  }),
  F("app_income", "What the money cashed out of payment apps is", "choice", {
    choices: ["friends", "work", "mixed", "unsure"],
  }),
  // Suggest-money (11-18): told only; a Stanford student whose bill isn't paid from these accounts
  // says whether they pay it, which decides whether its payment plan applies to them.
  F("pays_school_bill", "You pay your school bill yourself", "boolean"),
  // The state they live in: told, from the tax profile, or where they shop.
  F("home_state", "The state you live in", "text"),
] as const satisfies readonly FactSpec[];

export type FactKey = (typeof FACT_SPECS)[number]["key"];
// A choice as a person reads it: its stored value is a code ("eats_out"). The ones a code's own
// words don't say well have words here (debugger 11-13: "Where you live: own", "How you eat:
// cooks" on What Jane knows); any other loses its underscores.
const CHOICE_WORDS: Readonly<Record<string, string>> = {
  own: "you own your home",
  rent: "you rent",
  cooks: "mostly at home",
  eats_out: "mostly out",
  mixed: "some of both",
  salary: "a salary",
  uneven: "uneven pay",
  business: "your own business",
  pension: "a pension",
  single: "just you",
  couple: "a couple",
  family: "a family",
  commuter: "you commute",
  remote: "you work from home",
  married_joint: "married, filing jointly",
  married_separate: "married, filing separately",
  head_of_household: "head of household",
  sole_proprietor: "sole proprietor",
  llc: "LLC",
  s_corp: "S corporation",
  job_loss: "losing a job",
  overspending: "spending more than came in",
  under_30: "under 30",
  "73_plus": "73 or older",
  unsure: "not sure",
  undergrad: "an undergraduate, at least half time",
  grad: "a graduate student, at least half time",
  less_than_half: "less than half time",
  not_enrolled: "not in school",
  citizen: "US citizen or green card",
  student_visa: "an F or J student visa",
  other_visa: "another visa",
  fellowship: "a fellowship, grant or stipend",
  wage: "pay for work",
  aid_refund: "loan money",
  friends: "friends and family paying back",
  work: "pay for work or sales",
  starting: "starting out",
  raising: "raising a family",
  peak: "peak earning years",
  approaching: "approaching retirement",
};
// A code two facts share, said differently by each: "single" is "just you" for a household and
// "single" for a tax return (debugger 11-13: "How you file taxes: just you").
const FACT_CHOICE_WORDS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  filing_status: { single: "single" },
  app_income: { mixed: "some of each" },
};
export const choiceWords = (choice: string, key?: string) =>
  (key && Object.hasOwn(FACT_CHOICE_WORDS, key) && Object.hasOwn(FACT_CHOICE_WORDS[key]!, choice)
    ? FACT_CHOICE_WORDS[key]![choice]
    : undefined) ??
  (Object.hasOwn(CHOICE_WORDS, choice) ? CHOICE_WORDS[choice] : undefined) ??
  choice.replaceAll("_", " ");

// A fact's value in words, where the stored value isn't how anyone says it. Money and yes or no are
// said where they're shown.
export function factWords(key: string, value: string | number): string {
  if (key === "mortgage_rate_bps") return formatRate(Number(value));
  return factSpec(key)?.kind === "choice" ? choiceWords(String(value), key) : String(value);
}

export const FACT_KEYS = FACT_SPECS.map((f) => f.key) as readonly FactKey[];
export const factSpec = (key: string): FactSpec | undefined =>
  FACT_SPECS.find((f) => f.key === key);

// Whether a fact can apply to this person, from what Jane knows of the rest (the spec's
// appliesWhen). A fact with no rule applies to everyone. Walk fault 3: "Your spouse itemizes" and
// "You lived with your spouse" were listed as not known yet for everyone, a single person too.
export function appliesTo(
  key: string,
  facts: Readonly<Record<string, { value: unknown } | undefined>>,
): boolean {
  const rule = factSpec(key)?.appliesWhen;
  if (!rule) return true;
  return Object.entries(rule).every(([other, values]) => {
    const value = facts[other]?.value;
    return typeof value === "string" && values.includes(value);
  });
}
