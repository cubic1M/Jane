import { describe, expect, it } from "vitest";
import { LATE_FEE_WORDS } from "@/config/bills";
import type { PdfText } from "./pdf-text";
import type { ReaderAnswer } from "./schema";
import { classifyLine } from "./classify";
import { dayInFile, headingInFile, numberInFile, printedRowTexts } from "./quotes";
import { loadFixture, loadPdf } from "./test-fixtures";
import { validateReading, type ValidateInput } from "./validate";

// The second independent read (F10, F11, F13, and F6's link between a sentence and a line): what the
// reader copied from the header, the headings and the lines is held against the file's own text.

type Bill = Extract<ReaderAnswer, { isBill: true }>;
const TODAY = "2026-12-09";

async function run(
  name: string,
  change: (answer: Bill) => void = () => undefined,
  overrides: Partial<ValidateInput> = {},
) {
  const { answer, contentType } = loadFixture(name);
  const copy = structuredClone(answer);
  change(copy);
  const pdf = contentType === "application/pdf" ? await loadPdf(name) : null;
  return validateReading({ answer: copy, pdf, contentType, today: TODAY, ...overrides });
}

// A text PDF made of rows of text, one run each.
const pdfOf = (...pages: string[][]): PdfText => ({
  kind: "text",
  pageCount: pages.length,
  pages: pages.map((rows, p) => ({
    page: p + 1,
    pieces: rows.map((str, i) => ({
      str,
      x: 50,
      y: 700 - i * 20,
      width: str.length * 5,
      fontSize: 10,
    })),
  })),
});

describe("F10: the header's values are held against the file", () => {
  it("keeps every header value that the file prints", async () => {
    const result = await run("cable-three-page");
    expect(result).toMatchObject({
      status: "read",
      billDate: "2026-11-12",
      periodStart: "2026-11-12",
      periodEnd: "2026-12-11",
      dueDate: "2026-12-02",
      newChargesCents: 20728,
      totalDueCents: 20728,
      previousBalanceCents: 0,
      paymentsCents: 0,
      statementAddsUp: true,
    });
    expect(result.account?.last4).toBe("0931");
  });

  it("does not use a bill date the file does not print, and ends the reading", async () => {
    const result = await run("cable-three-page", (a) => void (a.header.billDate = "2026-11-19"));
    expect(result.billDate).toBeNull();
    expect(result.status).toBe("needs_review");
    expect(result.reasons).toEqual(["bill_date_not_found"]);
  });

  it("does not use a due date, a period, an invoice number or a total the file does not print", async () => {
    const result = await run("cable-three-page", (a) => {
      a.header.dueDate = "2026-12-03";
      a.header.periodStart = "2026-11-13";
      a.header.invoiceNumber = "40009999999";
      a.header.totalDue = "300.00";
      a.header.previousBalance = "77.77";
      a.header.payments = "-77.77";
    });
    expect(result.status).toBe("read");
    expect(result).toMatchObject({
      dueDate: null,
      periodStart: null,
      periodEnd: null,
      invoiceNumber: null,
      totalDueCents: null,
      previousBalanceCents: null,
      paymentsCents: null,
      statementAddsUp: null,
    });
    // What it printed is still used.
    expect(result.billDate).toBe("2026-11-12");
    expect(result.newChargesCents).toBe(20728);
  });

  it("does not group a bill under an account number the file does not print", async () => {
    const result = await run(
      "cable-three-page",
      (a) => void (a.header.accountNumber = "8812 4470 0932"),
    );
    expect(result.account).toBeNull();
    expect((await run("cable-three-page")).account?.last4).toBe("0931");
  });

  it("holds nothing against a scan or a picture: there is no text to hold it against", async () => {
    const result = await run("cable-three-page", (a) => void (a.header.billDate = "2026-11-19"), {
      pdf: { kind: "scan", pageCount: 3 },
    });
    expect(result.billDate).toBe("2026-11-19");
    expect(result.checkLevel).toBe("scan");
  });

  describe("how a value is found in the text", () => {
    it("finds a day printed in any of the usual ways, and a month and day with the year printed elsewhere", () => {
      const pdf = pdfOf(
        ["Bill date: Nov 12, 2026", "Due 12/02/2026", "Period Nov 12 - Dec 11"],
        ["Page 2 of 2 2026"],
      );
      expect(dayInFile(pdf, "2026-11-12")).toBe(true);
      expect(dayInFile(pdf, "2026-12-02")).toBe(true);
      expect(dayInFile(pdf, "2026-12-11")).toBe(true); // Dec 11 and the year 2026 are both printed
      expect(dayInFile(pdf, "2026-11-13")).toBe(false);
      expect(dayInFile(pdf, "2025-12-11")).toBe(false); // that year is not printed
      expect(dayInFile(null, "2026-11-12")).toBeNull();
      expect(dayInFile({ kind: "scan", pageCount: 1 }, "2026-11-12")).toBeNull();
    });

    it("finds an account number however it is spaced, and never a piece of a longer one", () => {
      const pdf = pdfOf([
        "Account no. 8812 4470 0931",
        "Invoice #INV-40001234",
        "Phone 415-555-0142",
      ]);
      expect(numberInFile(pdf, "881244700931")).toBe(true);
      expect(numberInFile(pdf, "inv40001234")).toBe(true);
      expect(numberInFile(pdf, "40001234")).toBe(true);
      expect(numberInFile(pdf, "4470")).toBe(true); // a word of its own
      expect(numberInFile(pdf, "447009")).toBe(false);
      expect(numberInFile(pdf, "88124470093")).toBe(false); // part of the number only
      expect(numberInFile(pdf, "")).toBe(false);
    });

    it("finds a heading on its page or an earlier one, and says nothing of an empty one", () => {
      const pdf = pdfOf(["Regular monthly charges", "Internet $10.00"], ["Internet cont. $5.00"]);
      expect(headingInFile(pdf, 1, "Regular monthly charges")).toBe(true);
      expect(headingInFile(pdf, 2, "Regular monthly charges")).toBe(true); // carried over a page break
      expect(headingInFile(pdf, 1, "Surcharges and fees")).toBe(false);
      expect(headingInFile(pdf, 2, "")).toBe(true);
      expect(headingInFile(null, 1, "Anything")).toBeNull();
    });
  });
});

