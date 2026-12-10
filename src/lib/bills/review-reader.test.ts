import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { INT4_MAX } from "@/config/bills";
import { normalizeAccount, accountHash } from "./account";
import { parseAmountCents } from "./money";
import type { PageText, PdfText, TextPiece } from "./pdf-text";
import { dateOfSentence, datesIn, periodOfLine } from "./printed-dates";
import { checkQuote, printedRows } from "./quotes";
import { readBill } from "./read";
import type { ReaderAnswer } from "./schema";
import { loadFixture, loadPdf } from "./test-fixtures";
import { validateReading } from "./validate";
import { resolveVendor } from "./vendor";

// The independent review of the reader (items 1, 6, 10 to 12, 14 to 16): each test is built from the
// input the review named.

type Bill = Extract<ReaderAnswer, { isBill: true }>;
const piece = (str: string, x: number, y: number): TextPiece => ({
  str,
  x,
  y,
  width: 40,
  fontSize: 10,
});
const text = (...pages: PageText[]): PdfText => ({ kind: "text", pageCount: pages.length, pages });
const page = (n: number, ...pieces: TextPiece[]): PageText => ({ page: n, pieces });
const row = (label: string, amount: string, y: number): TextPiece[] => [
  piece(label, 54, y),
  piece(amount, 480, y),
];

async function run(name: string, change: (a: Bill) => void) {
  const f = loadFixture(name);
  const answer = structuredClone(f.answer);
  change(answer);
  const pdf = f.contentType === "application/pdf" ? await loadPdf(name) : null;
  return validateReading({ answer, pdf, contentType: f.contentType, today: "2026-12-09" });
}

describe("review 1: a date drives a finding only if the quoted sentence prints it", () => {
  it("finds a date in every printed form that has a year", () => {
    for (const quote of [
      "ends 2027-03-15",
      "ends 3/15/2027",
      "ends 3/15/27",
      "ends Mar 15, 2027",
      "ends March 15 2027",
      "ends Mar. 15th, 2027",
      "ends 15 Mar 2027",
      "ends 15th March, 2027",
    ]) {
      expect(datesIn(quote), quote).toEqual(["2027-03-15"]);
    }
  });

  it('gives no date for "promotion ends 3/15", even when the reader writes 2027-03-15', async () => {
    expect(dateOfSentence("Your promotion ends 3/15", "2027-03-15")).toBeNull();
    const result = await run("scan-pdf", (a) => {
      a.notes[0].quote = "Your promotion ends 3/15";
      a.notes[0].date = "2027-03-15";
    });
    expect(result.notes[0].onDate).toBeNull();
  });

  it.each([
    ["a date written without its year", "Your promotion ends Mar 15"],
    ["a range", "Your promotion runs Mar 1, 2027 to Mar 15, 2027"],
    ["two dates", "Billed Nov 12, 2026; promotion ends Mar 15, 2027"],
    ["a range with a year on one end only", "Valid 3/1 to 3/15/2027"],
  ])("gives no date for %s", (_, quote) => {
    expect(dateOfSentence(quote, "2027-03-15")).toBeNull();
  });

  it("gives the reader's date only when it is the date the sentence prints", () => {
    expect(dateOfSentence("Your promotion ends Mar 15, 2027.", "2027-03-15")).toBe("2027-03-15");
    expect(dateOfSentence("Your promotion ends Mar 15, 2027.", "2027-03-16")).toBeNull();
    expect(dateOfSentence("Your promotion ends Mar 15, 2027.", null)).toBeNull();
    expect(dateOfSentence("Your promotion ends Feb 30, 2027.", "2027-03-02")).toBeNull();
  });

  it("gives no date for a sentence that is not in the file", async () => {
    const result = await run("cable-three-page", (a) => {
      a.notes[0].quote = "Your promotion ends Mar 15, 2027.";
      a.notes[0].date = "2027-03-15";
    });
    expect(result.notes[0].onDate).toBeNull();
    expect(result.reasons).toContain("quote_missing");
  });

  it("finds a line's period in its own text: a year printed is used, one not printed comes from the bill's date", () => {
    expect(periodOfLine("Internet Nov 18, 2026 - Dec 17, 2026 $64.99", "2026-11-17")).toEqual({
      start: "2026-11-18",
      end: "2026-12-17",
    });
    expect(periodOfLine("Internet 11/18/2026 - 12/17/2026", "2026-11-17")).toEqual({
      start: "2026-11-18",
      end: "2026-12-17",
    });
    expect(periodOfLine("Internet Nov 18 - Dec 17 $64.99", "2026-11-17")).toEqual({
      start: "2026-11-18",
      end: "2026-12-17",
    });
    // Across a year end.
    expect(periodOfLine("Internet Dec 18 - Jan 17", "2026-12-12")).toEqual({
      start: "2026-12-18",
      end: "2027-01-17",
    });
    // Far from the bill's date, or none printed: no period.
    expect(periodOfLine("Internet Jun 1 - Jun 30", "2026-11-17")).toBeNull();
    expect(periodOfLine("Internet 300 Mbps $89.99", "2026-11-17")).toBeNull();
    expect(periodOfLine("Internet Nov 18 - Dec 17", null)).toBeNull();
  });
});

