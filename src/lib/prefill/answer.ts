import { entryById } from "@/config/prefill";
import { sheetOn } from "@/config/prefill-flags";
import { onSampleDataOnly } from "@/lib/concierge-mode";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { loadSheet, type AppliedAnswer } from "@/lib/prefill/load/sheet";
import { loadView, type SheetView } from "@/lib/prefill/view";
import { writeRecordFact } from "@/lib/record/store";
import { checkRecordValue, type RecordValueProblem } from "@/lib/record/validate";

// Answering one blank of a sheet (design note E). The subject is never from the client: the ref is
// resolved to the signed-in person's own finding or tax year (loadSheet), and the value is checked by
// the blank's own type through the store's validators. An answer is KEPT (written through the store)
// only when the blank has a record fact to be written to and the person is not on sample data and the
// company is not in a sensitive category; otherwise the sheet comes back with the answer applied in
// memory, and nothing is written. Nothing here logs or audits a value (the store writes its own audit
// line: the key and the area).

export type AnswerInput = {
  entry: string;
  ref: string;
  blank: string;
  value: string;
  // Answers already given on this page that were not kept (sample data, a sensitive company), so the
  // fresh sheet still shows them.
  applied: AppliedAnswer[];
};

export type AnswerResult =
  | { ok: true; view: SheetView; kept: boolean; note: string | null }
  | { ok: false; status: 400 | 404; error: string };

export const NOT_FOUND = "Not found.";
const CANT_ANSWER = "That can't be answered here.";
const SAYS: Record<RecordValueProblem, string> = {
  name: "Use letters, spaces and . ' - , · only, with at least two letters, like Priya Raman.",
  email: "Enter one email address, like priya@example.com.",
  digits: "Leave out long numbers. Jane doesn't keep them.",
  choice: "Pick one of the choices.",
};
const FULL = "Jane is keeping as much as it can for now. Forget something first.";

// At most this many earlier answers ride along with one more.
const MAX_APPLIED = 12;
const MAX_VALUE_CHARS = 300;

type Options = { client?: PrismaClient; now?: Date };

export async function answerBlank(
  userId: string,
  input: AnswerInput,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<AnswerResult> {
  const entry = entryById(input.entry);
  if (!entry) return { ok: false, status: 404, error: NOT_FOUND };
  // Off for this person (a real account, until the flag is turned on): the same nothing, and no
  // answer is taken or kept.
  if (!sheetOn(await onSampleDataOnly(userId, { client }))) {
    return { ok: false, status: 404, error: NOT_FOUND };
  }
  const blank = entry.blanks.find((b) => b.id === input.blank);
  if (!blank?.ask) return { ok: false, status: 400, error: CANT_ANSWER };
  const ask = blank.ask;
  const choices = ask.choices?.map((c) => c.value);

  // Earlier in-page answers: only for blanks that can be answered, each as long as the store allows.
  const earlier = input.applied
    .filter(
      (a) =>
        a.blank !== blank.id &&
        entry.blanks.some((b) => b.id === a.blank && b.ask) &&
        typeof a.value === "string" &&
        a.value.length <= MAX_VALUE_CHARS,
    )
    .slice(0, MAX_APPLIED);

  // The ref first: another person's finding, a made-up one and a wrong kind of one are all this one
  // answer, whatever the value is.
  const loaded = await loadSheet(userId, entry.id, input.ref, { client, now, applied: earlier });
  if (!loaded) return { ok: false, status: 404, error: NOT_FOUND };

  const value = typeof input.value === "string" ? input.value.slice(0, MAX_VALUE_CHARS + 1) : "";
  const checked = checkRecordValue(ask.type, value, { choices });
  if (!checked.ok) return { ok: false, status: 400, error: SAYS[checked.problem] };

  let kept = false;
  if (loaded.canStore && ask.writes) {
    const subject = ask.about === "subject" ? loaded.subject : { kind: "self" as const };
    if (subject) {
      const written = await writeRecordFact(
        userId,
        {
          key: ask.writes,
          subject,
          value: checked.value,
          origin: "told",
          sourceRef: `fill:${entry.id}:${blank.id}`,
          ...(loaded.aboutName ? { merchantName: loaded.aboutName } : {}),
          choices,
        },
        { client, now },
      );
      if (written.ok) kept = true;
      else if (written.reason === "cap") return { ok: false, status: 400, error: FULL };
      else if (
        written.reason !== "sample" &&
        written.reason !== "sensitive" &&
        written.reason !== "subject"
      ) {
        return {
          ok: false,
          status: 400,
          error: SAYS[written.reason as RecordValueProblem] ?? CANT_ANSWER,
        };
      }
    }
  }

  const next = kept ? earlier : [...earlier, { blank: blank.id, value: checked.value }];
  const view = await loadView(userId, entry.id, input.ref, { client, now, applied: next });
  if (!view) return { ok: false, status: 404, error: NOT_FOUND };
  return {
    ok: true,
    view,
    kept,
    note: kept
      ? null
      : loaded.sample
        ? // Said once, at the top of the sheet ("Sample data: nothing you type here is saved").
          null
        : loaded.sensitive
          ? "Jane doesn't keep anything about this company, so it asks again next time."
          : "Used on this page only.",
  };
}
