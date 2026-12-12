import { Client } from "pg";
import { encryptBytes } from "../src/lib/crypto";
import { classifyLine } from "../src/lib/bills/classify";
import { buildFindings, type RuleBill } from "../src/lib/bills/findings";
import { longDay } from "../src/lib/bills/report";
import { addDays } from "../src/lib/dates";
import { loadFixture, loadPdf } from "../src/lib/bills/test-fixtures";
import { validateReading, type Validated } from "../src/lib/bills/validate";
import { E2E_DATABASE_URL } from "./db";

// Bills for the bill check's end-to-end tests, made by the real checks: the made-up bills in
// src/lib/bills/fixtures are read as a stub Claude would (their answer.json), checked, classified and run
// through every rule, and the rows are written straight into the scratch database. No Claude, no job.

process.env.TOKEN_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

// The day the made-up bills were read on (their dates are checked against it).
const TODAY = "2026-12-09";
// A page works out what is worth a look as of the day it is opened, so the days a promotion ends on are
// set from the real day, not from the bill's text: otherwise a report would change with the calendar.
const OPENED = new Date().toISOString().slice(0, 10);

type Change = (answer: ReturnType<typeof loadFixture>["answer"]) => void;
export type SeedSpec = {
  fixture: string;
  billDate?: string;
  vendorName?: string;
  change?: Change;
  // A picture, not a PDF: nothing can be checked against its file.
  asPicture?: boolean;
  // What a different bill would print: [from, to] in every line's quote, besides the amount.
  quoteChanges?: [string, string][];
  // How many days from now each promotion on the bill is stated to end. Default 73: outside the 60-day
  // window, so a bill with a promotion in it is still "nothing to flag".
  promoInDays?: number;
};

async function reading(
  spec: SeedSpec,
): Promise<{ validated: Validated; bytes: Buffer; contentType: string }> {
  const fixture = loadFixture(spec.fixture);
  const answer = structuredClone(fixture.answer);
  if (spec.billDate) answer.header.billDate = spec.billDate;
  if (spec.vendorName) answer.header.vendorName = spec.vendorName;
  spec.change?.(answer);
  // A line whose amount was changed prints the new amount in its quote, as that bill would have.
  answer.lines.forEach((line, i) => {
    const was = fixture.answer.lines[i];
    if (was && was.amount !== line.amount) {
      line.quote = line.quote.replace(`$${was.amount}`, `$${line.amount}`);
    }
    for (const [from, to] of spec.quoteChanges ?? []) line.quote = line.quote.replace(from, to);
  });
  // A picture is one page: the reader says page 1 for everything on it.
  if (spec.asPicture) {
    for (const row of [...answer.lines, ...answer.services, ...answer.notes]) row.page = 1;
    answer.header.pageCount = 1;
  }
  const contentType = spec.asPicture ? "image/png" : fixture.contentType;
  const pdf =
    spec.asPicture || contentType !== "application/pdf" ? null : await loadPdf(spec.fixture);
  const validated = validateReading({ answer, pdf, contentType, today: TODAY });
  for (const note of validated.notes) {
    if (note.kind !== "promo_end" || !note.onDate) continue;
    const ends = addDays(OPENED, spec.promoInDays ?? 73);
    note.quote = note.quote.replace(longDay(note.onDate), longDay(ends));
    note.onDate = ends;
  }
  return { validated, bytes: fixture.bytes, contentType };
}

