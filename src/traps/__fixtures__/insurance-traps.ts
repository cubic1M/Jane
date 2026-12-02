import { DETECTOR_RATES as R } from "@/config/detectors";
import { FSA_WARN_DAYS, FSA_WARN_MIN_CENTS } from "@/config/insurance";
import { addDays } from "@/lib/dates";
import { SAMPLE_TODAY } from "@/profile/sample";
import { type Have, account, built, line, monthly, paychecks } from "./built";
import type { DetectorPerson } from "./people-kit";

// Gate 1, round 2b: people for the insurance cards that read premiums, repairs, a health plan or a
// policy document. Lines come from src/config, so a changed threshold moves the person.

type MadeSet = { fires?: readonly DetectorPerson[]; silent?: readonly DetectorPerson[] };

const CHECK = account("chk", "checking", 500_000);
const INS = "GENERAL_SERVICES_INSURANCE";
const GAS = "TRANSPORTATION_GAS";

const driver = (rows: Have["transactions"] = []): Have => ({
  accounts: [CHECK],
  transactions: [...monthly("chk", 4, 4_500, "SHELL OIL 5741", GAS, 3), ...(rows ?? [])],
});
const onCover = (rows: Have["transactions"]): Have => ({
  accounts: [CHECK],
  transactions: [...monthly("chk", 8, 12_000, "GEICO AUTO", INS, 4), ...(rows ?? [])],
});

const PLAN = {
  label: "Acme PPO",
  deductibleCents: 150_000,
  outOfPocketMaxCents: 450_000,
  coinsurance: 20,
};
const dental = (cents: number) => line("chk", 30, cents, "BAY DENTAL GROUP", "MEDICAL_DENTAL_CARE");
const care = (cents: number) => line("chk", 30, cents, "VALLEY MEDICAL", "MEDICAL_PRIMARY_CARE");
const health = (rows: Have["transactions"], more: Partial<Have> = {}): Have => ({
  accounts: [CHECK],
  transactions: rows,
  healthPlan: PLAN,
  fsaElectionCents: 240_000,
  ...more,
});

const premiumsOf = (text: string, cents = 15_000, n = 8) => monthly("chk", n, cents, text, INS, 4);

