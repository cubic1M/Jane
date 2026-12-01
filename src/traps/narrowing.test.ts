import { describe, expect, it } from "vitest";
import { DEBT_DETECTOR_RATES as D } from "@/config/detectors-debt";
import { narrowingLosses } from "./narrowing-check";

// The patterns as they were before the #2479 narrowing.
const OLD_COLLECTOR =
  /\b(?:portfolio recovery|midland (?:credit|funding)|encore capital|lvnv|cavalry|asset acceptance|collection|collections|recovery (?:assoc|services)|credit collection)\b/i;
const OLD_PUBLIC =
  /\b(?:school|schools|sch|district|isd|bd of ed|board of ed(?:ucation)?|county|city of|state of|library|university|college|hospital|health system|department|dept|u\.?s\.? (?:army|navy|air force)|public|dfas|mil pay)\b/i;

const COLLECTORS = [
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
  "FRICK COLLECTION MEMBERSHIP",
  "SPRING COLLECTION BOUTIQUE",
];
const COLLECTOR_LOST: Record<string, string> = {
  "FRICK COLLECTION MEMBERSHIP": "a museum membership, the false card #2479 stopped",
  "SPRING COLLECTION BOUTIQUE": "a shop",
};
const EMPLOYERS = [
  "SPRINGFIELD SCH DIST",
  "COUNTY OF ALAMEDA PAYROLL",
  "PUBLIC ADVOCATE OFFICE",
  "PUBLIC DEFENDER",
  "PUBLIC SCHOOLS PAYROLL",
  "PUBLIC UTILITIES COMMISSION",
  "PUBLIC EMPLOYEES RETIREMENT",
  "PUBLIC STORAGE PAYROLL",
  "NATIONAL PUBLIC RADIO",
  "PUBLIC LIBRARY",
];
const EMPLOYER_LOST: Record<string, string> = {
  "PUBLIC STORAGE PAYROLL": "a private company",
  "PUBLIC EMPLOYEES RETIREMENT": "a name cannot tell a state pension system from a union (PEF)",
  "NATIONAL PUBLIC RADIO":
    "a 501(c)(3) may qualify, but a name cannot show it; the card stays a hedged may",
};

describe("narrowing check", () => {
  it("fails for a lost name unless listed with a reason", () => {
    expect(narrowingLosses(/a|b/, /a/, ["a", "b"])).toEqual(["b"]);
    expect(narrowingLosses(/a|b/, /a/, ["a", "b"], { b: "why" })).toEqual([]);
  });
  it("collector pattern keeps every real agency and drops only the listed", () => {
    expect(narrowingLosses(OLD_COLLECTOR, D.collectorPayee, COLLECTORS, COLLECTOR_LOST)).toEqual(
      [],
    );
    for (const n of COLLECTORS) {
      const fires = D.collectorPayee.test(n) && !D.notCollectorPayee.test(n);
      expect(fires, n).toBe(!(n in COLLECTOR_LOST));
    }
  });
  it("public employer pattern keeps every public body", () => {
    expect(narrowingLosses(OLD_PUBLIC, D.publicEmployer, EMPLOYERS, EMPLOYER_LOST)).toEqual([]);
    for (const n of EMPLOYERS) expect(D.publicEmployer.test(n), n).toBe(!(n in EMPLOYER_LOST));
  });
});
