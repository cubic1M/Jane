import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { VENDOR_CODE_NOTE } from "@/config/letter";
import { NEVER_ASKS_SENTENCE, letterText } from "./template";
import type { LetterInput } from "./parse";

// Jane never asks for an account's PIN, passcode, security code or password: not in a field, a column,
// a prompt or a sentence. The only words about such a thing are the letter's own "Jane never asks for or
// gives..." sentence and the note on the form that says the same to the owner.

const CODE_WORDS =
  /\b(pin|pins|passcode|passcodes|password|passwords|security[ -]?code|security[ -]?codes)\b/i;
const without = (text: string) =>
  text.split(NEVER_ASKS_SENTENCE).join("").split(VENDOR_CODE_NOTE).join("");

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("no field, column, prompt or sentence asks for a vendor's code", () => {
  it("the letter's words say it only in the one sentence", () => {
    const text = letterText({
      signerName: "A",
      signerTitle: "B",
      businessName: "C",
      businessAddress: "D",
      vendorName: "E",
      last4: "0000",
      serviceAddress: null,
      phone: "1",
      email: "e@x.co",
      signedOn: "2026-12-10",
      lastDay: "2027-03-09",
      agent: { legalName: "", address: "", phone: "", email: "" },
      signature: "",
    });
    expect(text).toContain(NEVER_ASKS_SENTENCE);
    expect(without(text)).not.toMatch(CODE_WORDS);
  });

  it("the note on the form says only what the owner was told to be told", () => {
    expect(VENDOR_CODE_NOTE).toContain("Jane never asks you for that code");
    expect(VENDOR_CODE_NOTE).toContain("Jane hands that step back to you");
  });

  it("the form's inputs, the table's columns and the letter's code have none", () => {
    const keys: (keyof LetterInput)[] = [
      "billId",
      "intent",
      "businessName",
      "businessAddress",
      "serviceAddress",
      "accountNumber",
      "signerName",
      "signerTitle",
      "phone",
      "email",
      "authorised",
      "esign",
      "signature",
      "seen",
    ];
    for (const key of keys) expect(key).not.toMatch(CODE_WORDS);

    const schema = readFileSync("prisma/schema.prisma", "utf8");
    const model = /^model PermissionLetter \{([\s\S]*?)^\}/m.exec(schema)?.[1] ?? "";
    expect(model).not.toBe("");
    expect(model).not.toMatch(CODE_WORDS);
    expect(model).not.toMatch(/security_?code|passcode|password|\bpin\b/i);

    const sources = [
      ...sourceFiles("src/lib/letters"),
      ...sourceFiles("src/app/business/letters"),
      "src/config/letter.ts",
    ];
    expect(sources.length).toBeGreaterThan(5);
    for (const file of sources) {
      // The two sentences are defined once, in their own files; nothing else may use the words.
      const code = readFileSync(file, "utf8")
        .split(/\r?\n/)
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
        .join("\n");
      const allowed = file.endsWith("template.ts") || file.endsWith("src/config/letter.ts");
      const rest = allowed
        ? without(code).replace(
            /"Jane never asks for or gives a password, PIN or security code\."/,
            "",
          )
        : code;
      expect(rest.replace(VENDOR_CODE_NOTE, ""), file).not.toMatch(CODE_WORDS);
    }
  });
});
