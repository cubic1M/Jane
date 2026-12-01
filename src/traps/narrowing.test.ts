import { describe, expect, it } from "vitest";
import { DEBT_DETECTOR_RATES as D, collectorKind } from "@/config/detectors-debt";
import { NOT_COLLECTORS, WASTE } from "./__fixtures__/collector-names";
import { narrowingLosses, wideningGains } from "./narrowing-check";

// The patterns as they were before #2479 (the narrowing) and at 192ff5a (live before #2487).
const PRE_2479_COLLECTOR =
  /\b(?:portfolio recovery|midland (?:credit|funding)|encore capital|lvnv|cavalry|asset acceptance|collection|collections|recovery (?:assoc|services)|credit collection)\b/i;
const LIVE_COLLECTOR =
  /\b(?:portfolio recovery|midland (?:credit|funding)|encore capital|lvnv|cavalry|asset acceptance|collections|collection (?:agency|bureau|services?)|recovery (?:assoc|services)|credit collection)\b/i;
const PRE_2479_PUBLIC =
  /\b(?:school|schools|sch|district|isd|bd of ed|board of ed(?:ucation)?|county|city of|state of|library|university|college|hospital|health system|department|dept|u\.?s\.? (?:army|navy|air force)|public|dfas|mil pay)\b/i;
const LIVE_PUBLIC =
  /\b(?:school|schools|sch|district|isd|bd of ed|board of ed(?:ucation)?|county|city of|state of|library|university|college|hospitals?|health system|department|dept|u\.?s\.? (?:army|navy|air force)|public (?:schools?|librar(?:y|ies)|works|health|safety|services?|utilities|housing|defenders?|transit|transportation)|dfas|mil pay)\b/i;

const AGENCIES = [
  "PORTFOLIO RECOVERY ASSOC",
  "MIDLAND CREDIT MGMT",
  "ENCORE CAPITAL GROUP",
  "LVNV FUNDING",
  "CAVALRY SPV",
  "ASSET ACCEPTANCE LLC",
  "TRANSWORLD COLLECTION CO",
  "PROFESSIONAL COLLECTION CONSULTANTS",
  "NATIONAL COLLECTION SYSTEMS",
  "AMERICAN COLLECTION CORP",
  "XYZ COLLECTION LLC",
  "ABC COLLECTION SVCS",
  "ACME COLLECTIONS",
  "DEBT COLLECTION SERVICE",
];
// Names the live pattern did not catch and the new one does, each on purpose.
const MUST_FIRE: Record<string, string> = {
  "TRANSWORLD COLLECTION CO": "a real agency (walker 12-01), name plus business word",
  "PROFESSIONAL COLLECTION CONSULTANTS": "a real agency (walker 12-01)",
  "NATIONAL COLLECTION SYSTEMS": "a real agency (walker 12-01)",
  "AMERICAN COLLECTION CORP": "a real agency (walker 12-01)",
  "XYZ COLLECTION LLC": "a real agency (walker 12-01)",
  "ABC COLLECTION SVCS": "a real agency (walker 12-01)",
};
const fires = (name: string, pfc: string | null = null) => collectorKind(name, pfc) !== null;

const EMPLOYERS = [
  "SPRINGFIELD SCH DIST",
  "COUNTY OF ALAMEDA PAYROLL",
  "PUBLIC ADVOCATE OFFICE",
  "PUBLIC DEFENDER",
  "PUBLIC SCHOOLS PAYROLL",
  "PUBLIC UTILITIES COMMISSION",
  "PUBLIC LIBRARY",
  "PUBLIC STORAGE PAYROLL",
  "NATIONAL PUBLIC RADIO",
  "PUBLIC EMPLOYEES RETIREMENT",
  "SMITH PUBLIC AFFAIRS LLC",
  "PUBLIC RELATIONS INC",
  "PUBLIC ASSISTANCE",
  "THE PUBLIC HOUSE",
];
const EMPLOYER_LOST: Record<string, string> = {
  "PUBLIC STORAGE PAYROLL": "a private company",
  "NATIONAL PUBLIC RADIO":
    "a 501(c)(3) may qualify, but a name cannot show it; the card stays a hedged may",
  "PUBLIC EMPLOYEES RETIREMENT": "a name cannot tell a state pension system from a union (PEF)",
  "SMITH PUBLIC AFFAIRS LLC": "a private lobbying or PR firm",
  "PUBLIC RELATIONS INC": "a private firm",
  "PUBLIC ASSISTANCE": "a benefit, not an employer",
  "THE PUBLIC HOUSE": "a pub",
};
const EMPLOYER_GAINS: Record<string, string> = {
  "PUBLIC ADVOCATE OFFICE": "a government office (walker 12-01), added back on purpose",
};

describe("narrowing and widening checks", () => {
  it("narrowing fails for a lost name unless listed with a reason", () => {
    expect(narrowingLosses(/a|b/, /a/, ["a", "b"])).toEqual(["b"]);
    expect(narrowingLosses(/a|b/, /a/, ["a", "b"], { b: "why" })).toEqual([]);
  });
  it("widening fails for a gained name unless listed with a reason", () => {
    expect(wideningGains(/a/, /a|b/, ["a", "b"])).toEqual(["b"]);
    expect(wideningGains(/a/, /a|b/, ["a", "b"], { b: "why" })).toEqual([]);
  });

  it("collectors: before #2479 every agency still fires, no hauler or shop does", () => {
    const lost: Record<string, string> = Object.fromEntries(
      NOT_COLLECTORS.map(([n]) => [n, "a hauler, shop, museum or toll road, not a collector"]),
    );
    expect(narrowingLosses(PRE_2479_COLLECTOR, (n) => fires(n), AGENCIES, lost)).toEqual([]);
  });
  it("collectors: every name the live pattern missed and this one catches is a must-fire", () => {
    const names = [...AGENCIES, ...NOT_COLLECTORS.map(([n]) => n)];
    expect(wideningGains(LIVE_COLLECTOR, (n) => fires(n), names, MUST_FIRE)).toEqual([]);
    // With the category the bank sends, no hauler or shop is a collection payment at all.
    expect(wideningGains(LIVE_COLLECTOR, (n) => fires(n, WASTE), names, MUST_FIRE)).toEqual([]);
  });
  it("collectors: haulers and shops are silent on the category the bank sends", () => {
    for (const [name, pfc] of NOT_COLLECTORS) {
      expect(collectorKind(name, pfc), `${name} / ${pfc}`).toBeNull();
      expect(collectorKind(name, null), name).toBeNull();
    }
    expect(collectorKind("TRANSWORLD COLLECTION CO", WASTE)).toBeNull();
    expect(collectorKind("TRANSWORLD COLLECTION CO", "LOAN_PAYMENTS_OTHER_PAYMENT")).toBe("words");
    expect(collectorKind("PORTFOLIO RECOVERY ASSOC", WASTE)).toBe("named");
  });

  it("public employers: nothing the old pattern caught is lost without a reason", () => {
    expect(narrowingLosses(PRE_2479_PUBLIC, D.publicEmployer, EMPLOYERS, EMPLOYER_LOST)).toEqual(
      [],
    );
    for (const n of EMPLOYERS) expect(D.publicEmployer.test(n), n).toBe(!(n in EMPLOYER_LOST));
  });
  it("public employers: every name the live pattern missed and this one catches is listed", () => {
    expect(wideningGains(LIVE_PUBLIC, D.publicEmployer, EMPLOYERS, EMPLOYER_GAINS)).toEqual([]);
  });
});
