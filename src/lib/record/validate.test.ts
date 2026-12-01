import { describe, expect, it } from "vitest";
import { checkEmail, checkRecordValue, digitCount, hasTooManyDigits } from "./validate";

// What the record refuses, type by type. A refusal names the rule, never the value.

const refused = (type: "name" | "email" | "choice", value: unknown, choices?: string[]) => {
  const result = checkRecordValue(type, value, { choices });
  expect(result.ok).toBe(false);
  return result.ok ? null : result.problem;
};

describe("the 8-digit rule", () => {
  it("counts digits after spaces, dashes, dots and slashes", () => {
    expect(digitCount("4111 1111 1111 1111")).toBe(16);
    expect(digitCount("123-45-6789")).toBe(9);
    expect(digitCount("1234567")).toBe(7);
    expect(hasTooManyDigits("12345678")).toBe(true);
    expect(hasTooManyDigits("1234567")).toBe(false);
  });

  it("refuses a card number with spaces, for every type", () => {
    for (const type of ["name", "email", "choice"] as const) {
      expect(refused(type, "4111 1111 1111 1111", ["4111 1111 1111 1111"])).toBe("digits");
    }
  });

  it("refuses a 10-digit account number", () => {
    expect(refused("name", "0123456789")).toBe("digits");
    expect(refused("email", "0123456789")).toBe("digits");
  });

  it("refuses a routing number", () => {
    expect(refused("name", "021000021")).toBe("digits");
  });

  it("refuses an SSN with spaces, dashes or dots", () => {
    expect(refused("name", "123 45 6789")).toBe("digits");
    expect(refused("name", "123-45-6789")).toBe("digits");
    expect(refused("name", "123.45.6789")).toBe("digits");
  });

  it("refuses an IBAN", () => {
    expect(refused("name", "GB82 WEST 1234 5698 7654 32")).toBe("digits");
    expect(refused("email", "GB82WEST12345698765432")).toBe("digits");
  });

  it("counts digits in any script, and through zero-width marks and other separators", () => {
    const sneaky = [
      "４１１１１１１１", // fullwidth
      "٤١١١١١١١", // Arabic-Indic
      "४१११११११", // Devanagari
      "4​1​1​1​1​1​1​1", // zero-width spaces
      "4_1_1_1_1_1_1_1",
      "(411) 111-11 11",
      "4‮1‬1111111", // direction overrides
    ];
    for (const value of sneaky) {
      expect(hasTooManyDigits(value), value).toBe(true);
      expect(refused("choice", value, [value]), value).toBe("digits");
    }
    expect(hasTooManyDigits("4111 111")).toBe(false);
  });

  it("refuses control characters, a bidi override and a line break", () => {
    expect(refused("name", "Priya‮ Raman")).toBe("name");
    expect(refused("name", "Priya​Raman")).toBe("name");
    expect(refused("email", "a@b.com\r\nBcc: x@y.com")).toBe("email");
  });

  it("an ordinary address with 8 digits in it is accepted; a card or account number in it is not", () => {
    expect(checkRecordValue("email", "user12345678@school.edu").ok).toBe(true);
    expect(checkRecordValue("email", "priya.raman2026@a1234567890.example").ok).toBe(true);
    expect(refused("email", "4111111111111111@example.com")).toBe("digits");
    expect(refused("email", "x.123456789012@example.com")).toBe("digits");
    // A number pasted into the email box says "digits", not "not an address".
    expect(refused("email", "4111 1111 1111 1111")).toBe("digits");
    expect(refused("email", "021000021")).toBe("digits");
  });
});

