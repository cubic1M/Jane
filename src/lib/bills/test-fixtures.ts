import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PdfText } from "./pdf-text";
import { readPdfText } from "./pdf-text";
import { parseReaderAnswer, type ReaderAnswer } from "./schema";

// The made-up bills under fixtures/ (scripts/make-bill-fixtures.mjs), for the tests.
const DIR = "src/lib/bills/fixtures";

export type Fixture = {
  bytes: Buffer;
  contentType: string;
  // What a Claude stub would answer, as JSON and as the reader parses it.
  raw: Record<string, unknown>;
  answer: Extract<ReaderAnswer, { isBill: true }>;
  expected: Record<string, unknown> & { today: string };
};

export function loadFixture(name: string): Fixture {
  const json = (file: string) => JSON.parse(readFileSync(join(DIR, name, file), "utf8"));
  const expected = json("expected.json");
  const file = expected.contentType === "image/png" ? "bill.png" : "bill.pdf";
  const raw = json("answer.json");
  const answer = parseReaderAnswer(raw);
  if (!answer?.isBill) throw new Error(`${name}: not a bill`);
  return {
    bytes: readFileSync(join(DIR, name, file)),
    contentType: expected.contentType,
    raw,
    answer,
    expected,
  };
}

export async function loadPdf(name: string): Promise<PdfText> {
  return readPdfText(loadFixture(name).bytes);
}

export const TEXT_FIXTURES = [
  "cable-three-page",
  "blocks-three-col",
  "wireless-long",
  "voip-table",
  "carrier-invoice",
] as const;
