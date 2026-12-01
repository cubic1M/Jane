import { describe, expect, it } from "vitest";
import { PRIVATE_COVER_INSURERS, PRIVATE_COVER_WORDS } from "@/config/insurance";
import { narrowingLosses } from "./narrowing-check";

// The narrowing check for the private cover pattern: the old test was /LIFE|HEALTH/i, which
// caught a gym called Life Time. Every real life or health insurer it caught must still count.
const NAMES = [
  "METLIFE",
  "NEW YORK LIFE",
  "NORTHWESTERN MUTUAL LIFE",
  "KAISER PERMANENTE",
  "UNITED HEALTHCARE",
  "BLUE CROSS",
  "AETNA",
  "CIGNA",
  "HUMANA",
  "ANTHEM BLUE CROSS",
  "GUARDIAN LIFE",
  "LINCOLN FINANCIAL",
  "PRUDENTIAL FINANCIAL",
  "TERM LIFE ASSURANCE",
  "ACME HEALTHCARE/INSURANCE",
  "LIFE INS PREMIUM",
  "HEALTH PLAN PMT",
  "PACIFIC LIFE",
  "SUN LIFE FINANCIAL",
  "ACME HEALTH CARE INSURANCE",
  "KAISER FOUNDATION HEALTH PLAN",
  "LIFE INSURANCE CO",
  "LIFE TIME FITNESS",
  "LIFE STORAGE",
  "HEALTH FOOD EMPORIUM",
  "LIFE INSPIRED FITNESS",
  "HEALTHY PLANET",
  "WHOLE HEALTH YOGA",
];
const LOST: Record<string, string> = {
  "LIFE TIME FITNESS": "a gym",
  "LIFE STORAGE": "a storage company",
  "HEALTH FOOD EMPORIUM": "a food shop",
  "LIFE INSPIRED FITNESS": "a gym",
  "HEALTHY PLANET": "a shop",
  "WHOLE HEALTH YOGA": "a yoga studio",
};
const counts = (n: string) => PRIVATE_COVER_WORDS.test(n) || PRIVATE_COVER_INSURERS.test(n);

describe("private cover narrowing check", () => {
  it("loses no insurer the old pattern caught, only the listed gyms and shops", () => {
    const next = new RegExp(`${PRIVATE_COVER_WORDS.source}|${PRIVATE_COVER_INSURERS.source}`, "i");
    expect(narrowingLosses(/LIFE|HEALTH/i, next, NAMES, LOST)).toEqual([]);
  });
  it("counts exactly the insurers and not the gyms", () => {
    for (const n of NAMES) expect(counts(n), n).toBe(!(n in LOST));
  });
});
