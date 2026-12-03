import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { sheetOn } from "@/config/prefill-flags";
import { onSampleDataOnly } from "@/lib/concierge-mode";
import { loadSheet, type AppliedAnswer, type LoadedSheet } from "@/lib/prefill/load/sheet";
import { cancelCheck, type CheckLine } from "@/lib/prefill/check-line";
import { payeeCheck } from "@/lib/prefill/payee-line";
import { refundCheck } from "@/lib/prefill/refund-line";
import { mailtoFor } from "@/lib/prefill/mailto";
import type { Entry, Missing, Sheet } from "@/lib/prefill/types";
import { accountLine, countLine } from "@/lib/prefill/words";
import { localDate, timezoneOf, todayOf } from "@/lib/today";

// What the screen is given about one sheet (design note E): the sheet itself, the words around it, and
// what the person may do with it. Plain data, safe to hand to the browser: it holds what the person
// is about to see and nothing the page does not show (no id of a bank or a merchant).

export type SheetView = {
  entryId: string;
  ref: string;
  title: string;
  about: Entry["about"];
  // The company or bank the sheet is about, as the person knows it.
  aboutName: string | null;
  sample: boolean;
  // Whether an answer can be kept at all (false for sample data and a sensitive company).
  canStore: boolean;
  sensitive: boolean;
  // By blank id: an answer to this blank is kept for good (it has a record fact to be written to).
  keeps: Record<string, boolean>;
  // By blank id: how a blank is answered (the box or the taps), so a filled value can be changed.
  asks: Record<string, Pick<Missing, "type" | "choices">>;
  sheet: Sheet;
  // The person's own day.
  today: string;
  countLine: string | null;
  accountLine: string | null;
  // By index into sheet.parts: the link that opens their mail app (a message part only; never for
  // sample data). Nothing is sent by it.
  mailto: Record<number, string>;
  // The do-it-yourself decision this sheet belongs to, so "I did it" has something to mark.
  decisionId: string | null;
  doneOn: string | null;
  doneLabel: string;
  doneWord: "sent" | "done";
  // What the person's own transactions say about it since they marked it done, as facts, with the rule
  // that decides it (src/lib/prefill/check-line.ts). Null before it is done, or for a sheet with no check.
  check: CheckLine | null;
  // Where the told answers of a tax sheet are changed.
  changeHref: string | null;
};

export function viewOf(
  loaded: LoadedSheet,
  {
    decisionId = null,
    doneOn = null,
    today,
    check = null,
  }: {
    decisionId?: string | null;
    doneOn?: string | null;
    today: string;
    check?: CheckLine | null;
  },
): SheetView {
  const { entry, sheet } = loaded;
  const mailto: Record<number, string> = {};
  if (!loaded.sample) {
    sheet.parts.forEach((part, i) => {
      if (part.kind !== "message") return;
      const link = mailtoFor(part);
      if (link) mailto[i] = link;
    });
  }
  const keeps: Record<string, boolean> = {};
  const asks: SheetView["asks"] = {};
  for (const blank of entry.blanks) {
    if (!blank.ask) continue;
    keeps[blank.id] = loaded.canStore && blank.ask.writes !== undefined;
    asks[blank.id] = {
      type: blank.ask.type,
      ...(blank.ask.choices ? { choices: blank.ask.choices } : {}),
    };
  }
  const tax = entry.about === "tax_year";
  return {
    entryId: entry.id,
    ref: loaded.ref,
    title: entry.title,
    about: entry.about,
    aboutName: loaded.aboutName,
    sample: loaded.sample,
    canStore: loaded.canStore,
    sensitive: loaded.sensitive,
    keeps,
    asks,
    sheet,
    today,
    // A tax sheet shows no count: it is a list of papers and what the person told Jane.
    countLine: tax ? null : countLine(sheet.counts),
    accountLine: tax ? null : accountLine(sheet.accountUsed),
    mailto,
    decisionId,
    doneOn,
    doneLabel: entry.about === "bank_account" ? "I sent it" : "I did it",
    // A message to the bank that was sent: nothing to congratulate and nothing counted.
    doneWord: entry.about === "bank_account" ? "sent" : "done",
    check,
    changeHref: tax ? "/taxes" : null,
  };
}

// The person's own do-it-yourself decision for a finding, if they took "Show me how".
async function diyDecisionOf(userId: string, findingId: string, client: PrismaClient) {
  const decision = await scopedFor(userId, client).decisions.findFirst({
    where: { findingId, choice: "diy", undoneAt: null },
    orderBy: { createdAt: "desc" },
    select: { id: true, diyDoneAt: true },
  });
  if (!decision) return { decisionId: null, doneOn: null };
  return {
    decisionId: decision.id,
    doneOn: decision.diyDoneAt
      ? localDate(decision.diyDoneAt, await timezoneOf(userId, { client }))
      : null,
  };
}

type Options = { client?: PrismaClient; now?: Date; applied?: readonly AppliedAnswer[] };

// A sheet as the screen needs it, or null (the same nothing for another person's ref and a made-up
// one). Throws when a read fails: the caller says so in one sentence.
export async function loadView(
  userId: string,
  entryId: string,
  ref: string,
  { client = defaultClient, now = new Date(), applied = [] }: Options = {},
): Promise<SheetView | null> {
  const loaded = await loadSheet(userId, entryId, ref, { client, now, applied });
  if (!loaded) return null;
  const today = await todayOf(userId, { client, now });
  const decision = loaded.findingId
    ? await diyDecisionOf(userId, loaded.findingId, client)
    : { decisionId: null, doneOn: null };
  // A sheet marked done: what the watch on it shows, as facts and never a promise. A cancel sheet reads
  // the charge's watch, a sent message to the bank the fee refund watch.
  const watching = loaded.entry.check?.kind === "outcome" ? loaded.entry.check.watch : null;
  const check =
    decision.doneOn && loaded.findingId && watching === "charge_stops"
      ? await cancelCheck(
          userId,
          loaded.findingId,
          { doneOn: decision.doneOn, who: loaded.aboutName, today },
          { client, now },
        )
      : decision.doneOn && loaded.findingId && watching === "fee_refund"
        ? await refundCheck(
            userId,
            loaded.findingId,
            { doneOn: decision.doneOn, today },
            { client, now },
          )
        : decision.doneOn &&
            loaded.findingId &&
            (watching === "bill_drops" || watching === "refund")
          ? await payeeCheck(
              userId,
              loaded.findingId,
              watching,
              { doneOn: decision.doneOn, who: loaded.aboutName, today },
              { client, now },
            )
          : null;
  return viewOf(loaded, { ...decision, today, check });
}

// What a page does with a sheet: not on for this person, nothing to show, a failed read (one plain
// sentence, the page's other parts still work), or the sheet.
export type PageSheet = { state: "off" | "none" | "failed" } | { state: "ok"; view: SheetView };

export async function sheetForPage(
  userId: string,
  entryId: string | null,
  ref: string,
  { client = defaultClient, now = new Date() }: Omit<Options, "applied"> = {},
  onFail: (error: unknown) => void = () => undefined,
): Promise<PageSheet> {
  if (!entryId) return { state: "none" };
  try {
    if (!sheetOn(await onSampleDataOnly(userId, { client }))) return { state: "off" };
    const view = await loadView(userId, entryId, ref, { client, now });
    // A sheet for a finding opens only after the person's own Yes (their do-it-yourself decision): its
    // steps say "You said yes".
    if (!view || (view.about !== "tax_year" && view.decisionId === null)) return { state: "none" };
    return { state: "ok", view };
  } catch (error) {
    onFail(error);
    return { state: "failed" };
  }
}
