import { describe, expect, it } from "vitest";
import type { PageText, PdfText, TextPiece } from "./pdf-text";
import { checkQuote } from "./quotes";
import { loadFixture, loadPdf } from "./test-fixtures";

const piece = (str: string, x: number, y: number): TextPiece => ({
  str,
  x,
  y,
  width: 40,
  fontSize: 10,
});
const text = (...pages: PageText[]): PdfText => ({ kind: "text", pageCount: pages.length, pages });
const page = (n: number, ...pieces: TextPiece[]): PageText => ({ page: n, pieces });

describe("checkQuote: on the same row", () => {
  it("finds a label and its amount as two runs in a row", () => {
    const pdf = text(
      page(1, piece("Business Internet 300 Mbps", 54, 600), piece("$89.99", 480, 600)),
    );
    expect(checkQuote(pdf, { page: 1, label: "Business Internet 300 Mbps", cents: 8999 })).toBe(
      "row",
    );
  });

  it("does not care which run the file lists first", () => {
    const pdf = text(
      page(1, piece("$89.99", 480, 600), piece("Business Internet 300 Mbps", 54, 600)),
    );
    expect(checkQuote(pdf, { page: 1, label: "business internet 300 mbps", cents: 8999 })).toBe(
      "row",
    );
  });

  it("finds a middle column between them", () => {
    const pdf = text(
      page(
        1,
        piece("Static IP 8", 54, 500),
        piece("Nov 18 - Dec 17", 300, 500),
        piece("$25.00", 480, 500),
      ),
    );
    expect(checkQuote(pdf, { page: 1, label: "Static IP 8", cents: 2500 })).toBe("row");
  });

  it("takes a baseline a little off as the same row, and a whole row off as another", () => {
    const near = text(page(1, piece("Modem rental", 54, 600), piece("$14.00", 480, 603)));
    expect(checkQuote(near, { page: 1, label: "Modem rental", cents: 1400 })).toBe("row");
    const far = text(page(1, piece("Modem rental", 54, 600), piece("$14.00", 480, 585)));
    expect(checkQuote(far, { page: 1, label: "Modem rental", cents: 1400 })).toBe("page");
  });

  it("reads a credit by its digits however it is printed", () => {
    for (const shown of ["-$25.00", "($25.00)", "$25.00 CR", "25.00-"]) {
      const pdf = text(page(1, piece("Outage credit", 54, 600), piece(shown, 480, 600)));
      expect(checkQuote(pdf, { page: 1, label: "Outage credit", cents: -2500 })).toBe("row");
    }
  });

  it("reads thousands separators and a missing leading zero", () => {
    const big = text(page(1, piece("Circuit", 54, 600), piece("$1,250.00", 480, 600)));
    expect(checkQuote(big, { page: 1, label: "Circuit", cents: 125_000 })).toBe("row");
    const small = text(page(1, piece("Late fee", 54, 600), piece("$.50", 480, 600)));
    expect(checkQuote(small, { page: 1, label: "Late fee", cents: 50 })).toBe("row");
  });
});

describe("checkQuote: only on the page", () => {
  it("accepts a label with its amount on the next row", () => {
    const pdf = text(page(1, piece("Service call", 54, 600), piece("$149.00", 480, 585)));
    expect(checkQuote(pdf, { page: 1, label: "Service call", cents: 14_900 })).toBe("page");
  });

  it("finds a row whatever order the file lists its runs in", () => {
    const pdf = text(
      page(1, piece("$149.00", 480, 100), piece("Late fee", 54, 100), piece("$3.00", 480, 500)),
    );
    expect(checkQuote(pdf, { page: 1, label: "Late fee", cents: 14_900 })).toBe("row");
  });
});

