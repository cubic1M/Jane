"use server";

import { redirect } from "next/navigation";
import { MAX_DOCUMENT_BYTES, documentTooBig } from "@/config/documents";
import { STATEMENT_TRIAL_NO_DOCUMENTS } from "@/config/statement-trial";
import { deleteBill } from "@/lib/bills/delete";
import { requireBusiness } from "@/lib/bills/enabled";
import { addBill, retryBill } from "@/lib/bills/upload";
import { noteInterest } from "@/lib/bills/view";
import { FINDING_CODES } from "@/config/bills";
import { jobAfter } from "./job-after";
import { hit } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { trackQuietly } from "@/lib/track-quietly";
import { isStatementTrialUser } from "@/lib/trial-ids";

// What a person does on /business: give Jane a bill, try a failed one again, say they want Jane to
// handle a finding, delete a bill. Each checks the bill check is on (a 404 when it is not), who is
// asking, and that the bill is theirs (a bill that is someone else's is a missing one).

export type FormState = { ok: boolean; message: string } | null;

export async function uploadBill(_previous: FormState, formData: FormData): Promise<FormState> {
  requireBusiness();
  const user = await requireUser();
  // A bill is stored and goes to Claude: neither is for a temporary try.
  if (isStatementTrialUser(user.id)) return { ok: false, message: STATEMENT_TRIAL_NO_DOCUMENTS };
  if (!(await hit("businessBills", user.id)).ok) {
    return { ok: false, message: "That's a lot of bills at once. Try again in an hour." };
  }
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose a file." };
  // Checked again on the bytes; this stops an oversized file before it is read.
  if (file.size > MAX_DOCUMENT_BYTES) return { ok: false, message: documentTooBig() };

  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await addBill(user.id, {
    file: { name: file.name, type: file.type, size: file.size },
    bytes,
  });
  if (!result.ok) return { ok: false, message: result.error };
  jobAfter(result.jobId);
  redirect(`/business/bills/${result.id}`);
}

export async function tryAgain(billId: string): Promise<void> {
  requireBusiness();
  const user = await requireUser();
  // A second read sends the whole bill to Claude again, so it counts against the same limit as a new bill.
  if (!(await hit("businessBills", user.id)).ok) redirect(`/business/bills/${billId}?busy=1`);
  const result = await retryBill(user.id, billId);
  jobAfter(result.jobId);
  redirect(`/business/bills/${billId}`);
}

export async function removeBill(billId: string): Promise<void> {
  requireBusiness();
  const user = await requireUser();
  await deleteBill(user.id, billId);
  redirect("/business");
}

// "Let Jane handle it": records the interest and does nothing else. Findings are made again whenever a
// bill of the account changes, so there is no finding row to hold a click: the finding's code is in
// the analytics event, and the bill keeps the first time.
export async function handleBill(billId: string, code: string | null): Promise<FormState> {
  requireBusiness();
  const user = await requireUser();
  const known = code !== null && (FINDING_CODES as readonly string[]).includes(code);
  if (!(await noteInterest(user.id, billId, new Date()))) {
    return { ok: false, message: "That bill is gone. Refresh the page." };
  }
  await trackQuietly(user.id, "business_handle_clicked", { code: known ? code : null });
  return { ok: true, message: "Thanks. Jane has noted it." };
}

// The report was opened (from the page's effect, not its render: a page that loads ahead of time is
// not someone looking at it).
export async function reportViewed(billId: string): Promise<void> {
  // Refuses like every other action here: returning quietly while the check is off would let a call by
  // nobody "succeed" (the access proof runs with it off).
  requireBusiness();
  const user = await requireUser();
  const { billStatus } = await import("@/lib/bills/view");
  if (!(await billStatus(user.id, billId))) return;
  await trackQuietly(user.id, "business_report_viewed");
}
