import { describe, expect, it } from "vitest";
import { DETECTORS } from "@/detectors";
import { buildProfile } from "@/profile/build";
import { account, built, line, monthly, paychecks } from "@/traps/__fixtures__/built";
import { COVER_FIRES, COVER_SILENT } from "@/traps/__fixtures__/private-cover-lines";

// Walker 12-01 on 20a850350, item 1 (matching fix 3): "Compare your cover with work's" rests on a RECURRING
// premium for health or life cover for a PERSON. Not a pet, not a pharmacy or a doctor's office, not a car
// park or a stadium named after an insurer, in every branch (the insurance-category one too).

const employerBenefits = DETECTORS.find(
  (d) => d.capability === "insurance" && d.topic === "employer_benefits",
)!;
const CHECK = account("chk", "checking", 500_000);

const cardFor = (rows: ReturnType<typeof monthly>) => {
  const data = built("worker", "salaried with the lines", () => ({
    accounts: [CHECK],
    transactions: [...paychecks("chk", 400_000), ...rows],
  })).data();
  return employerBenefits.detect({ profile: buildProfile(data), data, advice: false });
};

describe("private cover card: a monthly premium for a person", () => {
  for (const [description, pfc] of COVER_FIRES) {
    it(`fires for ${description} (${pfc ?? "no category"})`, () => {
      const card = cardFor(monthly("chk", 8, 30_000, description, pfc, 4));
      expect(card?.short).toBe("You pay $3,600.00 a year for private cover.");
    });
  }
});

describe("private cover card: not cover for a person, or not a premium", () => {
  for (const [description, pfc] of COVER_SILENT) {
    it(`stays silent for ${description} (${pfc ?? "no category"}), monthly`, () => {
      expect(cardFor(monthly("chk", 8, 30_000, description, pfc, 4))).toBeNull();
    });
  }

  it("never makes the card from one visit or one charge, whatever the insurer's name", () => {
    for (const [description, pfc] of COVER_FIRES) {
      expect(cardFor([line("chk", 4, 30_000, description, pfc)]), description).toBeNull();
    }
  });

  it("makes the card from a year of monthly premiums, at their twelve months' sum", () => {
    const year = monthly("chk", 18, -400_000, "ACME CORP PAYROLL", "INCOME_SALARY", 2);
    expect(cardFor([...year, ...monthly("chk", 13, 30_000, "AETNA", null, 4)])?.short).toBe(
      "You pay $3,600.00 a year for private cover.",
    );
  });

  it("never makes the card from visits that do not recur (three months apart, uneven sums)", () => {
    for (const description of ["KAISER PERMANENTE", "AETNA", "CIGNA", "HUMANA", "METLIFE"]) {
      const visits = [
        line("chk", 4, 4_000, description, null),
        line("chk", 95, 15_500, description, null),
        line("chk", 200, 2_300, description, null),
      ];
      expect(cardFor(visits), description).toBeNull();
    }
  });

  it("counts only the premium when a person pays both a premium and a pharmacy at one insurer", () => {
    const card = cardFor([
      ...monthly("chk", 8, 30_000, "KAISER PERMANENTE", null, 4),
      ...monthly("chk", 8, 4_000, "KAISER PERMANENTE PHARMACY", null, 6),
    ]);
    expect(card?.short).toBe("You pay $3,600.00 a year for private cover.");
  });

  it("is silent when a care category says it is care, even at a named insurer", () => {
    for (const pfc of [
      "MEDICAL_PRIMARY_CARE",
      "MEDICAL_DENTAL_CARE",
      "MEDICAL_PHARMACIES_AND_SUPPLEMENTS",
    ]) {
      expect(cardFor(monthly("chk", 8, 30_000, "KAISER PERMANENTE", pfc, 4)), pfc).toBeNull();
    }
  });
});
