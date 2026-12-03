import { RECORD_FACTS, type RecordFactKey } from "@/config/record-facts";
import { entryById } from "@/config/prefill";
import type { PrismaClient } from "@/generated/prisma/client";
import { onSampleDataOnly } from "@/lib/concierge-mode";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { fill } from "@/lib/prefill/fill";
import { feeRefundKey } from "@/lib/outcomes";
import { loadBankContext } from "@/lib/prefill/load/bank";
import { loadMerchantContext } from "@/lib/prefill/load/merchant";
import type { Loaded } from "@/lib/prefill/load/shared";
import { loadTaxContext } from "@/lib/prefill/load/tax";
import type { Entry, RecordHit, RecordReader, Sheet } from "@/lib/prefill/types";
import {
  merchantIsSensitive,
  readRecordFacts,
  type RecordFactView,
  type RecordSubject,
} from "@/lib/record/store";
import { checkRecordValue } from "@/lib/record/validate";
import { isTrialEmail, isTrialUser } from "@/lib/trial-ids";
import { todayOf } from "@/lib/today";

// Opens a sheet (design note E). The subject is never a client string: the ref is a finding id or a
// tax year, and a finding is looked up through the signed-in person's own scoped helper, so another
// person's id and a made-up one both find nothing, and `loadSheet` answers null for both alike. It
// picks the loader for the entry's kind of subject, reads the person's record ONCE, and calls the
// pure filler. Nothing is written, logged or counted here. A failed read throws; the page says so in
// one sentence and its other parts go on.

export type AppliedAnswer = { blank: string; value: string };

export type LoadedSheet = {
  entry: Entry;
  sheet: Sheet;
  ref: string;
  // A person on sample data: the sheet is made from their sample data, and nothing is kept.
  sample: boolean;
  // Whether an answer can be kept: false for sample data, for a merchant in a sensitive category and
  // when nothing can be kept about the subject. The sheet still asks, and the answer lives only in
  // the page.
  canStore: boolean;
  sensitive: boolean;
  subject: RecordSubject | null;
  aboutName: string | null;
  // The finding the sheet was opened for, or the tax year.
  findingId: string | null;
  year: number | null;
};

const REF = /^[A-Za-z0-9_-]{1,64}$/;
const YEAR = /^\d{4}$/;
const YEARS_EITHER_SIDE = 10;

type Options = { client?: PrismaClient; now?: Date; applied?: readonly AppliedAnswer[] };

const sameSubject = (view: RecordFactView, subject: RecordSubject | null): boolean =>
  subject !== null &&
  subject.kind !== "self" &&
  view.subject.kind === subject.kind &&
  view.subject.key === subject.key;

// What a blank would read from the record, by the key it is answered under. A blank with no key of
// its own to write (the person's own name, changed on What Jane knows) is answered in the page only,
// under the first record fact it reads.
function recordKeyOf(entry: Entry, blankId: string): RecordFactKey | null {
  const blank = entry.blanks.find((b) => b.id === blankId);
  if (!blank?.ask) return null;
  return (
    blank.ask.writes ??
    (blank.fill.find((f) => f.from === "record") as { key: RecordFactKey } | undefined)?.key ??
    null
  );
}

function readerOf(
  views: readonly RecordFactView[],
  subject: RecordSubject | null,
  entry: Entry,
  applied: readonly AppliedAnswer[],
  today: string,
): RecordReader {
  const overlay = new Map<RecordFactKey, string>();
  for (const answer of applied) {
    const blank = entry.blanks.find((b) => b.id === answer.blank);
    const key = recordKeyOf(entry, answer.blank);
    if (!blank?.ask || !key) continue;
    // The same check the store runs: a value the store would refuse is not applied either.
    const checked = checkRecordValue(RECORD_FACTS[key].type, answer.value, {
      choices: blank.ask.choices?.map((c) => c.value),
    });
    if (checked.ok) overlay.set(key, checked.value);
  }
  return (key, about): RecordHit | null => {
    const typed = overlay.get(key);
    if (typed !== undefined) return { value: typed, source: "told", asOf: today };
    const view = views.find(
      (v) =>
        v.key === key && (about === "self" ? v.subject.kind === "self" : sameSubject(v, subject)),
    );
    return view ? { value: view.value, source: view.source, asOf: view.asOf } : null;
  };
}

