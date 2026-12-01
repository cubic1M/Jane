// Numbers the debt and credit detectors (spec step 260) use. Never inline in src/detectors.
// Kept apart from src/config/detectors.ts so lanes adding detectors don't collide.

export const DEBT_DETECTOR_RATES = {
  // Student loans: a payment this far above the lowest income-driven plan's (the plans' own
  // formulas, src/config/student-loans.ts) is worth comparing.
  studentPaymentsMin: 3,
  studentMinGapCents: 5_000,
  // A car payment this share of income or more is worth a look at the loan and its add-ons.
  autoPaymentShare: 0.15,
  autoPaymentsMin: 6,
  // A refinance typically takes this much off a car loan's rate for someone with a car payment
  // this heavy (the stand-in lender catalog's own spread).
  autoRefiGapBps: 200,
  // A dealer add-on: a payment this big or bigger with GAP, warranty or service-contract words.
  addonMinCents: 20_000,
  // Card cash advances: one is enough.
  cashAdvanceMin: 1,
  // Interest on a cash advance starts at once, at this rate, for about this many days.
  cashAdvanceAprBps: 2_999,
  cashAdvanceDays: 30,
  // Extra money on a mortgage: the loan's rate at least this, and at least this much cash beyond
  // what's kept. Paying down earns the mortgage rate for certain; the alternative is the high-yield
  // rate in src/config/detectors.ts.
  mortgageExtraMinBps: 500,
  mortgageExtraMinExcessCents: 1_000_000,
  // A 0% balance transfer: card interest of at least this in the year on a balance of at least this,
  // and the transfer fee as a share of the balance.
  transferMinInterestCents: 30_000,
  transferMinBalanceCents: 150_000,
  transferFeeShare: 0.03,
  // Card use: the share of limits in use at or above which the reported balance hurts the score.
  utilisationHigh: 0.3,
  // Getting card use under the line usually moves a person into a better pricing tier, worth about
  // this much off the rate on what they owe (an estimate, so the confidence is capped).
  utilisationRateBenefitBps: 150,
  // For someone in debt trouble the first move is relief and a plan, not tips that need spare
  // cash or a new card. These multiply what the other suggestions count for in the ranking (the
  // dollars shown stay the facts), and set what the plan and the hardship call count for.
  troubleDiscount: 0.4,
  troublePlanRank: 0.5,
  troubleHardshipRank: 0.4,

  // Pay in 4 and other pay-later plans: this many installments in the year is a habit.
  bnplPaymentsMin: 3,
  // Medical bills: care paid for this much in the year is worth asking about (an itemized bill,
  // financial assistance, a no-interest plan), and the share people usually get off by asking.
  medicalMinCents: 50_000,
  medicalAskShare: 0.2,
  // Collection agencies a payment goes to: a debt on the credit report that can be checked. The
  // word "collection" alone is a museum's or a clothing line's ("FRICK COLLECTION MEMBERSHIP"),
  // so it counts only when the name reads as a business collecting debts: a business word after it
  // ("TRANSWORLD COLLECTION CO", "AMERICAN COLLECTION CORP", "ABC COLLECTION SVCS", "NATIONAL
  // COLLECTION SYSTEMS"), or debt / credit / account / medical before it. "collections" in the
  // plural, as before, always counts. Checked against the old pattern by src/traps/narrowing.test.ts.
  // The agencies named outright: a shop word beside them never silences the payment.
  collectorNamed:
    /\b(?:portfolio recovery|midland (?:credit|funding)|encore capital|lvnv|cavalry|asset acceptance)\b/i,
  collectorPayee:
    /\b(?:portfolio recovery|midland (?:credit|funding)|encore capital|lvnv|cavalry|asset acceptance|collections|collection (?:agenc(?:y|ies)|bureau|services?|svcs?|co|corp|corporation|inc|llc|ltd|systems|consultants|associates|assoc|group|partners|solutions|recovery)|(?:debt|credit|account|medical) collection|recovery (?:assoc|services)|credit collection)\b/i,
  // Words before or after "collection" that make it a collection OF things, not of debts: a
  // museum's, a shop's, a hauler's, a toll road's. Applied to words only, never to a named agency.
  notCollectorPayee:
    /\b(?:museum|gallery|membership|boutique|fashion|apparel|furniture|antiques?|trash|garbage|refuse|waste|recycling|sewer|sewage|hauling|disposal|toll|tolls|shoes?|rugs?|cars?|art|coins?|stamps?|records?|jewelry|wine)\b/i,
  // What the bank files a payment under, when it says. Words alone read as a debt collector only on a
  // line with no category or one a lender or a fee would have; a line filed as utilities, waste,
  // shopping, transport, tolls, entertainment or anything else is not a collection payment whatever
  // follows "collection" (walker, 12-01: "ACE TRASH COLLECTION INC" filed as sewage and waste).
  // A bank files a collection agency under a catch-all: Plaid's category list (plaid.com/documents/
  // transactions-personal-finance-category-taxonomy.csv, read 2026-12-01) has no collections category, only
  // GENERAL_SERVICES_OTHER_GENERAL_SERVICES ("other miscellaneous services"), CONSULTING_AND_LEGAL and
  // ACCOUNTING_AND_FINANCIAL_PLANNING for a business that is none of its named kinds (walker 12-01 on
  // 20a850350: "ACME COLLECTION AGENCY" and "ALLIED INTERSTATE COLLECTIONS" filed so lost their card).
  // Those catch-alls do not exclude; automotive, childcare, education, insurance, postage and storage do
  // (they say what the payee is), as do utilities, waste, shopping, transport, tolls and entertainment.
  collectorCategoryPrefixes: [
    "LOAN_PAYMENTS",
    "BANK_FEES",
    "GENERAL_SERVICES_OTHER_GENERAL_SERVICES",
    "GENERAL_SERVICES_CONSULTING_AND_LEGAL",
    "GENERAL_SERVICES_ACCOUNTING_AND_FINANCIAL_PLANNING",
  ] as readonly string[],
  // A match on words only is a guess about the payee: never urgent, and this sure at most.
  collectorWordsOnlyPercent: 40,
  // Public Service Loan Forgiveness: a public-service employer, and the number of payments. DFAS
  // pays the whole US military ("DFAS-CLEVELAND MIL PAY"; debugger 11-06). A school district's
  // payroll is written short: "SPRINGFIELD SCH DIST", "HOUSTON ISD", "DAYTON BD OF ED".
  // Qualifying employers are government bodies (federal, state, local, tribal) and 501(c)(3)
  // non-profits (studentaid.gov/manage-loans/forgiveness-cancellation/public-service; page not
  // reachable when this was written, Dec 1 2026, so the rule is as the builder knew it). A name can
  // show a government body, not a 501(c)(3): "public radio" is left out, and the card stays a
  // hedged "may". "public" alone is not enough ("PUBLIC STORAGE", "PUBLIC AFFAIRS", "PUBLIC RELATIONS", "PUBLIC ASSISTANCE", "PUBLIC HOUSE"); a public office is.
  publicEmployer:
    /\b(?:school|schools|sch|district|isd|bd of ed|board of ed(?:ucation)?|county|city of|state of|library|university|college|hospitals?|health system|department|dept|u\.?s\.? (?:army|navy|air force)|public (?:schools?|librar(?:y|ies)|works|health|safety|services?|utilities|housing|defenders?|transit|transportation|advocates?|attorneys?|prosecutors?|administrators?|guardians?|counsel|authority)|dfas|mil pay)\b/i,
  pslfPayments: 120,
  // Money sent through a payment app that might be a loan to family or friends: this much or more.
  familyLoanMinCents: 20_000,
  paymentApp: /\b(?:venmo|zelle|cash ?app|paypal)\b/i,
} as const;

// How a payment reads against the collection words: "named" (a known agency), "words" (the name reads
// like a collector and the line's category does not say otherwise), or null. `pfc` is the line's
// own category, when it has one.
export function collectorKind(description: string, pfc: string | null): "named" | "words" | null {
  const D = DEBT_DETECTOR_RATES;
  if (D.collectorNamed.test(description)) return "named";
  if (!D.collectorPayee.test(description) || D.notCollectorPayee.test(description)) return null;
  const filed = pfc === null || D.collectorCategoryPrefixes.some((p) => pfc.startsWith(p));
  return filed ? "words" : null;
}
