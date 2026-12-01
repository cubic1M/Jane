import { describe, expect, it } from "vitest";
import {
  FORBIDDEN_KEY_WORDS,
  RECORD_FACTS,
  RECORD_FACT_KEYS,
  RECORD_KEYS_OF_TOLD,
  RECORD_LIMITS,
  isRecordFactKey,
  recordKeysFor,
} from "./record-facts";

// The record's registry is closed, and it can never name a key for something the record must not
// hold (card numbers, passwords, account or routing numbers, an SSN).

describe("the record's key registry", () => {
  it("names no key containing ssn, account_number, card, password or routing", () => {
    expect(FORBIDDEN_KEY_WORDS).toEqual(["ssn", "account_number", "card", "password", "routing"]);
    for (const key of RECORD_FACT_KEYS) {
      for (const word of FORBIDDEN_KEY_WORDS) {
        expect(key.toLowerCase(), `${key} must not contain ${word}`).not.toContain(word);
      }
    }
  });

  it("also refuses the near misses a later key might use", () => {
    const bad = [
      "contact.ssn",
      "bank.account_number",
      "bank.routing_number",
      "merchant.card_last4",
    ];
    for (const key of bad) {
      expect(FORBIDDEN_KEY_WORDS.some((word) => key.includes(word))).toBe(true);
    }
  });

  it("is closed: only the six v1 keys, each in its own area", () => {
    expect([...RECORD_FACT_KEYS].sort()).toEqual([
      "bank.support_email",
      "contact.email",
      "contact.full_name",
      "merchant.account_email",
      "merchant.account_holder_name",
      "merchant.support_email",
    ]);
    for (const key of RECORD_FACT_KEYS) {
      expect(key.startsWith(`${RECORD_FACTS[key].area}.`)).toBe(true);
    }
    expect(isRecordFactKey("contact.full_name")).toBe(true);
    expect(isRecordFactKey("constructor")).toBe(false);
    expect(isRecordFactKey("contact.ssn")).toBe(false);
  });

  it("holds a name and an email for a merchant about that merchant, not the person", () => {
    expect(RECORD_FACTS["merchant.account_holder_name"].subject).toBe("merchant");
    expect(RECORD_FACTS["contact.full_name"].subject).toBe("self");
  });

  it("maps no told fact in v1, and says so for any name, including inherited ones", () => {
    expect(RECORD_KEYS_OF_TOLD).toEqual({});
    expect(recordKeysFor("payday")).toEqual([]);
    expect(recordKeysFor("constructor")).toEqual([]);
  });

  it("keeps the limits the design names", () => {
    expect(RECORD_LIMITS.subjectKeyMaxChars).toBe(80);
    expect(RECORD_LIMITS.rowsPerArea).toBe(200);
    expect(RECORD_LIMITS.digitsRefusedFrom).toBe(8);
  });
});
