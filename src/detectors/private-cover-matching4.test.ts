import { describe, expect, it, vi } from "vitest";
import { PRIVATE_COVER_WORDS, PRIVATE_PLAN_WORDS, isPrivateCoverLine } from "@/config/insurance";
import { DETECTORS } from "@/detectors";
import { addDays } from "@/detection/units";
import { buildProfile } from "@/profile/build";
import { account, built, line, monthly, paychecks } from "@/traps/__fixtures__/built";
import { COVER_FIRES, COVER_SILENT } from "@/traps/__fixtures__/private-cover-lines";
import { FIRE_4, INS, SILENT_4 } from "@/traps/__fixtures__/private-cover-lines-4";
import { narrowingLosses, wideningGains } from "@/traps/narrowing-check";

// Matching fix 4 (walker 12-02 on 53af98e): "Compare your cover with work's" also rests on premiums paid once
// or twice a year and on dental and vision premiums, and never on cover for a car, a home or a pet.

const employerBenefits = DETECTORS.find(
  (d) => d.capability === "insurance" && d.topic === "employer_benefits",
)!;
const CHECK = account("chk", "checking", 500_000);

type Row = ReturnType<typeof line>;
const cardFor = (rows: Row[], today?: string) => {
  const data = built("worker", "salaried with the lines", () => ({
    accounts: [CHECK],
    // A year of history (the first line is 364 days back), so a year's premiums can be read as a year.
    transactions: [
      line("chk", 364, 5_000, "SAFEWAY", "FOOD_AND_DRINK_GROCERIES"),
      ...monthly("chk", 12, -400_000, "ACME CORP PAYROLL", "INCOME_SALARY", 2),
      ...rows,
    ].sort((a, b) => a.date.localeCompare(b.date)),
  })).data();
  if (today) data.today = today;
  return employerBenefits.detect({ profile: buildProfile(data), data, advice: false });
};
const monthlyCard = (description: string, pfc: string | null) =>
  cardFor(monthly("chk", 12, 30_000, description, pfc, 4));

describe("the reading of a line, against the one live at 53af98e", () => {
  // The reading before this change, kept here word for word (config/insurance.ts at 53af98e).
  const LIFE =
    "new york life|ny life|northwestern mutual|guardian life|pacific life|prudential (?:financial|ins|life|premium|prem)";
  const HEALTH =
    "aetna|cigna|humana|oscar health|anthem (?:blue|bc|ins|health|premium)|blue cross|blue shield|bcbs";
  const UNREAD =
    "metlife|met life|united ?health(?:care)?|uhc|kaiser (?:permanente|foundation health plan|health plan)|lincoln (?:financial|national)|massmutual|mass mutual|transamerica|sun life";
  const INSURERS_53 = new RegExp(`\\b(?:${[LIFE, HEALTH, UNREAD].join("|")})\\b`, "i");
  const NOT_PERSON_53 =
    /\b(?:pets?|vets?|veterinar(?:y|ian)|animal|dogs?|cats?|canine|feline|paws|trupanion|figo|petplan|petco|petsmart|banfield|pharmacy|pharmacies|rx|clinics?|hospitals?|labs?|laborator(?:y|ies)|dental|dentists?|dentistry|orthodont\w*|vision|optical|optometr\w*|eye care|urgent care|physicians?|doctors?|imaging|radiology|therapy|therapist|pediatric\w*|dermatolog\w*|medical (?:offices?|centers?|centres?|groups?|clinics?|associates|practice|billing|building|plaza)|stadium|field|arena|theat(?:er|re)|parking|garage|tickets?|ballpark|dome|auditorium|amphitheat(?:er|re)|fitness|gym|storage|yoga|athletic|athletics)\b/i;
  const LIVE = (key: string): boolean => {
    const [description, pfc] = key.split(" | ") as [string, string];
    if (pfc?.startsWith("MEDICAL_") || NOT_PERSON_53.test(description)) return false;
    if (pfc === INS && PRIVATE_PLAN_WORDS.test(description)) return true;
    return INSURERS_53.test(description) || PRIVATE_COVER_WORDS.test(description);
  };
  const NEW = (key: string): boolean => {
    const [description, pfc] = key.split(" | ") as [string, string];
    return isPrivateCoverLine(description, pfc === "none" ? null : pfc);
  };
  const KEYS = [
    ...FIRE_4.flatMap((d) => [`${d} | none`, `${d} | ${INS}`]),
    ...SILENT_4.flatMap((d) => [`${d} | none`, `${d} | ${INS}`]),
    ...[...COVER_FIRES, ...COVER_SILENT].map(([d, p]) => `${d} | ${p ?? "none"}`),
  ];
  // The change, by class: a car, home or pet line is out; a dental or vision plan is in.
  const reasonOf = (key: string, was: boolean): string | null => {
    const d = key.split(" | ")[0]!;
    if (
      was &&
      /\b(?:auto|home|homeowners?|renters?|car|motorcycle|flood|pet|petfirst|petassure|aspca)\b/i.test(
        d,
      )
    )
      return "cover for a car, a home or a pet, not a person";
    if (
      !was &&
      /\b(?:dental|vision)\b|\bvsp\b|\bdavis\b|\beyemed\b|\bdentegra\b|\bprudential\b/i.test(d)
    )
      return "a dental or vision plan's premium";
    return null;
  };
  const allowed = (was: boolean) =>
    Object.fromEntries(
      KEYS.flatMap((k) => {
        const r = reasonOf(k, was);
        return r && LIVE(k) === was && NEW(k) !== was ? [[k, r]] : [];
      }),
    );

  it("loses only car, home and pet lines", () => {
    expect(narrowingLosses(LIVE, NEW, KEYS, allowed(true))).toEqual([]);
  });
  it("gains only dental and vision plans", () => {
    expect(wideningGains(LIVE, NEW, KEYS, allowed(false))).toEqual([]);
  });
  it("lists how many lines moved", () => {
    expect(Object.keys(allowed(true)).length).toBeGreaterThanOrEqual(20);
    expect(Object.keys(allowed(false)).length).toBeGreaterThanOrEqual(20);
  });
});

