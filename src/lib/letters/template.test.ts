import { describe, expect, it } from "vitest";
import { LETTER_DAYS } from "@/config/letter";
import { addDays } from "@/lib/dates";
import {
  ACCOUNT_TOKEN,
  NEVER_ASKS_SENTENCE,
  fillAccount,
  letterText,
  sha256,
  type LetterFields,
} from "./template";

const fields: LetterFields = {
  signerName: "Pat Owner",
  signerTitle: "Owner",
  businessName: "Springfield Dental LLC",
  businessAddress: "12 Elm St, Springfield, CA 94000",
  vendorName: "Comcast Business",
  last4: "0931",
  serviceAddress: null,
  phone: "415-555-0100",
  email: "pat@example.com",
  signedOn: "2026-12-10",
  lastDay: "2027-03-09",
  agent: { legalName: "", address: "", phone: "", email: "" },
  signature: "",
};

describe("the letter's words", () => {
  const text = letterText(fields);

  it("names who signs, the business, the vendor and the one account, with the number as a token", () => {
    expect(text).toContain(
      "I, Pat Owner, Owner of Springfield Dental LLC (12 Elm St, Springfield, CA 94000)",
    );
    expect(text).toContain("to Comcast Business about this one account");
    expect(text).toContain(`account number ${ACCOUNT_TOKEN}, ending 0931.`);
  });

  it("says what Jane may do, including copies of invoices, service records and the contract", () => {
    expect(text).toContain("discuss the account");
    expect(text).toContain("copies of its invoices, service records and contract");
    expect(text).toContain("ask for credits, corrections and lower prices");
  });

  it("says what Jane may not do without a separate yes, and that it never asks for a code", () => {
    expect(text).toContain(
      "Jane may not, without Springfield Dental LLC's own separate yes each time: accept an offer, change or cancel service, sign a contract, or make or move a payment.",
    );
    expect(text).toContain(NEVER_ASKS_SENTENCE);
  });

  it("says the business still acts for itself and stays responsible", () => {
    expect(text).toContain(
      "This letter does not stop Springfield Dental LLC from acting for itself, and Springfield Dental LLC stays responsible for the account.",
    );
  });

  it("gives the days and both ways to confirm with the signer", () => {
    expect(text).toContain(
      "starts on Dec 10, 2026 and ends at the end of Mar 9, 2027, or sooner when I end it in Jane",
    );
    expect(text).toContain("by phone at 415-555-0100 or by email at pat@example.com");
  });

  it("says the intent to sign in words, and signs with the typed name and day", () => {
    expect(text).toContain(
      "I am authorised to sign for Springfield Dental LLC. I agree to sign electronically. By typing my name I sign this letter.",
    );
    expect(text).toContain("Signed: ____________, Dec 10, 2026.");
    expect(letterText({ ...fields, signature: "Pat Owner" })).toContain(
      "Signed: Pat Owner, Dec 10, 2026.",
    );
  });

  it("prints a service address only when there is one", () => {
    expect(text).not.toContain("service address");
    expect(letterText({ ...fields, serviceAddress: "9 Oak Ave" })).toContain(
      "ending 0931, service address 9 Oak Ave.",
    );
  });

  it("prints Jane's own details only when they are set, and only the ones that are", () => {
    expect(text).not.toContain("Jane's details");
    expect(text).not.toContain("a service of");
    const both = letterText({
      ...fields,
      agent: { legalName: "Jane Money Inc.", address: "", phone: "", email: "hello@jane.example" },
    });
    expect(both).toContain("give Jane, a service of Jane Money Inc., permission");
    expect(both).toContain("Jane's details: Jane Money Inc.; hello@jane.example.");
  });

  it("holds the account number only as the token, and fills it only on request", () => {
    expect(text).not.toMatch(/881244700931/);
    const filled = fillAccount(text, "881244700931");
    expect(filled).toContain("account number 881244700931, ending 0931.");
    expect(filled).not.toContain(ACCOUNT_TOKEN);
  });

  it("hashes the letter with the number in it, so what a vendor is shown can be proven", () => {
    const signed = letterText({ ...fields, signature: "Pat Owner" });
    const hash = sha256(fillAccount(signed, "881244700931"));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256(fillAccount(signed, "881244700932"))).not.toBe(hash);
  });

  it("counts 90 days with the signing day as day 1, across a month end, a leap day and a year end", () => {
    const last = (day: string) => addDays(day, LETTER_DAYS - 1);
    expect(last("2026-12-30")).toBe("2027-03-29");
    expect(last("2027-01-31")).toBe("2027-04-30");
    expect(last("2027-02-28")).toBe("2027-05-28");
    expect(last("2028-02-29")).toBe("2028-05-28");
    expect(last("2026-12-31")).toBe("2027-03-30");
    expect(last("2027-12-31")).toBe("2028-03-29");
  });
});
