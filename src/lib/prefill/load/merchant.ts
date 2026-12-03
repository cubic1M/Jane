import { APP_STORE_STEPS, CANCEL_METHODS } from "@/config/cancel-methods";
import { dayLabel } from "@/lib/day-label";
import { normalizeMerchant } from "@/data-sources/merchant";
import { priceRunStart } from "@/detection/rules/price-increase";
import type { ActionType, PrismaClient } from "@/generated/prisma/client";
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

// The draft action each kind of finding is read through (the same privacy-safe cut as the drafts).
const ACTION_OF: Partial<Record<FindingRow["type"], ActionType>> = {
  subscription_review: "cancel_subscription",
  price_increase: "fight_price_increase",
  duplicate_charge: "request_refund",
  charge_after_cancel: "request_refund",
  trial_conversion: "request_refund",
};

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

// Whether a merchant name is one of these names, by the whole-name rule (generic words and
// punctuation aside), not by one name being inside the other.
export function isCompany(name: string, names: readonly string[]): boolean {
  const wanted = signature(name);
  return wanted !== "" && names.some((n) => signature(n) === wanted);
}

// Whether a directory row is this charge's company: the row's name (or key) is the charge's name by the
// whole-name rule, or the steps file (which holds the company's names by the same rule) says the charge
// is a company whose names include the row's. The row's own list of other names is not trusted: a row
// can list a different product among them (the seed's YouTube Premium row lists "youtube tv").
export function directoryRowIsCompany(
  chargeKey: string,
  row: { name: string; key: string },
): boolean {
  if (isCompany(chargeKey, [row.name, row.key])) return true;
  const method = cancelMethodOf(chargeKey);
  return method !== null && isCompany(row.name, [method.merchant, ...method.aliases]);
}

