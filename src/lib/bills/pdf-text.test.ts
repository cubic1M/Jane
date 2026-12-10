import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pdfPageCount, readPdfText } from "./pdf-text";
import { loadFixture, loadPdf, TEXT_FIXTURES } from "./test-fixtures";

describe("readPdfText", () => {
  it.each(TEXT_FIXTURES)("reads the text layer of %s with where each piece sits", async (name) => {
    const pdf = await loadPdf(name);
    expect(pdf.kind).toBe("text");
    if (pdf.kind !== "text") return;
    expect(pdf.pageCount).toBe(loadFixture(name).expected.pageCount);
    expect(pdf.pages).toHaveLength(pdf.pageCount);
    const pieces = pdf.pages.flatMap((p) => p.pieces);
    expect(pieces.length).toBeGreaterThan(20);
    for (const p of pieces) {
      expect(p.str.trim()).not.toBe("");
      expect(Number.isFinite(p.x) && Number.isFinite(p.y) && p.fontSize > 0).toBe(true);
    }
  });

  it("keeps the label and the amount as separate pieces", async () => {
    const pdf = await loadPdf("cable-three-page");
    if (pdf.kind !== "text") throw new Error("expected text");
    const strings = pdf.pages[1].pieces.map((p) => p.str);
    expect(strings).toContain("Business Internet 300 Mbps");
    expect(strings).toContain("$89.99");
  });

  it("calls a PDF with no text a scan, with its page count", async () => {
    expect(await loadPdf("scan-pdf")).toEqual({ kind: "scan", pageCount: 3 });
  });

  it("calls a PDF that will not open unreadable, and never throws", async () => {
    expect(await loadPdf("corrupt-pdf")).toEqual({ kind: "unreadable" });
    expect(await readPdfText(new Uint8Array())).toEqual({ kind: "unreadable" });
    expect(await readPdfText(Buffer.from("not a pdf at all"))).toEqual({ kind: "unreadable" });
    expect(await readPdfText(loadFixture("image-png").bytes)).toEqual({ kind: "unreadable" });
  });

  it("reads no text from a PDF with more pages than allowed", async () => {
    const { bytes } = loadFixture("cable-three-page");
    expect(await readPdfText(bytes, { maxPages: 2 })).toEqual({ kind: "scan", pageCount: 3 });
  });

  it("leaves the caller's bytes alone", async () => {
    const { bytes } = loadFixture("cable-three-page");
    const before = Buffer.from(bytes);
    await readPdfText(bytes);
    expect(bytes.equals(before)).toBe(true);
    expect(bytes.byteLength).toBeGreaterThan(0);
  });
});

describe("pdfPageCount", () => {
  it("counts a PDF's pages, and is null for what is not one", async () => {
    expect(await pdfPageCount(loadFixture("wireless-long").bytes)).toBe(14);
    expect(await pdfPageCount(loadFixture("scan-pdf").bytes)).toBe(3);
    expect(await pdfPageCount(loadFixture("corrupt-pdf").bytes)).toBeNull();
    expect(await pdfPageCount(Buffer.from("x"))).toBeNull();
  });
});

describe("the PDF parser build", () => {
  // A bill is a stranger's file. The build of pdf.js inside unpdf has no way to run code from it, and
  // this fails if an upgrade brings one in.
  const build = readFileSync("node_modules/unpdf/dist/pdfjs.mjs", "utf8");

  it("has no eval and no Function constructor", () => {
    expect(build).not.toMatch(/\beval\s*\(/);
    expect(build).not.toMatch(/new\s+Function\s*\(/);
    expect(build).not.toMatch(/isEvalSupported/);
  });

  it("is pinned to an exact version", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    expect(pkg.dependencies.unpdf).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.devDependencies.pdfkit).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