describe("a monthly premium for a person: the card fires, with or without the insurance category", () => {
  for (const description of FIRE_4) {
    for (const pfc of [null, INS]) {
      it(`${description} (${pfc ?? "no category"})`, () => {
        expect(isPrivateCoverLine(description, pfc), "the line").toBe(true);
        expect(monthlyCard(description, pfc)?.short).toBe(
          "You pay $3,600.00 a year for private cover.",
        );
      });
    }
  }
});

describe("cover for a car, a home or a pet, a visit, a pharmacy, a car park or a gym: silent", () => {
  for (const description of SILENT_4) {
    for (const pfc of [null, INS]) {
      it(`${description} (${pfc ?? "no category"})`, () => {
        expect(isPrivateCoverLine(description, pfc), "the line").toBe(false);
        expect(monthlyCard(description, pfc)).toBeNull();
      });
    }
  }
});

describe("a premium paid once or twice a year", () => {
  const NAMES = [
    "NORTHWESTERN MUTUAL LIFE INSURANCE",
    "NEW YORK LIFE INSURANCE",
    "TERM LIFE INSURANCE",
    "METLIFE PREMIUM",
    "AETNA HEALTH PLAN",
    "DELTA DENTAL INSURANCE",
    "VSP VISION CARE",
  ];
  for (const name of NAMES) {
    it(`${name}: once a year, and twice a year (six months apart), fires with the year's total`, () => {
      expect(cardFor([line("chk", 200, 120_000, name, INS)])?.short).toBe(
        "You pay $1,200.00 a year for private cover.",
      );
      expect(
        cardFor([line("chk", 330, 60_000, name, INS), line("chk", 148, 60_000, name, INS)])?.short,
      ).toBe("You pay $1,200.00 a year for private cover.");
    });
  }
  // The worked example (PR body). A salaried worker with a year of history pays $1,200.00 once, 200 days ago, to
  // NEW YORK LIFE INSURANCE. By hand: one charge, at least $50.00, and the line says insurance in its own words, so
  // it is a premium paid once a year; the year's cost is the $1,200.00 seen; an employer usually pays about 50%
  // of a plan (R.employerPlanShare), so the card says the same cover through work can cost up to $600.00 less.
  it("worked by hand: $1,200.00 once a year is $1,200.00 a year, and up to $600.00 less through work", () => {
    const card = cardFor([line("chk", 200, 120_000, "NEW YORK LIFE INSURANCE", INS)])!;
    expect(card.short).toBe("You pay $1,200.00 a year for private cover.");
    expect(card.worthCents).toBe(60_000);
    expect(card.why).toContain("up to $600.00 a year less");
  });
  it("dental plan wording needs no minimum, and a yearly charge never takes a short history's monthly card", () => {
    expect(cardFor([line("chk", 200, 3_000, "DELTA DENTAL INSURANCE", INS)])?.short).toBe(
      "You pay $30.00 a year for private cover.",
    );
    // Four months of history: a monthly premium and one yearly one.
    const short = built("short", "four months", () => ({
      accounts: [CHECK],
      transactions: [
        ...paychecks("chk", 400_000),
        ...monthly("chk", 4, 30_000, "AETNA HEALTH PLAN", INS, 4),
        line("chk", 40, 120_000, "NEW YORK LIFE INSURANCE", INS),
      ],
    })).data();
    expect(
      employerBenefits.detect({ profile: buildProfile(short), data: short, advice: false })?.short,
    ).toBe("You pay $3,600.00 a year for private cover.");
  });
  it("a bare insurer's name under the minimum is a copay, not a premium; its own plan words need no minimum", () => {
    expect(cardFor([line("chk", 200, 3_000, "KAISER PERMANENTE", INS)])).toBeNull();
    expect(cardFor([line("chk", 200, 4_999, "AETNA", null)])).toBeNull();
    expect(cardFor([line("chk", 200, 5_000, "AETNA", INS)])?.short).toBe(
      "You pay $50.00 a year for private cover.",
    );
    expect(cardFor([line("chk", 200, 3_000, "AETNA HEALTH PLAN", INS)])?.short).toBe(
      "You pay $30.00 a year for private cover.",
    );
  });
  it("two charges less than five months apart are visits, not a premium twice a year", () => {
    for (const gap of [1, 7, 30, 90, 149])
      expect(
        cardFor([
          line("chk", 300, 120_000, "KAISER PERMANENTE", INS),
          line("chk", 300 - gap, 120_000, "KAISER PERMANENTE", INS),
        ]),
        `${gap} days apart`,
      ).toBeNull();
    expect(
      cardFor([
        line("chk", 300, 120_000, "KAISER PERMANENTE", INS),
        line("chk", 150, 120_000, "KAISER PERMANENTE", INS),
      ]),
    ).not.toBeNull();
  });
  it("three charges in the year that are not monthly or quarterly are not a premium", () => {
    expect(
      cardFor([
        line("chk", 300, 120_000, "KAISER PERMANENTE", INS),
        line("chk", 200, 120_000, "KAISER PERMANENTE", INS),
        line("chk", 100, 120_000, "KAISER PERMANENTE", INS),
      ]),
    ).toBeNull();
  });
  it("pet, car and home cover paid once a year stay silent", () => {
    for (const name of ["PETFIRST HEALTHCARE", "METLIFE AUTO", "METLIFE HOME", "TRUPANION"])
      expect(cardFor([line("chk", 200, 120_000, name, INS)]), name).toBeNull();
  });
  it("a premium last paid more than a year ago is no premium now", () => {
    expect(cardFor([line("chk", 400, 120_000, "NEW YORK LIFE INSURANCE", INS)])).toBeNull();
  });
});

