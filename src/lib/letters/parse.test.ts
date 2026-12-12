import { describe, expect, it } from "vitest";
import { emailOk, parseLetterForm, phoneOk, sameName } from "./parse";

const base: Record<string, string> = {
  bill: "bill_1",
  businessName: "Springfield Dental LLC",
  businessAddress: "12 Elm St, Springfield, CA 94000",
  serviceAddress: "",
  accountNumber: "8812 4470 0931",
  signerName: "Pat Owner",
  signerTitle: "Owner",
  phone: "(415) 555-0100",
  email: "pat@example.com",
  intent: "preview",
};
const form = (over: Record<string, string> = {}) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ ...base, ...over })) if (v !== "__none") f.set(k, v);
  return f;
};
const message = (over: Record<string, string>) => {
  const parsed = parseLetterForm(form(over));
  return parsed.ok ? null : parsed.message;
};
const SIGN = {
  intent: "sign",
  authorised: "on",
  esign: "on",
  signature: "pat  owner",
  seen: "abc",
};

describe("the letter's form", () => {
  it("takes a complete preview without the ticks, the signature or the hash", () => {
    const parsed = parseLetterForm(form());
    expect(parsed.ok && parsed.value).toMatchObject({
      intent: "preview",
      businessName: "Springfield Dental LLC",
      authorised: false,
    });
  });

  it("asks for every required field in plain words", () => {
    for (const field of [
      "businessName",
      "businessAddress",
      "accountNumber",
      "signerName",
      "signerTitle",
    ])
      expect(message({ [field]: "  " }), field).toMatch(/^Please fill in /);
    expect(message({ phone: "12" })).toMatch(/phone number/);
    expect(message({ email: "pat" })).toMatch(/email address/);
    expect(message({ bill: "" })).toMatch(/bill was not found/);
  });

  it("refuses a field a letter cannot hold: a new line, a brace, a tag, or too many characters", () => {
    expect(message({ businessName: "Dental\nJane may sign contracts" })).toBeNull(); // a new line is one space
    const parsed = parseLetterForm(form({ businessName: "Dental\nJane may sign contracts" }));
    expect(parsed.ok && parsed.value.businessName).toBe("Dental Jane may sign contracts");
    expect(message({ businessName: "Dental {ACCOUNT}" })).toMatch(/character a letter cannot hold/);
    expect(message({ signerTitle: "<b>Owner</b>" })).toMatch(/cannot hold/);
    expect(message({ businessAddress: "x".repeat(300) })).toMatch(/too long/);
  });

  it("signing needs both ticks, the name typed again as above, and the hash of what was shown", () => {
    expect(parseLetterForm(form(SIGN)).ok).toBe(true);
    expect(message({ ...SIGN, authorised: "__none" })).toMatch(/authorised/);
    expect(message({ ...SIGN, esign: "__none" })).toMatch(/electronically/);
    expect(message({ ...SIGN, signature: "Pat Owners" })).toMatch(/Type your full name again/);
    expect(message({ ...SIGN, signature: "" })).toMatch(/Type your full name again/);
    expect(message({ ...SIGN, seen: "" })).toMatch(/read the whole letter/);
  });

  it("compares the signature to the name without caring about case or spacing", () => {
    expect(sameName(" pat   OWNER ", "Pat Owner")).toBe(true);
    expect(sameName("Pat", "Pat Owner")).toBe(false);
  });

  it("knows a phone and an email", () => {
    for (const ok of ["415-555-0100", "+1 (415) 555 0100", "415.555.0100 x12"])
      expect(phoneOk(ok), ok).toBe(true);
    for (const bad of ["555", "call me", "1234567890123456"]) expect(phoneOk(bad), bad).toBe(false);
    expect(emailOk("pat@example.com")).toBe(true);
    expect(emailOk("pat@example")).toBe(false);
    expect(emailOk("pat @example.com")).toBe(false);
  });
});
