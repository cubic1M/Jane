import { describe, expect, it, vi } from "vitest";

// A file that makes the parser hang is not waited for: it is treated as a scan.
vi.mock("unpdf", () => ({
  getDocumentProxy: () => new Promise(() => undefined),
  extractTextItems: vi.fn(),
  inspectPages: vi.fn(),
}));

import { pdfPageCount, readPdfText } from "./pdf-text";

describe("a PDF the parser never finishes", () => {
  it("is unreadable after the time limit, never a hang", async () => {
    const started = Date.now();
    expect(await readPdfText(Buffer.from("%PDF-1.7"), { timeoutMs: 30 })).toEqual({
      kind: "unreadable",
    });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("has no page count either", async () => {
    expect(await pdfPageCount(Buffer.from("%PDF-1.7"), { timeoutMs: 30 })).toBeNull();
  });
});