const RAW: Readonly<Record<string, MadeSet>> = {
  "insurance:auto_insurance": {
    fires: [
      built("A driver with no cover seen", "four fuel stops across four months, no premium", () =>
        driver(),
      ),
      built("Tolls, a car wash and an oil change", "other signs of a car, no premium", () =>
        driver([
          line("chk", 20, 1_200, "FASTRAK TOLL", "TRANSPORTATION_TOLLS"),
          line("chk", 50, 1_800, "CAR WASH", "GENERAL_SERVICES_AUTOMOTIVE"),
        ]),
      ),
    ],
    silent: [
      built("A driver who pays GEICO", "fuel stops and a premium in the charges", () => ({
        ...onCover(undefined),
        transactions: [...driver().transactions!, ...onCover(undefined).transactions!],
      })),
      built("Two fuel stops", "under the signs of a car it needs", () => ({
        accounts: [CHECK],
        transactions: monthly("chk", R.autoCoverMinCarSigns - 1, 4_500, "SHELL OIL 5741", GAS, 3),
      })),
      built("A car loan's payments", "the lender requires cover that Jane cannot see", () =>
        driver(monthly("chk", 6, 45_000, "TOYOTA FINANCIAL PMT", "LOAN_PAYMENTS_CAR_PAYMENT", 4)),
      ),
      built("A car loan account", "a loan on the car, so cover exists", () => ({
        ...driver(),
        accounts: [CHECK, account("car", "auto", 1_800_000)],
      })),
    ],
  },
  "insurance:card_cover": {
    fires: [
      built("Asurion and a Sapphire card", "a protection plan on a card that covers it", () => ({
        accounts: [CHECK],
        transactions: [
          ...monthly("chk", 6, 1_500, "ASURION PROTECTION", null, 5),
          line("chk", 40, 9_500, "CHASE SAPPHIRE ANNUAL FEE"),
        ],
      })),
      built("AppleCare and a Platinum card", "a device plan on a premium card", () => ({
        accounts: [CHECK],
        transactions: [
          line("chk", 60, 19_900, "APPLECARE PLUS"),
          line("chk", 40, 69_500, "AMEX PLATINUM ANNUAL FEE"),
        ],
      })),
    ],
    silent: [
      built("A protection plan and no premium card", "nothing a card would cover it with", () => ({
        accounts: [CHECK],
        transactions: monthly("chk", 6, 1_500, "ASURION PROTECTION", null, 5),
      })),
      built("A premium card and no protection plan", "nothing to cancel", () => ({
        accounts: [CHECK],
        transactions: [line("chk", 40, 9_500, "CHASE SAPPHIRE ANNUAL FEE")],
      })),
      built("A protection plan refunded", "money in, not paid", () => ({
        accounts: [CHECK],
        transactions: [
          line("chk", 60, -19_900, "APPLECARE PLUS"),
          line("chk", 40, 9_500, "CHASE SAPPHIRE ANNUAL FEE"),
        ],
      })),
      built("A protection plan paid two years ago", "nothing paid in the last year", () => ({
        accounts: [CHECK],
        transactions: [
          line("chk", 800, 19_900, "APPLECARE PLUS"),
          line("chk", 40, 9_500, "CHASE SAPPHIRE ANNUAL FEE"),
        ],
      })),
    ],
  },
  "insurance:cover_change": {
    fires: [
      built("A U-Haul three weeks ago", "a move, and a policy that may not know", () =>
        onCover([line("chk", 21, 24_000, "U-HAUL MOVING", null)]),
      ),
      built(
        "A car bought on the last day of the window",
        "exactly the days the card looks back",
        () => onCover([line("chk", R.coverChangeWindowDays, 1_500_000, "CARMAX 0921", null)]),
      ),
    ],
    silent: [
      built("A move a day past the window", "one day too old", () =>
        onCover([line("chk", R.coverChangeWindowDays + 1, 24_000, "U-HAUL MOVING", null)]),
      ),
      built("A move and no cover charges", "no policy to tell", () => ({
        accounts: [CHECK],
        transactions: [line("chk", 21, 24_000, "U-HAUL MOVING", null)],
      })),
      built("A moving deposit refunded", "money in, not a move paid", () =>
        onCover([line("chk", 21, -24_000, "U-HAUL MOVING", null)]),
      ),
    ],
  },
  "insurance:insurance_negotiation": {
    fires: [
      built("GEICO went from $120 to $150", "the last premium well above the earlier ones", () => ({
        accounts: [CHECK],
        transactions: [
          ...premiumsOf("GEICO AUTO", 12_000, 5),
          line("chk", 1, 15_000, "GEICO AUTO", INS),
        ],
      })),
      built("State Farm Home up by a fifth", "a rise past the line on a home policy", () => ({
        accounts: [CHECK],
        transactions: [
          ...premiumsOf("STATE FARM HOME", 20_000, 4),
          line("chk", 1, 24_000, "STATE FARM HOME", INS),
        ],
      })),
    ],
    silent: [
      built("A premium a cent under the line", "one cent below the rise it reads", () => ({
        accounts: [CHECK],
        transactions: [
          ...premiumsOf("GEICO AUTO", 10_000, 5),
          line("chk", 1, Math.ceil(10_000 * (1 + R.negotiationMinRise)) - 1, "GEICO AUTO", INS),
        ],
      })),
      built("Two charges only", "too few to see a rise", () => ({
        accounts: [CHECK],
        transactions: [
          ...premiumsOf("GEICO AUTO", 12_000, R.negotiationMinCharges - 2),
          line("chk", 1, 15_000, "GEICO AUTO", INS),
        ],
      })),
      built("A premium that fell", "cheaper, not dearer", () => ({
        accounts: [CHECK],
        transactions: [
          ...premiumsOf("GEICO AUTO", 15_000, 5),
          line("chk", 1, 12_000, "GEICO AUTO", INS),
        ],
      })),
    ],
  },
  "insurance:employer_benefits": {
    fires: [
      built(
        "A salaried worker with a term life policy",
        "pays private life cover while employed",
        () => ({
          accounts: [CHECK],
          transactions: [...paychecks("chk", 400_000), ...premiumsOf("TERM LIFE ASSURANCE", 6_000)],
        }),
      ),
      built(
        "Health insurance with no category",
        "named in words only, no insurance category",
        () => ({
          accounts: [CHECK],
          transactions: [
            ...paychecks("chk", 400_000),
            ...monthly("chk", 8, 45_000, "ACME HEALTHCARE INSURANCE", null, 4),
          ],
        }),
      ),
      built("Health care insurance, slash-separated", "named in words only, with a slash", () => ({
        accounts: [CHECK],
        transactions: [
          ...paychecks("chk", 400_000),
          ...monthly("chk", 8, 45_000, "ACME HEALTHCARE/INSURANCE", null, 4),
        ],
      })),
      built("A salaried worker on a marketplace plan", "buys a health plan while employed", () => ({
        accounts: [CHECK],
        transactions: [...paychecks("chk", 400_000), ...premiumsOf("BLUE CROSS PREMIUM", 45_000)],
      })),
      // Matching fix 4 (walker 12-02 on 53af98e): premiums paid once or twice a year, and dental and vision plans.
      built(
        "A life premium paid once a year",
        "a year of history, one yearly premium: it is the year's cost",
        () => ({
          accounts: [CHECK],
          transactions: [
            line("chk", 364, 5_000, "SAFEWAY", "FOOD_AND_DRINK_GROCERIES"),
            ...paychecks("chk", 400_000),
            line("chk", 200, 120_000, "NORTHWESTERN MUTUAL LIFE INSURANCE", INS),
          ],
        }),
      ),
      built(
        "A health premium paid twice a year",
        "two charges six months apart, a year of history",
        () => ({
          accounts: [CHECK],
          transactions: [
            line("chk", 364, 5_000, "SAFEWAY", "FOOD_AND_DRINK_GROCERIES"),
            ...paychecks("chk", 400_000),
            line("chk", 330, 60_000, "AETNA HEALTH PLAN", INS),
            line("chk", 148, 60_000, "AETNA HEALTH PLAN", INS),
          ],
        }),
      ),
      built(
        "A dental plan paid monthly",
        "a dental insurer's premium is cover for a person",
        () => ({
          accounts: [CHECK],
          transactions: [
            ...paychecks("chk", 400_000),
            ...premiumsOf("DELTA DENTAL INSURANCE", 4_500),
          ],
        }),
      ),
      built("A vision plan paid monthly", "VSP's premium, which a bank files as eye care", () => ({
        accounts: [CHECK],
        transactions: [
          ...paychecks("chk", 400_000),
          ...monthly("chk", 8, 1_500, "VSP VISION CARE", "MEDICAL_EYE_CARE", 4),
        ],
      })),
      // Insurers whose names do not say insurance, on a line with no insurance category.
      ...[
        "METLIFE",
        "NEW YORK LIFE",
        "NORTHWESTERN MUTUAL LIFE",
        "KAISER PERMANENTE",
        "UNITED HEALTHCARE",
        "AETNA",
        "CIGNA",
        "HUMANA",
        "ANTHEM BLUE CROSS",
        "GUARDIAN LIFE",
        "LINCOLN FINANCIAL",
        "PRUDENTIAL FINANCIAL",
        "HEALTH PLAN PMT",
        "PACIFIC LIFE",
        "ACME HEALTH CARE INSURANCE",
        "KAISER FOUNDATION HEALTH PLAN",
        "SUN LIFE FINANCIAL",
        "SUN LIFE FINANCIAL PAYMENT CENTER",
        "ACME LIFE MUTUAL",
      ].map((n) =>
        built(
          `A salaried worker paying ${n}`,
          "a known insurer or life/health beside a cover word",
          () => ({
            accounts: [CHECK],
            transactions: [...paychecks("chk", 400_000), ...monthly("chk", 8, 30_000, n, null, 4)],
          }),
        ),
      ),
    ],
    silent: [
      ...[
        "LIFE TIME FITNESS",
        "LIFE STORAGE",
        "HEALTHY PLANET",
        "WHOLE HEALTH YOGA",
        "PRUDENTIAL CENTER PARKING",
        "ANTHEM THEATRE",
        "METLIFE STADIUM",
        "LINCOLN FINANCIAL FIELD PARKING",
        "METLIFE-STADIUM PARKING",
        "MET LIFE STADIUM",
      ].map((n) =>
        built(`A salaried worker paying ${n}`, "a gym, shop or venue, not private cover", () => ({
          accounts: [CHECK],
          transactions: [...paychecks("chk", 400_000), ...monthly("chk", 8, 30_000, n, null, 4)],
        })),
      ),
      ...["KAISER FOUNDATION HOSPITALS", "KAISER PERMANENTE", "AETNA DENTAL GROUP"].map((n) =>
        built(
          `A salaried worker's care bill at ${n}`,
          "a doctor's bill is care, not a premium",
          () => ({
            accounts: [CHECK],
            transactions: [
              ...paychecks("chk", 400_000),
              ...monthly("chk", 8, 30_000, n, "MEDICAL_PRIMARY_CARE", 4),
            ],
          }),
        ),
      ),
      // Matching fix 4: cover for a car, a home or a pet is not cover for a person, whoever the insurer is.
      ...[
        ["METLIFE AUTO", INS],
        ["METLIFE HOME", INS],
        ["METLIFE AUTO & HOME", null],
        ["PETFIRST HEALTHCARE", INS],
        ["PETFIRST HEALTHCARE", null],
      ].map(([n, pfc]) =>
        built(
          `A salaried worker paying ${n} (${pfc ?? "no category"})`,
          "cover for a car, a home or a pet, not for a person",
          () => ({
            accounts: [CHECK],
            transactions: [...paychecks("chk", 400_000), ...monthly("chk", 8, 9_000, n!, pfc, 4)],
          }),
        ),
      ),
      built(
        "A $30 copay at Kaiser with a year of history",
        "one small charge is a visit, not a premium",
        () => ({
          accounts: [CHECK],
          transactions: [
            line("chk", 364, 5_000, "SAFEWAY", "FOOD_AND_DRINK_GROCERIES"),
            ...paychecks("chk", 400_000),
            line("chk", 200, 3_000, "KAISER PERMANENTE", INS),
          ],
        }),
      ),
      built("Two Kaiser bills a month apart", "two charges close together are visits", () => ({
        accounts: [CHECK],
        transactions: [
          line("chk", 364, 5_000, "SAFEWAY", "FOOD_AND_DRINK_GROCERIES"),
          ...paychecks("chk", 400_000),
          line("chk", 200, 120_000, "KAISER PERMANENTE", INS),
          line("chk", 170, 120_000, "KAISER PERMANENTE", INS),
        ],
      })),
      built("Visits to a dentist", "a dentist's bills are care, not a plan", () => ({
        accounts: [CHECK],
        transactions: [
          ...paychecks("chk", 400_000),
          ...monthly("chk", 8, 9_000, "BRIGHT SMILE DENTAL", "MEDICAL_DENTAL_CARE", 4),
        ],
      })),
      built("A gym called Life Inspired", "life and ins-, a fitness club", () => ({
        accounts: [CHECK],
        transactions: [
          ...paychecks("chk", 400_000),
          ...monthly("chk", 8, 9_900, "LIFE INSPIRED FITNESS", "GENERAL_SERVICES_FITNESS", 4),
        ],
      })),
      built("A freelancer with the same premium", "no employer to compare with", () => ({
        accounts: [CHECK],
        transactions: [
          ...monthly("chk", 8, -300_000, "STRIPE PAYOUT", "INCOME_CONTRACTOR", 4),
          ...premiumsOf("BLUE CROSS PREMIUM", 45_000),
        ],
      })),
      built("A salaried worker with no private cover", "nothing paid for cover", () => ({
        accounts: [CHECK],
        transactions: paychecks("chk", 400_000),
      })),
      built("A gym named Life Time", "the word life, a fitness club", () => ({
        accounts: [CHECK],
        transactions: [
          ...paychecks("chk", 400_000),
          ...monthly("chk", 8, 17_900, "LIFE TIME FITNESS", "GENERAL_SERVICES_FITNESS", 4),
        ],
      })),
      built("A health food shop", "the word health in a shop's name", () => ({
        accounts: [CHECK],
        transactions: [
          ...paychecks("chk", 400_000),
          ...monthly("chk", 8, 4_300, "HEALTH FOOD EMPORIUM", "FOOD_AND_DRINK_GROCERIES", 4),
        ],
      })),
    ],
  },
  "insurance:policy_documents": {
    fires: [
      built("One policy document waiting", "an upload not yet confirmed, premiums paid", () => ({
        accounts: [CHECK],
        transactions: premiumsOf("GEICO AUTO", 12_000),
        unreadPolicyDocuments: 1,
      })),
      built("Two documents waiting", "two uploads not yet confirmed", () => ({
        accounts: [CHECK],
        transactions: premiumsOf("STATE FARM HOME", 20_000),
        unreadPolicyDocuments: 2,
      })),
    ],
    silent: [
      built("Nothing waiting", "every document already confirmed", () => ({
        accounts: [CHECK],
        transactions: premiumsOf("GEICO AUTO", 12_000),
        unreadPolicyDocuments: 0,
      })),
      built("A document and no premiums", "nothing paid to compare", () => ({
        accounts: [CHECK],
        transactions: [],
        unreadPolicyDocuments: 1,
      })),
      built("A document and a refunded premium", "money in, no premium paid", () => ({
        accounts: [CHECK],
        transactions: [line("chk", 20, -12_000, "GEICO AUTO", INS)],
        unreadPolicyDocuments: 1,
      })),
    ],
  },
  "insurance:fsa_deadline": {
    fires: [
      built("An FSA with all of it left", "$2,400 set aside, no care spent, 75 days to go", () =>
        health([]),
      ),
      built("An FSA with a little spent", "dental care of $400, most of it left", () =>
        health([dental(40_000)]),
      ),
      built("An FSA with exactly the warn amount left", "the line itself", () =>
        health([dental(240_000 - FSA_WARN_MIN_CENTS)]),
      ),
    ],
    silent: [
      built("An FSA a cent under the warn amount", "one cent below what is worth saying", () =>
        health([dental(240_000 - FSA_WARN_MIN_CENTS + 1)]),
      ),
      built("An FSA spent in full", "nothing left to lose", () => health([dental(240_000)])),
      built("No FSA election", "no money set aside", () => health([], { fsaElectionCents: null })),
      built("An FSA with a day too many to go", "one day outside the warning window", () =>
        health([], { today: addDays(`${SAMPLE_TODAY.slice(0, 4)}-12-31`, -(FSA_WARN_DAYS + 1)) }),
      ),
    ],
  },
  "insurance:deductible_met": {
    fires: [
      built("A deductible met by one bill", "$1,500 of care, in October", () =>
        health([care(PLAN.deductibleCents)]),
      ),
      built("A deductible met by two bills", "two bills adding to the deductible", () =>
        health([care(100_000), line("chk", 20, 60_000, "VALLEY MEDICAL", "MEDICAL_PRIMARY_CARE")]),
      ),
    ],
    silent: [
      built("A cent short of the deductible", "one cent left to pay", () =>
        health([care(PLAN.deductibleCents - 1)]),
      ),
      built("A deductible met in September", "the month before the card looks", () =>
        health([care(PLAN.deductibleCents)], {
          today: `${SAMPLE_TODAY.slice(0, 4)}-${String(R.deductibleMetFromMonth - 1).padStart(2, "0")}-28`,
        }),
      ),
      built("No health plan on file", "no deductible known", () =>
        health([care(PLAN.deductibleCents)], { healthPlan: null }),
      ),
    ],
  },
};

// An FSA with nothing spent is a card whatever the charges: removing them changes nothing.
export const MADE_INSURANCE: Readonly<Record<string, MadeSet>> = {
  ...RAW,
  "insurance:fsa_deadline": {
    ...RAW["insurance:fsa_deadline"],
    fires: RAW["insurance:fsa_deadline"]!.fires!.map((p) => ({ ...p, skips: ["remove" as const] })),
  },
};
