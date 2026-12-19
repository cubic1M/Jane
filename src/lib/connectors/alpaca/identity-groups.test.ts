import { describe, expect, it } from "vitest";
import { TEST_GROUPS, isTestSsn, testIdentity, testSsn } from "./identity";

// A test identity's number is never one the IRS gives real people (spec step 302: "Never a real
// person's data"). SSA never issues the 900s, but the IRS does, told apart by the group (the middle
// two digits): ITINs, ATINs and IRSNs. The groups below are those of identity.ts's sources.

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
// IRS Publication 4757 (and IRM 3.21.263 for the ITIN groups).
const ITIN = [...range(50, 65), ...range(70, 88), ...range(90, 92), ...range(94, 99)];
const ATIN = [93];
// IRS campus codes (IRM 2.4.59), by a tax-software vendor's list: a founder checks it.
const IRSN = [...range(1, 10), ...range(17, 19), 28, 29, ...range(37, 39), 49, 66, 89];
const IRS = new Set([...ITIN, ...ATIN, ...IRSN]);
const groupOf = (ssn: string) => Number(ssn.slice(4, 6));

describe("a test identity's number", () => {
  it("is never in a group the IRS uses, in 10,000 made", () => {
    const groups = new Set<number>();
    for (let i = 0; i < 10_000; i++) {
      const ssn = testSsn();
      expect(ssn).toMatch(/^9\d\d-\d\d-\d{4}$/);
      expect(IRS.has(groupOf(ssn)), ssn).toBe(false);
      groups.add(groupOf(ssn));
    }
    // Every group it may use comes up, so the draw isn't stuck on a few.
    expect([...groups].sort((a, b) => a - b)).toEqual([...TEST_GROUPS]);
  });

  it("uses only the groups no IRS number is known to use, and Alpaca refuses none of them", () => {
    const left = range(1, 99).filter((group) => !IRS.has(group));
    expect([...TEST_GROUPS]).toEqual(left);
    expect(left).toEqual([
      ...range(11, 16),
      ...range(20, 27),
      ...range(30, 36),
      ...range(40, 48),
      ...range(67, 69),
    ]);
    for (const group of TEST_GROUPS) {
      expect(isTestSsn(`912-${String(group).padStart(2, "0")}-1357`), String(group)).toBe(true);
    }
  });

  it("refuses a number in an ITIN, ATIN or IRSN group, whatever else it passes", () => {
    for (const group of IRS) {
      const ssn = `912-${String(group).padStart(2, "0")}-1357`;
      expect(isTestSsn(ssn), ssn).toBe(false);
    }
    // The examples the review found passing before.
    for (const ssn of ["912-70-1357", "912-93-1357", "987-65-4320", "900-01-0001"]) {
      expect(isTestSsn(ssn), ssn).toBe(false);
    }
  });

  it("is what every test identity carries", () => {
    for (let i = 0; i < 200; i++) {
      const { taxId } = testIdentity();
      expect(isTestSsn(taxId), taxId).toBe(true);
      expect(IRS.has(groupOf(taxId)), taxId).toBe(false);
    }
  });
});