describe("F11: the bill's own balance, held against what the file prints", () => {
  it("adds up for a bill that prints all four, and says so when it does not", async () => {
    expect((await run("wireless-long")).statementAddsUp).toBe(true);
    // The previous balance changed to another amount the bill prints.
    const off = await run("wireless-long", (a) => void (a.header.previousBalance = "535.96"));
    expect(off.statementAddsUp).toBe(false);
    expect(off.status).toBe("read");
  });
});

describe("F13: what the reader copied is taken from the file", () => {
  it("takes a line's period from the file's own row, not from the reader's copy of the line", async () => {
    const result = await run("monthly-november", (a) => {
      const internet = a.lines.find((l) => l.description === "Business Internet 300")!;
      internet.quote = internet.quote.replace("Nov 1 - Nov 30", "Oct 1 - Oct 31");
    });
    const line = result.lines.find((l) => l.description === "Business Internet 300")!;
    expect(line).toMatchObject({ periodStart: "2026-11-01", periodEnd: "2026-11-30" });
  });

  it("gives a line no period the file does not print for it, even if the reader's copy has one", async () => {
    const result = await run("cable-three-page", (a) => {
      const internet = a.lines.find((l) => l.description.startsWith("Business Internet"))!;
      internet.quote = `${internet.quote} Oct 1 - Oct 31`;
    });
    const line = result.lines.find((l) => l.description.startsWith("Business Internet"))!;
    expect(line.periodStart).toBeNull();
  });

  it("takes no period at all from a scan or a picture", async () => {
    const result = await run("monthly-november", () => undefined, {
      pdf: { kind: "scan", pageCount: 1 },
    });
    expect(result.lines.every((l) => l.periodStart === null && l.periodEnd === null)).toBe(true);
  });

  it("reads the period from the rows that print the line whole, and only if they agree", () => {
    const pdf = pdfOf(["Internet Nov 1 - Nov 30", "$89.99"], ["Static IP Nov 1 - Nov 30 $15.00"]);
    const target = (page: number, label: string, cents: number) => ({ page, label, cents });
    // Label and amount on different rows: not on one row, so no period is read.
    expect(printedRowTexts(pdf, target(1, "Internet", 8999))).toEqual([]);
    expect(printedRowTexts(pdf, target(2, "Static IP", 1500))).toEqual([
      "Static IP Nov 1 - Nov 30 $15.00",
    ]);
    expect(printedRowTexts(null, target(2, "Static IP", 1500))).toEqual([]);
  });

  it("does not let a heading the file does not print decide what a line is", async () => {
    const result = await run("cable-three-page", (a) => {
      for (const line of a.lines)
        if (line.page === 3) line.sectionHeading = "Company surcharges and fees";
    });
    const fee = result.lines.find((l) => l.description === "Universal connectivity charge")!;
    expect(fee.sectionHeading).toBe("");
    expect(classifyLine(fee, null).chargeClass).not.toBe("unlisted_fee");
    // A heading the file does print is kept.
    const kept = await run("cable-three-page");
    expect(
      kept.lines.find((l) => l.description === "Universal connectivity charge")?.sectionHeading,
    ).toBe("Taxes, surcharges and fees");
  });
});

describe("F6: a sentence is tied to a discount line only when it says which", () => {
  const scan = { pdf: { kind: "scan", pageCount: 3 } as const };

  it("keeps the tie when the sentence prints the line's amount or shares its words", async () => {
    const byWords = await run("cable-three-page", () => undefined, scan);
    expect(byWords.notes.find((n) => n.linePosition !== null)?.quote).toBe(
      "Promotional discount ends Feb 20, 2027",
    );
    const byAmount = await run(
      "cable-three-page",
      (a) => void (a.notes[1].quote = "Your $20.00 credit ends Feb 20, 2027"),
      scan,
    );
    expect(byAmount.notes[1].linePosition).not.toBeNull();
  });

  it("drops the tie when the sentence names neither, or only a word every discount has", async () => {
    for (const quote of [
      "Offer ends Feb 20, 2027",
      "Your autopay discount ends Feb 20, 2027",
      "Special pricing ends Feb 20, 2027 for $5.00 off something else",
    ]) {
      const result = await run("cable-three-page", (a) => void (a.notes[1].quote = quote), scan);
      expect(result.notes[1].linePosition, quote).toBeNull();
    }
  });
});

describe("F9: the late-fee words", () => {
  const late = new RegExp(LATE_FEE_WORDS, "i");
  it.each([
    "Late payment fee",
    "Late payment",
    "Late charge",
    "Late penalty",
    "Finance charge",
    "Finance charges",
    "Past due fee",
    "Past due charge",
    "Overdue charge",
    "Delinquency fee",
    "Interest charge",
  ])("%s is a late fee", (label) => {
    expect(late.test(label)).toBe(true);
    expect(
      classifyLine({ description: label, sectionHeading: "Activity", amountCents: 999 }, null)
        .chargeClass,
    ).toBe("late_fee");
  });

  it.each([
    "Payment received",
    "Returned payment fee",
    "Reconnection fee",
    "Plate fee",
    "Interest in service",
  ])("%s is not one", (label) => {
    expect(late.test(label)).toBe(false);
  });
});