const rows = (id: string, v: Validated): RuleBill => ({
  id,
  billDate: v.billDate ?? "1970-01-01",
  accountHash: v.account ? `h1:test:${v.account.normalized}` : null,
  status: v.status === "failed" ? "failed" : v.status,
  checkLevel: v.checkLevel,
  sumChecked: v.sumChecked,
  totalInFile: v.totalInFile,
  statementAddsUp: v.statementAddsUp,
  periodStart: v.periodStart,
  periodEnd: v.periodEnd,
  vendorKey: v.vendorKey,
  reason: v.reason,
  services: v.services.map((s) => ({
    position: s.position,
    kind: s.kind,
    name: s.name,
    speedDownMbps: s.speedDownMbps,
    speedUpMbps: s.speedUpMbps,
    lineCount: s.lineCount,
    phoneNumber: s.phoneNumber,
    serviceAddress: s.serviceAddress,
  })),
  lines: v.lines.map((l) => {
    const c = classifyLine(l, v.vendorKey);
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
  notes: v.notes.map((n) => ({
    id: `${id}:note:${n.position}`,
    position: n.position,
    kind: n.kind,
    onDate: n.onDate,
    linePosition: n.linePosition,
    quoteLevel: n.quoteLevel === "missing" ? null : n.quoteLevel,
  })),
});

// Bills of one person, in order, so a later one can be held against an earlier one. Returns each bill's
// id, in the order given. A spec with `reading: true` is a bill still being read: no rows, no findings.
export async function seedBills(
  userId: string,
  specs: (SeedSpec | "reading")[],
): Promise<string[]> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
    const business = `bz${suffix}`;
    await client.query(
      `INSERT INTO businesses (id, user_id, name, updated_at) VALUES ($1, $2, 'My business', now())`,
      [business, userId],
    );
    const made = await Promise.all(
      specs.map(async (spec, i) => ({
        id: `bill${suffix}${i}`,
        spec,
        read: spec === "reading" ? null : await reading(spec),
      })),
    );
    const ruleBills = made.flatMap((m) => (m.read ? [rows(m.id, m.read.validated)] : []));
    const found = buildFindings(ruleBills, OPENED);

    for (const m of made) {
      const v = m.read?.validated;
      const fixture = loadFixture(m.spec === "reading" ? "cable-three-page" : m.spec.fixture);
      const bytes = m.read?.bytes ?? fixture.bytes;
      await client.query(
        `INSERT INTO business_bills (id, user_id, business_id, status, status_reason, check_level, vendor_key,
           vendor_name_on_bill, account_hash, account_last4, invoice_number, bill_date, period_start, period_end,
           due_date, contract_end_date, previous_balance_cents, payments_cents, new_charges_cents, total_due_cents,
           page_count, file_name, content_type, size_bytes, file_sha256, reader_model, read_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27, now())`,
        [
          m.id,
          userId,
          business,
          v ? v.status : "reading",
          v?.reason ?? null,
          v?.checkLevel ?? "text_checked",
          v?.vendorKey ?? null,
          v?.vendorNameOnBill ?? null,
          v?.account ? `h1:test:${v.account.normalized}` : null,
          v?.account?.last4 ?? null,
          v?.invoiceNumber ?? null,
          v?.billDate ?? null,
          v?.periodStart ?? null,
          v?.periodEnd ?? null,
          v?.dueDate ?? null,
          v?.contractEndDate ?? null,
          v?.previousBalanceCents ?? null,
          v?.paymentsCents ?? null,
          v?.newChargesCents ?? null,
          v?.totalDueCents ?? null,
          v?.pageCount ?? 0,
          "bill.pdf",
          m.read?.contentType ?? "application/pdf",
          bytes.length,
          `sha-${m.id}`,
          v ? "e2e-stub" : null,
          v ? new Date() : null,
        ],
      );
      await client.query(
        `INSERT INTO business_bill_files (id, user_id, bill_id, encrypted_bytes) VALUES ($1,$2,$3,$4)`,
        [`${m.id}:file`, userId, m.id, Buffer.from(encryptBytes(bytes))],
      );
      if (!v) continue;
      for (const l of rows(m.id, v).lines) {
        const src = v.lines.find((x) => x.position === l.position)!;
        await client.query(
          `INSERT INTO business_bill_lines (id, user_id, bill_id, position, page, section_heading, description, quote,
             amount_cents, is_subtotal, period_start, period_end, service_position, charge_class, class_source, quote_level, source_url)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
          [
            l.id,
            userId,
            m.id,
            l.position,
            src.page,
            l.sectionHeading,
            l.description,
            src.quote,
            l.amountCents,
            l.isSubtotal,
            l.periodStart,
            l.periodEnd,
            l.servicePosition,
            l.chargeClass,
            l.classSource,
            src.quoteLevel,
            // The provider's own page, when its fee list decided what the line is (as the job saves it).
            classifyLine(src, v.vendorKey).sourceUrl,
          ],
        );
      }
      for (const s of v.services) {
        await client.query(
          `INSERT INTO business_bill_services (id, user_id, bill_id, position, page, quote, kind, name, speed_down_mbps,
             speed_up_mbps, line_count, phone_number, equipment, service_address, quote_level)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            `${m.id}:service:${s.position}`,
            userId,
            m.id,
            s.position,
            s.page,
            s.quote,
            s.kind,
            s.name,
            s.speedDownMbps,
            s.speedUpMbps,
            s.lineCount,
            s.phoneNumber,
            s.equipment,
            s.serviceAddress,
            s.quoteLevel,
          ],
        );
      }
      for (const n of v.notes) {
        await client.query(
          `INSERT INTO business_bill_notes (id, user_id, bill_id, position, page, quote, line_position, kind, on_date, quote_level)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            `${m.id}:note:${n.position}`,
            userId,
            m.id,
            n.position,
            n.page,
            n.quote,
            n.linePosition,
            n.kind,
            n.onDate,
            n.quoteLevel,
          ],
        );
      }
      for (const [i, f] of (found.get(m.id)?.findings ?? []).entries()) {
        await client.query(
          `INSERT INTO business_bill_findings (id, user_id, bill_id, code, kind, amount_cents, per, confidence_pct,
             line_ids, note_ids, facts, rule_version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,2)`,
          [
            `${m.id}:finding:${i}`,
            userId,
            m.id,
            f.code,
            f.kind,
            f.amountCents,
            f.per,
            f.confidencePct,
            f.lineIds,
            f.noteIds,
            JSON.stringify(f.facts),
          ],
        );
      }
    }
    return made.map((m) => m.id);
  } finally {
    await client.end();
  }
}

export async function billRow(billId: string) {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rows: found } = await client.query(
      `SELECT status, handle_clicked_at FROM business_bills WHERE id = $1`,
      [billId],
    );
    return found[0] as { status: string; handle_clicked_at: Date | null } | undefined;
  } finally {
    await client.end();
  }
}

export async function analyticsNames(userId: string): Promise<string[]> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rows: found } = await client.query(
      `SELECT name FROM analytics_events WHERE user_id = $1 ORDER BY created_at`,
      [userId],
    );
    return found.map((r) => r.name as string);
  } finally {
    await client.end();
  }
}

export async function setStatus(billId: string, status: string) {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(`UPDATE business_bills SET status = $2 WHERE id = $1`, [billId, status]);
  } finally {
    await client.end();
  }
}
