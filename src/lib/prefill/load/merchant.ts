import { CANCEL_METHODS } from "@/config/cancel-methods";
import { merchantMatches } from "@/detection/helpers";
import { normalizeMerchant } from "@/data-sources/merchant";
import type { PrismaClient } from "@/generated/prisma/client";
import { prepareExplainInput } from "@/lib/explain-input";
import { draftPayload } from "@/lib/drafts";
import { companyFacts } from "@/lib/merchants";
import { billedVia } from "@/lib/prefill/load/billed-via";
import { ISO_DAY, list, obj, text, wholeCents, type Loaded } from "@/lib/prefill/load/shared";
import type { Context } from "@/lib/prefill/types";
import { checkEmail } from "@/lib/record/validate";

// The merchant loader (design note E): for a subscription finding, what the cancel sheet knows about
// the company and its latest charge. Read through the same privacy-safe cut the drafts use
// (draftPayload and prepareExplainInput: merchant, latest charge, never a description), plus Jane's
// own lists: the company's directory row and what its own help page says (cancel-methods.ts).
//
// A support email is used only when it is the company's own documented cancellation email, or the
// team has reviewed the directory row. A suggested address (found by a model) is never read.
// The charge's descriptor is read once, for the one word "apple / google / direct"; nothing of it
// reaches the sheet.

type FindingRow = { type: Parameters<typeof draftPayload>[1]["type"]; evidence: unknown };

const validEmail = (value: string | null | undefined): string | null => {
  if (!value) return null;
  const checked = checkEmail(value);
  return checked.ok ? checked.value : null;
};

// The company's own documented way to end it, by whole-word match on its normalized name.
export function cancelMethodOf(merchantKey: string) {
  return CANCEL_METHODS.find((m) => merchantMatches(merchantKey, m.aliases)) ?? null;
}

// The newest charge's descriptor, for billedVia only.
function latestDescriptor(evidence: unknown): string | null {
  const charges = list(obj(evidence).charges).map(obj);
  const dated = charges.filter((c) => typeof c.date === "string" && ISO_DAY.test(c.date));
  dated.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return text(dated.at(-1)?.description);
}

export async function loadMerchantContext(
  finding: FindingRow,
  { client }: { client?: PrismaClient } = {},
): Promise<Loaded> {
  const empty: Loaded = { context: {}, subject: null, aboutName: null };
  const payload = draftPayload("cancel_subscription", finding)?.payload;
  const name = payload?.facts.merchant ?? null;
  if (!name) return empty;
  const normalized = normalizeMerchant(name);
  const key = normalized?.key ?? null;

  const context: Context = { "merchant.name": { value: name, source: "bank" } };

  // The latest charge, from the cut's own list of charges.
  const charges = prepareExplainInput(
    { type: finding.type, evidence: finding.evidence, annualSavingsCents: null },
    { allCharges: true },
  ).input.charges.filter((c) => ISO_DAY.test(c.date));
  const last = charges
    .map((c) => c.date)
    .sort()
    .at(-1);
  if (last) context["stream.lastCharge"] = { value: last, source: "bank" };
  const cents = wholeCents(obj(finding.evidence).lastAmountCents);
  if (cents !== null && cents > 0) context["stream.lastAmount"] = { value: cents, source: "bank" };

  context["merchant.billedVia"] = { value: billedVia(latestDescriptor(finding.evidence)) };

  const method = key ? cancelMethodOf(key) : null;
  const source = method?.sources.find((s) => /^https:\/\//i.test(s)) ?? null;
  // Steps only with the page they come from named beside them. A "phone:" line is left out: Jane
  // makes no calls, and the research's note on one it could not find a number for is no help to
  // the person.
  const steps = method?.steps.filter((step) => !/^phone:/i.test(step.trim())) ?? [];
  if (method && source && steps.length > 0) {
    context["merchant.cancelSteps"] = { value: steps };
    context["merchant.cancelSource"] = { value: `${method.merchant}'s help page, ${source}` };
  }
  const documented = validEmail(method?.email);
  if (documented) context["merchant.cancelEmail"] = { value: documented };

  const { merchant: row } = await companyFacts(name, { client });
  if (row?.cancelUrl) context["merchant.cancelUrl"] = { value: row.cancelUrl };
  // Only an address a person on the team has checked (reviewedAt); never the suggested one.
  const reviewed = row?.reviewedAt ? validEmail(row.supportEmail) : null;
  if (reviewed) context["merchant.supportEmail"] = { value: reviewed };

  return {
    context,
    subject: key ? { kind: "merchant", key } : null,
    aboutName: name,
  };
}
