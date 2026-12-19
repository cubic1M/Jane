import { describe, expect, it } from "vitest";
import {
  TEST_GROUPS,
  isTestSsn,
  routingNumberValid,
  testBankNumbers,
  testIdentity,
  testSsn,
} from "./identity";

// Test identities only (spec step 302): invented names, a new @example.com address each run, a
// Social Security number in an area SSA never issues that passes Alpaca's documented checks, and
// invented bank numbers in a valid format.

// A pick that walks through a fixed list of numbers, so every case is the same each run.
const walk = (...numbers: number[]) => {
  let i = 0;
  return (below: number) => numbers[i++ % numbers.length]! % below;
};

describe("a test identity", () => {
  it("is invented each time, at an @example.com address never used before", () => {
    const emails = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const identity = testIdentity();
      expect(identity.email).toMatch(/^sandbox-\d{12}@example\.com$/);
      emails.add(identity.email);
      expect(isTestSsn(identity.taxId)).toBe(true);
      expect(identity.dateOfBirth).toMatch(/^(19[6-9]\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d)$/);
      expect(Number(identity.dateOfBirth.slice(0, 4))).toBeLessThanOrEqual(1995);
    }
    expect(emails.size).toBe(50);
  });

  it("uses names nobody has, and Alpaca's own documented address", () => {
    const identity = testIdentity(walk(0));
    expect(`${identity.givenName} ${identity.familyName}`).toBe("Avery Sandboxer");
    expect(identity.address).toEqual({
      street_address: ["123 Main Street"],
      city: "San Mateo",
      state: "CA",
      postal_code: "94401",
      country: "USA",
    });
  });
});

describe("the Social Security number", () => {
  it("is always in the 900s, an area SSA never issues", () => {
    for (let i = 0; i < 200; i++) expect(testSsn()).toMatch(/^9\d\d-\d\d-\d{4}$/);
  });

  it("passes Alpaca's documented checks: no 00 group, no 0000 serial, no one digit throughout, no straight run", () => {
    expect(isTestSsn("900-12-0001")).toBe(true);
    expect(isTestSsn("987-45-4320")).toBe(true);
    for (const bad of [
      "123-45-6788", // an area SSA issues
      "666-12-3456", // never issued, but Alpaca refuses it
      "000-12-3456",
      "900-00-1234",
      "900-12-0000",
      "999-99-9999",
      "987-65-4321", // a straight run down
      "9001-1234",
      "90a-12-3456",
    ]) {
      expect(isTestSsn(bad), bad).toBe(false);
    }
  });

  it("passes, whatever is picked: every group, the lowest and highest area and serial", () => {
    // The group, the area and the serial in turn.
    expect(testSsn(walk(0, 0, 0))).toBe("900-11-0001");
    for (let group = 0; group < TEST_GROUPS.length; group++) {
      for (const area of [0, 87, 99]) {
        for (const serial of [0, 4320, 9998]) {
          const ssn = testSsn(walk(group, area, serial));
          expect(isTestSsn(ssn), ssn).toBe(true);
        }
      }
    }
  });
});

describe("the test bank's numbers", () => {
  it("are a routing number whose check digit holds, in a Federal Reserve district, and a 12-digit account", () => {
    for (let i = 0; i < 200; i++) {
      const { routing, account } = testBankNumbers();
      expect(routingNumberValid(routing), routing).toBe(true);
      expect(Number(routing.slice(0, 2))).toBeGreaterThanOrEqual(1);
      expect(Number(routing.slice(0, 2))).toBeLessThanOrEqual(12);
      expect(account).toMatch(/^[1-9]\d{11}$/);
    }
  });

  it("checks a routing number the ABA way", () => {
    // A routing number whose check digit holds, then the same with its last digit changed.
    expect(routingNumberValid("011000015")).toBe(true);
    expect(routingNumberValid("011000016")).toBe(false);
    expect(routingNumberValid("01100001")).toBe(false);
    expect(routingNumberValid("01100001a")).toBe(false);
  });
});
