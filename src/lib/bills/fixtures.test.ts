import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readPdfText } from "./pdf-text";
import { parseReaderAnswer } from "./schema";
import { validateReading } from "./validate";

// The made-up bills (scripts/make-bill-fixtures.mjs) run through the whole reading path with the
// Claude answer a stub would give: the PDF's text layer, the lenient reader, the checks. Each
// bill's expected.json was worked out from how it was drawn, not from these checks.

const DIR = "src/lib/bills/fixtures";
const names = readdirSync(DIR).filter((n) => !n.startsWith("."));
const file = (name: string, f: string) => join(DIR, name, f);
const json = (name: string, f: string) => JSON.parse(readFileSync(file(name, f), "utf8"));

describe("the fixtures", () => {
  it("are what the generator draws now", () => {
    expect(() =>
      execFileSync("node", ["scripts/make-bill-fixtures.mjs", "--check"], { stdio: "pipe" }),
    ).not.toThrow();
  });

  it("name no real provider, and draw no logo or picture of one", () => {
    const providers =
      /comcast|xfinity|at&t|verizon|spectrum|charter|\bcox\b|t-mobile|frontier|lumen|centurylink|ringcentral|nextiva|8x8/i;
    for (const name of names) {
      for (const f of readdirSync(join(DIR, name))) {
        expect(readFileSync(file(name, f)).toString("latin1"), `${name}/${f}`).not.toMatch(
          providers,
        );
      }
    }
  });
});

describe.each(names)("fixture %s", (name) => {
  const expected = json(name, "expected.json");
  const bytes = readFileSync(
    file(name, expected.contentType === "image/png" ? "bill.png" : "bill.pdf"),
  );

  it("is read, checked and matches what it was drawn as", async () => {
    const pdf = expected.contentType === "application/pdf" ? await readPdfText(bytes) : null;
    const answer = parseReaderAnswer(json(name, "answer.json"));
    expect(answer).not.toBeNull();
    const result = validateReading({
      answer: answer!,
      pdf,
      contentType: expected.contentType,
      today: expected.today,
    });
    expect(result.status).toBe(expected.status);
    expect(result.reason).toBe(expected.reason);
    expect(result.checkLevel).toBe(expected.checkLevel);
    if (expected.pageCount) expect(result.pageCount).toBe(expected.pageCount);
    if (expected.billDate) expect(result.billDate).toBe(expected.billDate);
    if (expected.accountLast4) expect(result.account?.last4).toBe(expected.accountLast4);
    if (expected.newChargesCents !== undefined) {
      expect(result.newChargesCents).toBe(expected.newChargesCents);
      expect(result.sumCents).toBe(expected.newChargesCents);
    }
    if (expected.lineCount) expect(result.lines).toHaveLength(expected.lineCount);
    if (expected.serviceCount) expect(result.services).toHaveLength(expected.serviceCount);
    if (expected.noteCount) expect(result.notes).toHaveLength(expected.noteCount);
  });
});