describe("checkQuote: not there", () => {
  const pdf = text(
    page(1, piece("Internet", 54, 600), piece("$112.50", 480, 600)),
    page(2, piece("Voice", 54, 600), piece("$20.00", 480, 600)),
  );

  it("says missing for a label that is not on the page", () => {
    expect(checkQuote(pdf, { page: 1, label: "Static IP", cents: 11_250 })).toBe("missing");
  });

  it("says missing for an amount that is not on the page", () => {
    expect(checkQuote(pdf, { page: 1, label: "Internet", cents: 9999 })).toBe("missing");
  });

  it("does not take 12.50 for a part of 112.50", () => {
    expect(checkQuote(pdf, { page: 1, label: "Internet", cents: 1250 })).toBe("missing");
    expect(checkQuote(pdf, { page: 1, label: "Internet", cents: 11_250 })).toBe("row");
  });

  it("says missing for the right text on the wrong page, or a page that is not there", () => {
    expect(checkQuote(pdf, { page: 2, label: "Internet", cents: 11_250 })).toBe("missing");
    expect(checkQuote(pdf, { page: 9, label: "Internet", cents: 11_250 })).toBe("missing");
  });

  it("says missing for a label with nothing in it", () => {
    expect(checkQuote(pdf, { page: 1, label: " - ", cents: 11_250 })).toBe("missing");
  });

  it("finds a sentence with no amount, and not one that was made up", () => {
    const sentence = text(page(1, piece("Your discount ends on Jan 31, 2027.", 54, 300)));
    expect(
      checkQuote(sentence, { page: 1, label: "Your discount ends on Jan 31, 2027", cents: null }),
    ).toBe("row");
    expect(
      checkQuote(sentence, { page: 1, label: "Your discount ends on Feb 28, 2027", cents: null }),
    ).toBe("missing");
  });
});

describe("checkQuote: a line that breaks across a page", () => {
  const label = "Static address block, service for the second location";
  const one = page(
    1,
    piece("Page 1 of 2", 54, 750),
    piece("Static address block, service for the", 54, 90),
    piece("$12.00", 480, 90),
  );
  const two = page(
    2,
    piece("Page 2 of 2", 54, 750),
    piece("Service activity: Phone", 54, 720),
    piece("second location", 66, 700),
  );

  it("finds it when the first words end one page and the rest begin the next", () => {
    expect(checkQuote(text(one, two), { page: 1, label, cents: 1200 })).toBe("page");
    expect(checkQuote(text(one, two), { page: 2, label, cents: 1200 })).toBe("page");
  });

  it("does not find it when the next page says something else", () => {
    const other = page(2, piece("Page 2 of 2", 54, 750), piece("Totals and remit to", 54, 720));
    expect(checkQuote(text(one, other), { page: 1, label, cents: 1200 })).toBe("missing");
  });

  it("does not treat a short label as a broken one", () => {
    const a = page(1, piece("Fee", 54, 90));
    const b = page(2, piece("Tax", 54, 700));
    expect(checkQuote(text(a, b), { page: 1, label: "Fee Tax", cents: null })).toBe("missing");
  });
});

describe("checkQuote: nothing to check against", () => {
  it.each([
    [null],
    [{ kind: "scan", pageCount: 2 } as PdfText],
    [{ kind: "unreadable" } as PdfText],
  ])("is unchecked for %j, never missing", (pdf) => {
    expect(checkQuote(pdf, { page: 1, label: "Anything", cents: 100 })).toBe("unchecked");
  });
});

describe("checkQuote on the fixtures' own PDFs", () => {
  it("finds every line of the bill whose text layer lists amounts before labels", async () => {
    const pdf = await loadPdf("blocks-three-col");
    if (pdf.kind !== "text") throw new Error("expected a text layer");
    const second = pdf.pages[1].pieces.map((p) => p.str);
    // The text layer is not in reading order: an amount comes before its label.
    expect(second.indexOf("$64.99")).toBeLessThan(
      second.indexOf("1. Internet 50 Promotional Offer"),
    );
    const { answer } = loadFixture("blocks-three-col");
    for (const line of answer.lines) {
      const cents = Math.round(parseFloat(line.amount) * 100);
      const result = checkQuote(pdf, { page: line.page, label: line.description, cents });
      expect(result, line.quote).not.toBe("missing");
    }
  });
});