describe("a name", () => {
  it("accepts letters, spaces and . ' - in any script, and tidies the spaces", () => {
    for (const name of [
      "Priya Raman",
      "Mary-Jane O'Neil",
      "Jose  Garcia",
      "Dr. A. Li",
      "Zoë Çelik",
      "Smith, Jr.",
      "Ayşe·Gül Demir",
      "Nguyễn Thị Hương",
      "Dr. Ana María de la Cruz-O’Brien, PhD",
    ]) {
      const result = checkRecordValue("name", name);
      expect(result).toEqual({ ok: true, value: name.trim().replace(/\s+/g, " ") });
    }
    expect(checkRecordValue("name", "  Priya   Raman ")).toEqual({
      ok: true,
      value: "Priya Raman",
    });
  });

  it("refuses a name that renders as nothing, or has hidden characters", () => {
    // Hangul fillers (U+3164, U+115F, U+FFA0) and U+034F are Default_Ignorable_Code_Point.
    expect(refused("name", "\u3164\u3164")).toBe("name");
    expect(refused("name", "\u115F\u115F\u115F")).toBe("name");
    expect(refused("name", "A\u034F\u034F")).toBe("name");
    expect(refused("name", "Pri\u200Dya")).toBe("name");
    // Only dots and dashes, or one letter among them, is not a name.
    expect(refused("name", "..")).toBe("name");
    expect(refused("name", "A.-")).toBe("name");
  });

  it("refuses digits, symbols, one letter and 81 characters", () => {
    expect(refused("name", "Priya R4man")).toBe("name");
    expect(refused("name", "a@b.com")).toBe("name");
    expect(refused("name", "P")).toBe("name");
    expect(refused("name", "")).toBe("name");
    expect(refused("name", "A".repeat(81))).toBe("name");
    expect(checkRecordValue("name", "A".repeat(80)).ok).toBe(true);
  });

  it('refuses "pw is ..." text with digits', () => {
    expect(refused("name", "pw is hunter2")).toBe("name");
    expect(refused("name", "my password: hunter2")).toBe("name");
  });

  it("refuses a pasted paragraph", () => {
    const paragraph =
      "Hello, please cancel my subscription today. I was charged twice last month and I would like a refund of the extra charge as soon as you can.";
    expect(refused("name", paragraph)).toBe("name");
    // Short enough, but a sentence rather than a name.
    expect(refused("name", "please cancel my subscription and refund me today ok")).toBe("name");
  });

  it("refuses a value that is not text", () => {
    expect(refused("name", 42)).toBe("name");
    expect(refused("name", null)).toBe("name");
    expect(refused("name", { v: "Priya" })).toBe("name");
  });
});

describe("an email", () => {
  it("accepts one plain address and lowers it", () => {
    expect(checkRecordValue("email", "  Priya.Raman+bills@Example.COM ")).toEqual({
      ok: true,
      value: "priya.raman+bills@example.com",
    });
    expect(checkEmail("o'brien@mail.example.co.uk").ok).toBe(true);
  });

  it("refuses a second address riding along in a link", () => {
    expect(refused("email", "a@b.com?cc=x@y.com")).toBe("email");
    expect(refused("email", "a@b.com&bcc=x@y.com")).toBe("email");
    expect(refused("email", "a%40b.com")).toBe("email");
  });

  it("refuses two addresses, spaces, and the separators , ;", () => {
    expect(refused("email", "a@b.com,x@y.com")).toBe("email");
    expect(refused("email", "a@b.com;x@y.com")).toBe("email");
    expect(refused("email", "a@b.com x@y.com")).toBe("email");
    expect(refused("email", "pw is a@b.com")).toBe("email");
    expect(refused("email", "a@@b.com")).toBe("email");
  });

  it("refuses text that is not an address", () => {
    for (const value of ["", "nobody", "a@b", "@b.com", "a@.com", "a@b..com", "<a@b.com>"]) {
      expect(refused("email", value)).toBe("email");
    }
    expect(refused("email", `${"a".repeat(250)}@b.com`)).toBe("email");
  });

  it("refuses a pasted paragraph", () => {
    expect(refused("email", "Please cancel my plan. Write to me at a@b.com thanks")).toBe("email");
  });
});

describe("a choice", () => {
  it("must be one of the blank's own list", () => {
    expect(checkRecordValue("choice", "monthly", { choices: ["monthly", "yearly"] })).toEqual({
      ok: true,
      value: "monthly",
    });
    expect(refused("choice", "weekly", ["monthly", "yearly"])).toBe("choice");
    expect(refused("choice", "monthly")).toBe("choice");
  });
});
