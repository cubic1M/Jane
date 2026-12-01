import { describe, expect, it } from "vitest";
import {
  PRIVATE_COVER_INSURERS,
  PRIVATE_COVER_VENUE,
  PRIVATE_COVER_WORDS,
} from "@/config/insurance";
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

// The widening check: every name the line at 192ff5a did not count (a private-plan word AND life or
// health in the name, with no insurance category) and this one does must be on this list, each on
// purpose, so a new false card fails here. The venue and shop names must stay out.
describe("private cover widening check", () => {
  const OLD = (n: string) =>
    /LIFE|TERM|HEALTHCARE|MARKETPLACE|BLUE CROSS|AETNA|INDIVIDUAL PLAN/i.test(n) &&
    /LIFE|HEALTH/i.test(n);
  const NEW = (n: string) =>
    (PRIVATE_COVER_INSURERS.test(n) && !PRIVATE_COVER_VENUE.test(n)) || PRIVATE_COVER_WORDS.test(n);
  const MUST_FIRE = [
    "AETNA",
    "CIGNA",
    "HUMANA",
    "KAISER PERMANENTE",
    "KAISER FOUNDATION HEALTH PLAN",
    "BLUE CROSS",
    "ANTHEM BLUE CROSS",
    "LINCOLN FINANCIAL",
    "PRUDENTIAL FINANCIAL",
    "MASSMUTUAL",
    "TRANSAMERICA",
    "HEALTH PLAN PMT",
    "ACME HEALTH CARE INSURANCE",
  ];
  const PROBES = [
    ...MUST_FIRE,
    "METLIFE",
    "SUN LIFE FINANCIAL",
    "LIFE TIME FITNESS",
    "LIFE STORAGE",
    "HEALTHY PLANET",
    "WHOLE HEALTH YOGA",
    "METLIFE-STADIUM PARKING",
    "MET LIFE STADIUM",
    "LINCOLN FINANCIAL FIELD PARKING",
    "ANTHEM THEATRE",
    "PRUDENTIAL CENTER PARKING",
    "BLUE CROSS PARKING",
    "CIGNA PARKING",
    "HUMANA FIELD",
    "AETNA PARK STADIUM TICKETS",
    "KAISER AUTO BODY",
    "GUARDIAN SELF STORAGE",
    "PACIFIC LIFE FITNESS",
  ];
  it("catches no name the old line missed except the listed insurers", () => {
    const gained = PROBES.filter((n) => !OLD(n) && NEW(n) && !MUST_FIRE.includes(n));
    expect(gained).toEqual([]);
    for (const n of MUST_FIRE) expect(NEW(n), n).toBe(true);
  });
});
