import { readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyLine } from "./classify";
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

// A checked reading as the rows the rules take: classified as the job will classify it, with ids made
// from the bill's own.
export function toRuleBill(
  id: string,
  result: import("./validate").Validated,
  accountHash: string | null = result.account ? `h1:test:${result.account.normalized}` : null,
): import("./findings").RuleBill {
  return {
    id,
    billDate: result.billDate ?? "1970-01-01",
    accountHash,
    status: result.status === "failed" ? "failed" : result.status,
    checkLevel: result.checkLevel,
    sumChecked: result.sumChecked,
    totalInFile: result.totalInFile,
    statementAddsUp: result.statementAddsUp,
    periodStart: result.periodStart,
    periodEnd: result.periodEnd,
    vendorKey: result.vendorKey,
    reason: result.reason,
    services: result.services.map((svc) => ({
      position: svc.position,
      kind: svc.kind,
      name: svc.name,
      speedDownMbps: svc.speedDownMbps,
      speedUpMbps: svc.speedUpMbps,
      lineCount: svc.lineCount,
      phoneNumber: svc.phoneNumber,
      serviceAddress: svc.serviceAddress,
    })),
    lines: result.lines.map((l) => {
      const c = classifyLine(l, result.vendorKey);
      return {
        id: `${id}:line:${l.position}`,
        position: l.position,
        description: l.description,
        quote: l.quote,
        sectionHeading: l.sectionHeading,
        amountCents: l.amountCents,
        isSubtotal: l.isSubtotal,
        chargeClass: c.chargeClass,
        classSource: c.source,
        pageRead: c.pageRead,
        periodStart: l.periodStart,
        periodEnd: l.periodEnd,
        servicePosition: l.servicePosition,
        quoteLevel: l.quoteLevel === "missing" ? null : l.quoteLevel,
      };
    }),
    notes: result.notes.map((n) => ({
      id: `${id}:note:${n.position}`,
      position: n.position,
      kind: n.kind,
      onDate: n.onDate,
      linePosition: n.linePosition,
      quoteLevel: n.quoteLevel === "missing" ? null : n.quoteLevel,
    })),
  };
}
