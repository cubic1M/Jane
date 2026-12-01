// Cards the closed beta withholds because their button promises a task on a hidden page
// (src/config/hidden-pages.ts, src/lib/suggestions.ts forTheBeta). One place, one reason each: what
// a real person loses while the page is hidden. src/traps/hidden-page-cards.test.ts keeps it exact:
// a detector found withheld that is not here fails, and an entry no longer withheld fails.
//
// `found: false` is for a card no trap person reaches yet, read from its button in the source.
export type HiddenPageCard = { button: string; loses: string; found?: false };

export const HIDDEN_PAGE_CARDS: Readonly<Record<string, HiddenPageCard>> = {
  "steady_pay:income_smoothing": {
    button: "Set up steady pay -> /transfers",
    loses:
      "The note that uneven pay can be levelled into a steady paycheck from their own savings.",
  },
  "life_event:life_checklist": {
    button: "Open the checklist -> /life-events",
    loses: "The checklist that follows a life event the charges show (a move, a baby, a new job).",
  },
  "life_event:household_setup": {
    button: "Set up your household -> /household",
    loses: "The prompt to add a partner or housemate when the accounts show shared spending.",
  },
  "insurance:insurance_claim": {
    button: "Start a claim -> /insurance/claims",
    loses: "The nudge that a loss the charges show (a repair, a theft) may be claimable.",
  },
  "debt:family_loans": {
    button: "Who owes whom -> /loans/family",
    loses: "The note that large payment-app transfers to family may be loans worth writing down.",
  },
  "taxes:home_office_deduction": {
    button: "Add your home office -> /taxes/profile",
    loses: "A self-employed person's hint that a home office may be a deduction.",
  },
  "taxes:vehicle_deduction": {
    button: "Log your miles -> /taxes/profile",
    loses: "A self-employed driver's hint that business miles may be a deduction.",
  },
  "investing:education_529": {
    button: "Plan for college -> /investments/college",
    loses: "A parent's note that a college savings plan exists and what a state may give for it.",
  },
  "investing:rmd": {
    button: "Plan your income -> /investments/retirement-income",
    loses:
      "The reminder that a retirement account may require a minimum withdrawal this year (a dated rule).",
  },
  "investing:auto_invest": {
    button: "Set up automatic investing -> /investments/auto",
    loses: "The note that idle cash could be set to invest on a schedule.",
  },
  "investing:sudden_money": {
    button: "Plan it -> /investments/sudden-money",
    loses:
      "The note after a large deposit (a windfall, a sale) that it is worth a plan before it is spent.",
  },
  "two:bill_split": {
    button: "Choose how to split -> /household#money-for-two",
    loses: "A couple's suggestion for splitting shared bills fairly.",
  },
  "insurance:medicare": {
    button: "Plan for Medicare -> /taxes/retirement",
    loses: "The note that Medicare sign-up has a window near 65 (a dated rule).",
  },
  "safe_to_spend:bill_gap_ahead": {
    button: "Plan a tight month -> /loans/tight",
    loses:
      "A student's note that rent or the school bill ahead is more than cash plus pay will cover.",
    found: false,
  },
};
