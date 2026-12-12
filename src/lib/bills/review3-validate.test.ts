import { describe, expect, it } from "vitest";
import { datesIn } from "./printed-dates";
import type { PdfText } from "./pdf-text";
import { dayInFile } from "./quotes";
import type { ReaderAnswer } from "./schema";
import { loadFixture } from "./test-fixtures";
import { isPayment, validateReading } from "./validate";

// Round 3 (G9, G10): the promotion tie by the stock sentence, and the date forms a header may print.

type Bill = Extract<ReaderAnswer, { isBill: true }>;
const scan = { kind: "scan", pageCount: 3 } as const;

function cable(change: (answer: Bill) => void = () => undefined) {
  const { answer, contentType } = loadFixture("cable-three-page");
  const copy = structuredClone(answer);
  change(copy);
  return validateReading({ answer: copy, pdf: scan, contentType, today: "2026-12-09" });
}
const tied = (quote: string, extra: (a: Bill) => void = () => undefined) =>
  cable((a) => {
    a.notes[1].quote = quote;
    extra(a);
  }).notes[1].linePosition;

describe("G9: the stock sentence ties to its discount line", () => {
  it("ties 'Promotional price ends ...' to the one promotional discount on the bill", () => {
    expect(tied("Promotional price ends Feb 20, 2027")).not.toBeNull();
    expect(tied("Promo price ends Feb 20, 2027")).not.toBeNull(); // promo / promotional are one word
  });

  it("does not tie it when the sentence names neither the amount nor a word of its own", () => {
    expect(tied("Offer ends Feb 20, 2027")).toBeNull();
    expect(tied("Your price ends Feb 20, 2027")).toBeNull();
    expect(tied("Autopay discount ends Feb 20, 2027")).toBeNull();
    expect(tied("Pricing ends Feb 20, 2027")).toBeNull();
  });

  it("does not tie it when another credit on the bill shares its one word", () => {
    const rival = (a: Bill) => {
      const credit = a.lines.find((l) => l.description.startsWith("Outage credit"))!;
      credit.description = "Promotional outage credit";
    };
    expect(tied("Promotional price ends Feb 20, 2027", rival)).toBeNull();
  });

  it("still ties by the amount, or by two of its words", () => {
    expect(tied("Your $20.00 savings end Feb 20, 2027")).not.toBeNull();
    expect(tied("New customer discount ends Feb 20, 2027")).not.toBeNull();
  });
});

describe("G10: the forms a printed date may take", () => {
  it.each([
    ["Dec 5, 2026"],
    ["12/05/2026"],
    ["12-05-2026"],
    ["2026/12/05"],
    ["2026-12-05"],
    ["05-Dec-2026"],
    ["Dec-05-2026"],
    ["5 December 2026"],
    ["12/5/26"],
  ])("finds %s as 2026-12-05", (printed) => {
    expect(datesIn(`Bill date: ${printed}`)).toEqual(["2026-12-05"]);
  });

  it("does not take a bit of one date for another", () => {
    expect(datesIn("Ref 112-05-20267")).toEqual([]);
    expect(datesIn("Due 12-05")).toEqual([]);
  });

  it("holds a header's bill date against a file that prints it any of those ways", () => {
    const pdf = (text: string): PdfText => ({
      kind: "text",
      pageCount: 1,
      pages: [{ page: 1, pieces: [{ str: text, x: 10, y: 700, width: 100, fontSize: 10 }] }],
    });
    for (const printed of ["12-05-2026", "2026/12/05", "05-Dec-2026"]) {
      expect(dayInFile(pdf(`Bill date ${printed}`), "2026-12-05"), printed).toBe(true);
      expect(dayInFile(pdf(`Bill date ${printed}`), "2026-12-06"), printed).toBe(false);
    }
    // Printed the other way round, the reader's American reading is not found: never found wrong.
    expect(dayInFile(pdf("Bill date 05-12-2026"), "2026-12-05")).toBe(false);
  });
});

describe("a waiver or a reversal is not a payment", () => {
  it.each(["Late payment fee waived", "Late payment fee reversal", "Payment fee adjustment"])(
    "%s",
    (label) => {
      expect(isPayment(label, "Activity", -1000)).toBe(false);
    },
  );
  it("a payment still is", () => {
    expect(isPayment("Payment received, thank you", "Activity", -1000)).toBe(true);
  });
});