describe("review 6: one printed row is not two charges", () => {
  const doubled = text(page(1, ...row("Digital Line", "$24.99", 600)));
  const twice = text(
    page(1, ...row("Digital Line", "$24.99", 600), ...row("Digital Line", "$24.99", 580)),
  );

  it("counts how many times a row is printed", () => {
    const target = { page: 1, label: "Digital Line", cents: 2499 };
    expect(printedRows(doubled, target)).toBe(1);
    expect(printedRows(twice, target)).toBe(2);
    expect(printedRows(null, target)).toBeNull();
  });

  it("makes a reading that copies one printed row twice needs_review", async () => {
    const result = await run("cable-three-page", (a) => {
      const modem = a.lines.find((l) => l.description === "Cable modem rental")!;
      a.lines.splice(a.lines.indexOf(modem), 0, structuredClone(modem));
    });
    expect(result.status).toBe("needs_review");
    expect(result.reasons).toContain("copied_twice");
  });

  it("lets a line be there twice when the bill prints it twice", () => {
    const a = loadFixture("cable-three-page").answer;
    const lines = [a.lines[1], structuredClone(a.lines[1])];
    const printed = text(
      page(
        1,
        ...row("Business Internet 300 Mbps", "$89.99", 700),
        ...row("Business Internet 300 Mbps", "$89.99", 680),
      ),
    );
    const answer: Bill = { ...a, lines, services: [], notes: [] };
    answer.lines[0].page = answer.lines[1].page = 1;
    const result = validateReading({
      answer,
      pdf: printed,
      contentType: "application/pdf",
      today: "2026-12-09",
    });
    expect(result.reasons).not.toContain("copied_twice");
  });
});

describe("review 10: the quote is checked as words, with its sign, and by its total", () => {
  const target = (label: string, cents: number, p = 1) => ({ page: p, label, cents });

  it('does not find "fee" in "coffee"', () => {
    const pdf = text(page(1, ...row("Office coffee service", "$12.00", 600)));
    expect(checkQuote(pdf, target("Fee", 1200))).toBe("missing");
    expect(checkQuote(pdf, { ...target("Fee", 1200), quote: "Fee $12.00" })).toBe("missing");
    expect(checkQuote(pdf, target("coffee service", 1200))).toBe("row");
  });

  it('does not find "Line 1-2" in "Line 12", or "line1"', () => {
    const pdf = text(page(1, ...row("Digital Line 12", "$24.99", 600)));
    expect(checkQuote(pdf, target("Digital Line 1-2", 2499))).toBe("missing");
    expect(checkQuote(pdf, target("Digital Line 1", 2499))).toBe("missing");
    expect(checkQuote(pdf, target("Digital Line 12", 2499))).toBe("row");
    const other = text(page(1, ...row("Digital Line1", "$24.99", 600)));
    expect(checkQuote(other, target("Digital Line 1", 2499))).toBe("missing");
  });

  it("lets a label of fewer than four letters and digits verify nothing", () => {
    const pdf = text(page(1, ...row("Tax", "$8.31", 600)));
    expect(checkQuote(pdf, target("Tax", 831))).toBe("missing");
    expect(checkQuote(pdf, { ...target("Tax", 831), quote: "Tax $8.31" })).toBe("missing");
    // The line's own words stand in when the label is short and the line says more.
    const longer = text(page(1, ...row("Sales tax on services", "$8.31", 600)));
    expect(
      checkQuote(longer, { ...target("Tax", 831), quote: "Sales tax on services $8.31" }),
    ).toBe("row");
  });

  it("holds the sign to how the bill prints the amount", () => {
    const charge = text(page(1, ...row("Outage credit", "$25.00", 600)));
    expect(checkQuote(charge, target("Outage credit", -2500))).toBe("missing");
    expect(checkQuote(charge, target("Outage credit", 2500))).toBe("row");
    for (const printed of ["-$25.00", "$-25.00", "($25.00)", "$25.00 CR", "25.00-"]) {
      const credit = text(page(1, ...row("Outage credit", printed, 600)));
      expect(checkQuote(credit, target("Outage credit", -2500)), printed).toBe("row");
      expect(checkQuote(credit, target("Outage credit", 2500)), printed).toBe("missing");
    }
    const minus = String.fromCharCode(0x2212);
    const en = String.fromCharCode(0x2013);
    for (const printed of [`${minus}$25.00`, `${en}25.00`, `$${minus}25.00`]) {
      expect(
        checkQuote(
          text(page(1, ...row("Outage credit", printed, 600))),
          target("Outage credit", -2500),
        ),
        printed,
      ).toBe("row");
    }
    // A dash that stands apart from the amount is a separator, not a minus.
    const separated = text(page(1, ...row("Late payment -", "$9.99", 600)));
    expect(checkQuote(separated, target("Late payment", 999))).toBe("row");
  });

  it("verifies a row with a quantity, a unit price and a total by its total only", () => {
    const pdf = text(
      page(
        1,
        piece("Call recording", 54, 600),
        piece("2", 330, 600),
        piece("$10.00", 400, 600),
        piece("$20.00", 480, 600),
      ),
    );
    expect(checkQuote(pdf, target("Call recording", 2000))).toBe("row");
    expect(checkQuote(pdf, target("Call recording", 1000))).toBe("missing");
    expect(printedRows(pdf, target("Call recording", 1000))).toBe(0);
  });

  it("does not take a label on a row that has other amounts for a stacked layout", () => {
    // The label's row carries its own amount; the reader names another that is on the page.
    const pdf = text(
      page(1, ...row("Call recording", "$20.00", 600), ...row("Auto attendant", "$10.00", 580)),
    );
    expect(checkQuote(pdf, target("Call recording", 1000))).toBe("missing");
  });
});

