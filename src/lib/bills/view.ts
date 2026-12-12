import { RETRY_REFUSED_REASONS, VENDORS, type BillStatus, type CheckLevel } from "@/config/bills";
import { VENDOR_FEES } from "@/config/bill-fees";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { todayOf } from "@/lib/today";
import { buildFindings, isComplete, type RuleBill } from "./findings";
import { loadRuleBills } from "./rule-bills";
import { endStuckBill } from "./stuck";
import { buildReport, reportItem, type BillSummary, type Report, type ReportItem } from "./report";

// What the pages show: the person's bills and one bill's report, read through their own scoped client.
// The file is never read here (src/lib/bills/file.ts). Every word that came from a bill stays in
// `evidence`, shown as a quote; the report's own sentences hold only numbers and dates.

type Options = { client?: PrismaClient; now?: Date };

const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);
const vendorName = (key: string | null) => VENDORS.find((v) => v.key === key)?.name ?? null;

export const STATUS_LABEL: Record<BillStatus, string> = {
  uploaded: "Reading",
  reading: "Reading",
  read: "Checked",
  needs_review: "Couldn't check",
  failed: "Couldn't read",
};

export type BillRow = {
  id: string;
  // Jane's own name for the vendor when it knows it; else what the bill says; else the file's name.
  title: string;
  titleIsFromBill: boolean;
  status: BillStatus;
  statusLabel: string;
  billDate: string | null;
  // What the list says of the bill: what its report says, in a few words ("2 to look at", "Nothing to flag").
  outcome: string;
};

// What the bill check can say about one bill, as of the person's own day: the rules are run on the rows the
// checks kept, never read back from what was stored when the bill was read.
function summaryOf(bill: RuleBill): BillSummary {
  const dated = bill.notes.filter((n) => n.kind === "promo_end" || n.kind === "contract_end");
  return {
    status: bill.status,
    reason: bill.reason ?? null,
    checkLevel: bill.checkLevel,
    sumChecked: bill.sumChecked,
    complete: isComplete(bill),
    balanceOff: bill.statementAddsUp === false,
    hasFeeList: bill.vendorKey != null && bill.vendorKey in VENDOR_FEES,
    hasContractSentence: bill.notes.some((n) => n.kind === "contract_end" && n.onDate !== null),
    unusedDates: dated.filter((n) => n.onDate === null).length,
  };
}