// A made-up address: a reserved top-level name (RFC 2606: .invalid, .test, .example, .localhost) or a
// trial person's own. It is never filled into a message (Copy would carry an internal id).
const RESERVED_ADDRESS = /\.(?:invalid|test|example|localhost)$/i;
// What a Try person's account holds for a name when no persona was chosen; not a person's name.
const NOT_A_NAME = /^sample person$/i;

// The signed-in account's name and email as the sheet may use them: a trial person's address, an
// address on a reserved domain and a name that is not a person's are left out, so the blank asks.
export function accountDetails(
  userId: string,
  me: { name?: string | null; email?: string | null } | null,
): { name: string | null; email: string | null } {
  const name = me?.name?.trim() || null;
  const email = me?.email?.trim() || null;
  return {
    name: name && !NOT_A_NAME.test(name) ? name : null,
    email:
      email && !isTrialUser(userId) && !isTrialEmail(email) && !RESERVED_ADDRESS.test(email)
        ? email
        : null,
  };
}

// Whether a message to the bank about this finding has been marked sent (its watch row exists).
async function sentRequest(
  userId: string,
  findingId: string,
  client: PrismaClient,
): Promise<boolean> {
  return (
    (await scopedFor(userId, client).suggestionOutcomes.count({
      where: { suggestionKey: feeRefundKey(findingId) },
    })) > 0
  );
}

export async function loadSheet(
  userId: string,
  entryId: string,
  ref: string,
  { client = defaultClient, now = new Date(), applied = [] }: Options = {},
): Promise<LoadedSheet | null> {
  const entry = entryById(entryId);
  if (!entry) return null;
  const db = scopedFor(userId, client);

  // Resolve the ref to the person's own finding or tax year; anything else is the same nothing.
  let loaded: Loaded;
  let findingId: string | null = null;
  let year: number | null = null;
  if (entry.about === "tax_year") {
    if (!YEAR.test(ref)) return null;
    const asked = Number(ref);
    const thisYear = Number((await todayOf(userId, { client, now })).slice(0, 4));
    if (Math.abs(asked - thisYear) > YEARS_EITHER_SIDE) return null;
    year = asked;
    loaded = await loadTaxContext(userId, asked, { client, now });
  } else {
    if (!REF.test(ref)) return null;
    const finding = await db.findings.findFirst({
      where: { id: ref },
      select: { id: true, type: true, evidence: true },
    });
    if (!finding || !entry.leadsFrom.findingTypes?.includes(finding.type)) return null;
    findingId = finding.id;
    const found =
      entry.about === "merchant"
        ? await loadMerchantContext(finding, { client })
        : await loadBankContext(userId, finding, {
            client,
            // A message already sent keeps the fees it listed: once the bank credits them the sheet must
            // still open (and say what came back), not shrink or vanish with each credit.
            live: !(await sentRequest(userId, finding.id, client)),
          });
    if (!found) return null;
    loaded = found;
  }

  // Read once: the record, the person's own name and email, whether they are on sample data, and
  // their own day.
  const sampleRead = onSampleDataOnly(userId, { client });
  const meRead = db.me.findUnique({ where: { id: userId }, select: { name: true, email: true } });
  const dayRead = todayOf(userId, { client, now });
  // All started together and awaited together, so a failure of one cannot leave another unhandled.
  const [sample, me, today] = await Promise.all([sampleRead, meRead, dayRead]);
  const views = sample ? [] : await readRecordFacts(userId, { client });

  // A merchant in a sensitive category: the sheet fills and asks, and nothing is kept about it.
  const merchantKey = loaded.subject?.kind === "merchant" ? loaded.subject.key : null;
  const sensitive =
    entry.about === "merchant" &&
    merchantKey !== null &&
    (await merchantIsSensitive(merchantKey, loaded.aboutName ?? undefined, client));
  const canStore = !sample && !sensitive && (entry.about === "tax_year" || loaded.subject !== null);

  const sheet = fill(entry, {
    ref,
    record: readerOf(views, loaded.subject, entry, applied, today),
    context: loaded.context,
    account: accountDetails(userId, me),
    flags: { sample },
  });
  return {
    entry,
    sheet,
    ref,
    sample,
    canStore,
    sensitive,
    subject: loaded.subject,
    aboutName: loaded.aboutName,
    findingId,
    year,
  };
}
