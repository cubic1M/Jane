import { APP_STORE_STEPS, CANCEL_METHODS } from "@/config/cancel-methods";
import { dayLabel } from "@/lib/day-label";
import { normalizeMerchant } from "@/data-sources/merchant";
import type { PrismaClient } from "@/generated/prisma/client";
import { prepareExplainInput } from "@/lib/explain-input";
import { draftPayload } from "@/lib/drafts";
import { companyFacts } from "@/lib/merchants";
import { billedVia } from "@/lib/prefill/load/billed-via";
import { ISO_DAY, list, obj, text, wholeCents, type Loaded } from "@/lib/prefill/load/shared";
import type { Context } from "@/lib/prefill/types";
import { checkEmail, hasTooManyDigits } from "@/lib/record/validate";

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

// Words a company's name carries without saying which of its products a charge is: a legal ending,
// the site it was bought on, how it is billed. Taken out of a name before it is compared.
const GENERIC_WORDS = new Set([
  "inc",
  "llc",
  "ltd",
  "co",
  "corp",
  "corporation",
  "com",
  "www",
  "subscription",
  "membership",
  "monthly",
  "annual",
  "yearly",
  "payment",
  "payments",
  "billing",
  "bill",
  "online",
  "us",
  "usa",
  "services",
  "service",
  "recurring",
  "autopay",
  "the",
  "ab",
  "subscr",
  "subs",
  "sub",
]);

// What a name comes to once the generic words and the punctuation are gone: "Claude.ai" and
// "claude ai" are the same, "Netflix Inc" is "netflix", and "YouTube TV" is "youtubetv".
const signature = (name: string): string =>
  name
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => !GENERIC_WORDS.has(word.replace(/[^a-z0-9]/g, "")))
    .join("")
    .replace(/[^a-z0-9]/g, "");

// The company's own documented way to end it. The match is on the WHOLE name, by structure: the name
// without its generic words must be one of the company's names. A name that adds anything more says
// it is another product (YouTube TV is not YouTube Premium; an OpenAI API charge is not ChatGPT), so
// it gets no steps rather than another product's.
export function cancelMethodOf(merchantKey: string) {
  const wanted = signature(merchantKey);
  if (wanted === "") return null;
  return (
    CANCEL_METHODS.find((m) =>
      [m.merchant, ...m.aliases].some((name) => signature(name) === wanted),
    ) ?? null
  );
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
  const given = payload?.facts.merchant ?? null;
  if (!given) return empty;
  const normalized = normalizeMerchant(given);
  const key = normalized?.key ?? null;
  // The name as a person writes it: a name that still reads like a statement line ("SQ *GYM 4821",
  // with a processor's prefix and a store number) goes into an email's subject as the company's
  // own name, and a name with a long number in it is never used as it is.
  const name = normalized?.name && !hasTooManyDigits(normalized.name) ? normalized.name : given;
  if (hasTooManyDigits(name)) return empty;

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

  const via = billedVia(latestDescriptor(finding.evidence));
  context["merchant.billedVia"] = { value: via };
  // A charge that looks billed through an app store: that store's own steps, with its page and the
  // day it was read.
  if (via !== "direct") {
    const store = APP_STORE_STEPS[via];
    context["merchant.storeSteps"] = { value: [...store.steps] };
    context["merchant.storeSource"] = {
      value: `${store.store}'s help page, ${store.url}, read ${dayLabel(store.readOn, { year: true })}`,
    };
  }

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