// A name that still reads like a statement line: a processor's star, or a store number.
const statementLike = (name: string): boolean => /[*#]|\d{3,}/.test(name);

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

// The refund request's own paths, from the finding's evidence. A double charge asks back only the EXTRA
// charge (one purchase stays); a charge after cancelling, every charge since; a trial that became a charge,
// the full-price one. The total is the sum of the lines and must equal the card's own figure
// (evidence.refundCents): when it does not, nothing is offered rather than a figure Jane cannot stand behind.
const REFUND_WHY = {
  duplicate_charge: "It looks like I was charged twice for one purchase.",
  charge_after_cancel: "I cancelled, but I was still charged.",
  trial_conversion: "It looks like a trial turned into a charge I did not mean to keep.",
} as const;
const REFUND_LABEL = {
  duplicate_charge: "the second charge",
  charge_after_cancel: "charged after cancelling",
  trial_conversion: "the charge after the trial",
} as const;

// The first day of the run of charges at the latest price, from the finding's evidence charges (in the
// order the rule saw them). Null unless every charge has a day and a whole-cent amount.
export function priceRoseOn(raw: unknown): string | null {
  const charges = list(raw).map(obj);
  if (charges.length === 0) return null;
  const dated = charges.map((c) => ({ date: c.date, cents: wholeCents(c.amountCents) }));
  if (dated.some((c) => typeof c.date !== "string" || !ISO_DAY.test(c.date) || c.cents === null)) {
    return null;
  }
  const start = priceRunStart(dated.map((c) => c.cents as number));
  return start === null ? null : (dated[start].date as string);
}

export function refundContext(finding: FindingRow): Context {
  const type = finding.type;
  if (
    type !== "duplicate_charge" &&
    type !== "charge_after_cancel" &&
    type !== "trial_conversion"
  ) {
    return {};
  }
  const evidence = obj(finding.evidence);
  const charges = list(evidence.charges)
    .map(obj)
    .flatMap((c) => {
      const cents = wholeCents(c.amountCents);
      return typeof c.date === "string" && ISO_DAY.test(c.date) && cents !== null && cents > 0
        ? [{ date: c.date, cents }]
        : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
  const asked =
    type === "duplicate_charge"
      ? charges.slice(1)
      : type === "trial_conversion"
        ? charges.slice(-1)
        : charges;
  const total = asked.reduce((sum, c) => sum + c.cents, 0);
  const figure = wholeCents(evidence.refundCents);
  if (asked.length === 0 || figure === null || total !== figure) return {};
  const context: Context = {
    "charges.lines": {
      value: asked.map((c) => ({ date: c.date, cents: c.cents, label: REFUND_LABEL[type] })),
      source: "bank",
    },
    "charges.total": { value: total, source: "bank" },
  };
  const cancelled = text(evidence.cancelledOn);
  if (type === "charge_after_cancel" && cancelled && ISO_DAY.test(cancelled)) {
    context["cancelled.on"] = { value: cancelled, source: "bank" };
    context["charges.why"] = {
      value: `I cancelled on ${dayLabel(cancelled, { year: true })}, but I was still charged.`,
    };
  } else {
    context["charges.why"] = { value: REFUND_WHY[type] };
  }
  return context;
}

export async function loadMerchantContext(
  finding: FindingRow,
  { client }: { client?: PrismaClient } = {},
): Promise<Loaded> {
  const empty: Loaded = { context: {}, subject: null, aboutName: null };
  const payload = draftPayload(ACTION_OF[finding.type] ?? "cancel_subscription", finding)?.payload;
  const given = payload?.facts.merchant ?? null;
  if (!given) return empty;
  const normalized = normalizeMerchant(given);
  const key = normalized?.key ?? null;
  // The name the card shows (the evidence's own, "YouTube TV"), unless it still reads like a statement
  // line ("SQ *GYM 4821": a processor's prefix, a store number), when the cleaned name stands in. A
  // name with a long number in it is never used.
  const name =
    statementLike(given) && normalized?.name && !hasTooManyDigits(normalized.name)
      ? normalized.name
      : given;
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

  // A price rise (K1): what it was, what it is, the day of the first charge at the new price.
  if (finding.type === "price_increase") {
    const evidence = obj(finding.evidence);
    const before = wholeCents(evidence.priorAverageCents);
    if (before !== null && before > 0) context["price.before"] = { value: before, source: "bank" };
    if (cents !== null && cents > 0) context["price.now"] = { value: cents, source: "bank" };
    // The day of the FIRST charge at the new price (the run of charges near the latest one, by the rule
    // that found the rise), never the last charge's day: the finding stands while a few charges have come
    // at the new price. With no dated charges to tell (a stream known only by its averages) it is left
    // out, and the sentence that needs it with it.
    const roseOn = priceRoseOn(evidence.charges);
    if (roseOn) context["price.rose_on"] = { value: roseOn, source: "bank" };
  }
  // A refund request (K2): the charges asked back, their total and why they look wrong.
  Object.assign(context, refundContext(finding));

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

  const { merchant: found } = await companyFacts(given, { client });
  // A directory row reaches the sheet only when it IS this company, by the same whole-name rule as the
  // steps (cancelMethodOf): the directory's loose match put YouTube Premium's page on a YouTube TV
  // charge. Otherwise the sheet has no page and no reviewed email from the directory.
  const row = found && key && directoryRowIsCompany(key, found) ? found : null;
  if (row?.cancelUrl) context["merchant.cancelUrl"] = { value: row.cancelUrl };
  if (row?.supportUrl) context["merchant.supportUrl"] = { value: row.supportUrl };
  // Only an address a person on the team has checked (reviewedAt); never the suggested one.
  const reviewed = row?.reviewedAt ? validEmail(row.supportEmail) : null;
  if (reviewed) context["merchant.supportEmail"] = { value: reviewed };

  return {
    context,
    subject: key ? { kind: "merchant", key } : null,
    aboutName: name,
  };
}