export async function listBills(
  userId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<BillRow[]> {
  const bills = await scopedFor(userId, client).businessBills.findMany({
    select: {
      id: true,
      status: true,
      fileName: true,
      vendorKey: true,
      vendorNameOnBill: true,
      billDate: true,
    },
    orderBy: [
      { billDate: { sort: "desc", nulls: "first" } },
      { uploadedAt: "desc" },
      { id: "asc" },
    ],
  });
  const today = await todayOf(userId, { client, now });
  const rules = await loadRuleBills(userId, client);
  const found = buildFindings(rules, today);
  const ruleOf = new Map(rules.map((r) => [r.id, r]));
  return bills.map((bill) => {
    const known = vendorName(bill.vendorKey);
    const status = bill.status as BillStatus;
    const rule = ruleOf.get(bill.id);
    const result = found.get(bill.id);
    // The same report the bill's own page shows: the list never says more than it does.
    const report = rule && result ? buildReport(summaryOf(rule), result) : null;
    const outcome =
      status !== "read" || !report
        ? (STATUS_LABEL[status] ?? bill.status)
        : report.state === "findings"
          ? `${report.items.length} to look at`
          : report.hidden > 0
            ? "Nothing sure enough to flag"
            : "Nothing to flag";
    return {
      id: bill.id,
      title: known ?? bill.vendorNameOnBill ?? bill.fileName,
      titleIsFromBill: known === null,
      status,
      statusLabel: STATUS_LABEL[status] ?? bill.status,
      billDate: day(bill.billDate),
      outcome,
    };
  });
}

export type Evidence =
  | {
      kind: "line";
      id: string;
      description: string;
      quote: string;
      page: number;
      amountCents: number;
      // On an earlier bill: that bill's date.
      onBillDated: string | null;
      checked: "row" | "page" | "none";
      // The provider's own page about this charge, when its fee list decided what it is.
      sourceUrl: string | null;
    }
  | { kind: "note"; id: string; quote: string; page: number; checked: "row" | "page" | "none" };

export type ViewItem = ReportItem & { id: string; evidence: Evidence[] };

export type BillView = {
  id: string;
  title: string;
  titleIsFromBill: boolean;
  fileName: string;
  contentType: string;
  status: BillStatus;
  statusLabel: string;
  checkLevel: CheckLevel;
  pageCount: number;
  billDate: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  dueDate: string | null;
  accountLast4: string | null;
  totalDueCents: number | null;
  handleClicked: boolean;
  // A failed bill can be read again, unless the failure is one a second read cannot change.
  canRetry: boolean;
  report: Report;
  items: ViewItem[];
  lines: {
    id: string;
    page: number;
    description: string;
    amountCents: number;
    isSubtotal: boolean;
    checked: Evidence["checked"];
  }[];
  services: {
    id: string;
    page: number;
    name: string | null;
    kind: string;
    quote: string;
    lineCount: number | null;
    speedDownMbps: number | null;
    speedUpMbps: number | null;
    phoneNumber: string | null;
    equipment: string | null;
    serviceAddress: string | null;
    checked: Evidence["checked"];
  }[];
  notes: {
    id: string;
    page: number;
    quote: string;
    kind: string;
    onDate: string | null;
    checked: Evidence["checked"];
  }[];
};

const NO_LOOK = { earlierBillDate: null, priceCompared: 0, repeatLines: 0, lateFeeCredited: 0 };

const level = (value: string | null): Evidence["checked"] =>
  value === "row" || value === "page" ? value : "none";

export async function loadBillView(
  userId: string,
  billId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<BillView | null> {
  // A bill whose job never finished is ended here, so the page offers "try again" instead of waiting.
  await endStuckBill(userId, billId, { client, now });
  const db = scopedFor(userId, client);
  const bill = await db.businessBills.findFirst({
    where: { id: billId },
    select: {
      id: true,
      status: true,
      statusReason: true,
      fileName: true,
      contentType: true,
      checkLevel: true,
      pageCount: true,
      vendorKey: true,
      vendorNameOnBill: true,
      accountHash: true,
      accountLast4: true,
      billDate: true,
      periodStart: true,
      periodEnd: true,
      dueDate: true,
      contractEndDate: true,
      newChargesCents: true,
      totalDueCents: true,
      handleClickedAt: true,
    },
  });
  if (!bill) return null;
  const [lines, services, notes] = await Promise.all([
    db.businessBillLines.findMany({ where: { billId }, orderBy: { position: "asc" } }),
    db.businessBillServices.findMany({ where: { billId }, orderBy: { position: "asc" } }),
    db.businessBillNotes.findMany({ where: { billId }, orderBy: { position: "asc" } }),
  ]);

  // The findings are worked out now, as of the person's own day, from this bill's rows and those of its
  // account (a window that has passed or come near, and what was found but not sure enough, are as of
  // today). Nothing here is read back from what was stored when the bill was read.
  const today = await todayOf(userId, { client, now });
  const account = await loadRuleBills(userId, client, {
    OR: [{ id: billId }, ...(bill.accountHash ? [{ accountHash: bill.accountHash }] : [])],
  });
  const rule = account.find((r) => r.id === billId);
  const result = rule ? buildFindings(account, today).get(billId) : undefined;
  const found = result ?? { findings: [], hidden: 0, looked: NO_LOOK };

  // The rows a finding rests on can be on an earlier bill.
  const wanted = new Set(found.findings.flatMap((f) => f.lineIds));
  const own = new Map(lines.map((l) => [l.id, l]));
  const outside = [...wanted].filter((id) => !own.has(id));
  const elsewhere =
    outside.length > 0
      ? await db.businessBillLines.findMany({
          where: { id: { in: outside } },
          include: { bill: { select: { billDate: true } } },
        })
      : [];
  // What a line's evidence shows is what the check found in the file: its label, with the amount beside it.
  // The reader's whole copy of the line is not shown as found: only the label and the amount were looked for.
  const lineEvidence = new Map<string, Evidence>();
  for (const l of lines) {
    lineEvidence.set(l.id, {
      kind: "line",
      id: l.id,
      description: l.description,
      quote: l.description || l.quote,
      page: l.page,
      amountCents: l.amountCents,
      onBillDated: null,
      checked: level(l.quoteLevel),
      sourceUrl: l.sourceUrl,
    });
  }
  for (const l of elsewhere) {
    lineEvidence.set(l.id, {
      kind: "line",
      id: l.id,
      description: l.description,
      quote: l.description || l.quote,
      page: l.page,
      amountCents: l.amountCents,
      onBillDated: day(l.bill.billDate),
      checked: level(l.quoteLevel),
      sourceUrl: l.sourceUrl,
    });
  }
  const noteEvidence = new Map<string, Evidence>(
    notes.map((n) => [
      n.id,
      { kind: "note", id: n.id, quote: n.quote, page: n.page, checked: level(n.quoteLevel) },
    ]),
  );

  const status = bill.status as BillStatus;
  const known = vendorName(bill.vendorKey);
  return {
    id: bill.id,
    title: known ?? bill.vendorNameOnBill ?? bill.fileName,
    titleIsFromBill: known === null,
    fileName: bill.fileName,
    contentType: bill.contentType,
    status,
    statusLabel: STATUS_LABEL[status] ?? bill.status,
    checkLevel: bill.checkLevel as CheckLevel,
    pageCount: bill.pageCount,
    billDate: day(bill.billDate),
    periodStart: day(bill.periodStart),
    periodEnd: day(bill.periodEnd),
    dueDate: day(bill.dueDate),
    accountLast4: bill.accountLast4,
    totalDueCents: bill.totalDueCents,
    handleClicked: bill.handleClickedAt !== null,
    canRetry: status === "failed" && !RETRY_REFUSED_REASONS.includes(bill.statusReason ?? ""),
    report: rule
      ? buildReport(summaryOf(rule), found)
      : buildReport(
          {
            status,
            reason: bill.statusReason,
            checkLevel: bill.checkLevel as CheckLevel,
            sumChecked: false,
            complete: false,
            balanceOff: false,
            hasFeeList: false,
            hasContractSentence: false,
            unusedDates: 0,
          },
          found,
        ),
    items: found.findings.map((f, i) => ({
      ...reportItem(f),
      id: `${i}-${f.code}`,
      evidence: [
        ...f.lineIds
          .map((id) => lineEvidence.get(id))
          .filter((e): e is Evidence => e !== undefined),
        ...f.noteIds
          .map((id) => noteEvidence.get(id))
          .filter((e): e is Evidence => e !== undefined),
      ],
    })),
    lines: lines.map((l) => ({
      id: l.id,
      page: l.page,
      description: l.description,
      amountCents: l.amountCents,
      isSubtotal: l.isSubtotal,
      checked: level(l.quoteLevel),
    })),
    services: services.map((s) => ({
      id: s.id,
      page: s.page,
      name: s.name,
      kind: s.kind,
      quote: s.quote,
      lineCount: s.lineCount,
      speedDownMbps: s.speedDownMbps,
      speedUpMbps: s.speedUpMbps,
      phoneNumber: s.phoneNumber,
      equipment: s.equipment,
      serviceAddress: s.serviceAddress,
      checked: level(s.quoteLevel),
    })),
    notes: notes.map((n) => ({
      id: n.id,
      page: n.page,
      quote: n.quote,
      kind: n.kind,
      onDate: day(n.onDate),
      checked: level(n.quoteLevel),
    })),
  };
}

// Whether a bill is the person's, and its status: the status route's answer.
export async function billStatus(
  userId: string,
  billId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<{ status: BillStatus; reason: string | null } | null> {
  await endStuckBill(userId, billId, { client, now });
  const bill = await scopedFor(userId, client).businessBills.findFirst({
    where: { id: billId },
    select: { status: true, statusReason: true },
  });
  return bill ? { status: bill.status as BillStatus, reason: bill.statusReason } : null;
}

// "Let Jane handle it": a note of interest on the bill, and nothing else. True when the bill is theirs.
export async function noteInterest(
  userId: string,
  billId: string,
  now: Date,
  { client = defaultClient }: Options = {},
): Promise<boolean> {
  const { count } = await scopedFor(userId, client).businessBills.updateMany({
    where: { id: billId, handleClickedAt: null },
    data: { handleClickedAt: now },
  });
  if (count > 0) return true;
  return (await scopedFor(userId, client).businessBills.count({ where: { id: billId } })) > 0;
}