describe("frozen calendar sweep: the same person reads the same either side of UTC midnight", () => {
  const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => addDays(from, i));
  const SWEEP = [...days("2026-11-28", 37), ...days("2027-02-27", 4), ...days("2028-02-27", 4)];
  const clocks = ["2026-12-31T23:00:00Z", "2027-01-01T03:00:00Z"];
  const answers: Record<string, (string | undefined)[]> = {};
  const premiumOn = (day: string, date: string) => ({
    date,
    amountCents: 120_000,
    description: "NEW YORK LIFE INSURANCE",
    pfc: INS,
    accountId: "chk",
    day,
  });
  for (const clock of clocks) {
    it(`at ${clock} a yearly premium is read from the dates alone`, () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(clock));
      const out: (string | undefined)[] = [];
      for (const day of SWEEP) {
        // Paid 200 days and 565 days before the day: one in the year, one the year before.
        const rows = [addDays(day, -565), addDays(day, -200)].map((d) => premiumOn(day, d));
        const first = {
          date: addDays(day, -364),
          amountCents: 5_000,
          description: "SAFEWAY",
          pfc: "FOOD_AND_DRINK_GROCERIES",
          accountId: "chk",
        };
        const pay = Array.from({ length: 12 }, (_, i) => ({
          date: addDays(day, -(i + 1) * 30),
          amountCents: -400_000,
          description: "ACME CORP PAYROLL",
          pfc: "INCOME_SALARY",
          accountId: "chk",
        }));
        const data = built("worker", "yearly", () => ({
          accounts: [CHECK],
          transactions: [first, ...pay, ...rows].sort((a, b) => a.date.localeCompare(b.date)),
          today: day,
        })).data();
        out.push(
          employerBenefits.detect({ profile: buildProfile(data), data, advice: false })?.short,
        );
      }
      vi.useRealTimers();
      answers[clock] = out;
      for (const short of out) expect(short).toBe("You pay $1,200.00 a year for private cover.");
    });
  }
  it("3 pm and 7 pm agree", () => {
    expect(answers[clocks[0]!]).toEqual(answers[clocks[1]!]);
  });
});

// The paychecks and the line helper are used above; keep the import honest.
void paychecks;