describe("review 12: what is an account", () => {
  it.each(["NONE", "NULL", "TBD0", "N/A", "pending", "see invoice", "ABCDEFGH"])(
    "%s is not an account number",
    (raw) => {
      expect(normalizeAccount(raw)).toBeNull();
    },
  );

  it("needs four digits, and keeps a number with letters in it", () => {
    expect(normalizeAccount("AB-1234")).toEqual({ normalized: "AB1234", last4: "1234" });
    expect(normalizeAccount("A123")).toBeNull();
    expect(normalizeAccount("1234")).toEqual({ normalized: "1234", last4: "1234" });
  });

  it("is a different account at another vendor, whatever the number", () => {
    const key = { id: "legacy", key: Buffer.alloc(32, 1) };
    const a = accountHash("12345678", "att_business", key);
    expect(accountHash("12345678", "nextiva", key)).not.toBe(a);
    expect(accountHash("12345678", "att_business", key)).toBe(a);
  });

  it("reads no account from a bill that says NONE", async () => {
    const result = await run("scan-pdf", (a) => void (a.header.accountNumber = "NONE"));
    expect(result.account).toBeNull();
  });
});

describe("review 14: a vendor is the whole printed name", () => {
  it.each([
    "Charter Oak Telephone",
    "Verizon Connect",
    "Cox Marine Supply",
    "Frontier Airlines",
    "Lumen Lighting Co",
    "Spectrum Brands",
    "Comcast Business Park Associates",
  ])("%s is not a vendor Jane knows", (name) => expect(resolveVendor(name)).toBeNull());

  it.each([
    ["Comcast Business, LLC", "comcast_business"],
    ["AT&T Corp.", "att_business"],
    ["AT&T Mobility LLC", "att_business"],
    ["T-Mobile USA, Inc.", "tmobile_business"],
    ["Charter Communications, Inc.", "spectrum_business"],
    ["VERIZON WIRELESS", "verizon_business"],
  ])("%s is %s", (name, key) => expect(resolveVendor(name)?.key).toBe(key));
});

describe("review 15: a dropped connection and a few statuses are worth another try", () => {
  const stub = (error: unknown) =>
    (() => ({
      messages: {
        create: vi.fn(async () => {
          throw error;
        }),
      },
    })) as never;
  const file = {
    bytes: loadFixture("cable-three-page").bytes,
    contentType: "application/pdf" as const,
  };

  it.each([
    [
      "a dropped connection (no status)",
      new Anthropic.APIConnectionError({ message: "connection reset" }),
      "api_connection",
      true,
    ],
    [
      "a connection that timed out",
      new Anthropic.APIConnectionTimeoutError({ message: "timed out" }),
      "api_connection",
      true,
    ],
    [
      "a request timeout, 408",
      new Anthropic.APIError(408, undefined, "timeout", undefined),
      "api_408",
      true,
    ],
    [
      "a conflict, 409",
      new Anthropic.APIError(409, undefined, "conflict", undefined),
      "api_409",
      true,
    ],
    [
      "a bad request, 400",
      new Anthropic.APIError(400, undefined, "bad", undefined),
      "api_400",
      false,
    ],
    [
      "an authentication error, 401",
      new Anthropic.APIError(401, undefined, "no", undefined),
      "api_401",
      false,
    ],
  ])("%s", async (_, error, reason, again) => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    expect(await readBill(file, { claude: stub(error) })).toEqual({
      kind: "failed",
      reason,
      again,
    });
    vi.unstubAllEnvs();
  });
});

describe("review 16: nothing can overflow a whole-number column", () => {
  it("refuses an amount above the cap, and a reading whose sum is above a whole-number column", async () => {
    expect(parseAmountCents("999,999.99")).toBe(99_999_999);
    expect(parseAmountCents("1,000,000.00")).toBeNull();
    const result = await run("scan-pdf", (a) => {
      const base = a.lines.find((l) => !l.isSubtotal)!;
      a.lines = Array.from({ length: 30 }, () => ({
        ...structuredClone(base),
        amount: "999999.99",
      }));
      a.header.newCharges = "999999.99";
    });
    expect(result.status).toBe("needs_review");
    expect(result.reasons).toContain("amount_too_large");
    expect(result.sumCents).toBeGreaterThan(INT4_MAX);
  });
});
