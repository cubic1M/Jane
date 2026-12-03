import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { FillSheetClient } from "@/components/fill-sheet-client";
import { entryById } from "@/config/prefill";
import { buildCard } from "@/lib/cards";
import { selfServe } from "@/lib/diy";
import { fill } from "@/lib/prefill/fill";
import { noor, owen } from "@/lib/prefill/__fixtures__/people";
import {
  afterCancel,
  doubleCharge,
  priceRise,
  trialCharge,
} from "@/lib/prefill/__fixtures__/k-findings";
import type { CheckLine } from "@/lib/prefill/check-line";
import { billRule, creditRule, openBillLine, openRefundLine } from "@/lib/prefill/payee-line";
import type { LoadedSheet } from "@/lib/prefill/load/sheet";
import type { Entry, FillInput } from "@/lib/prefill/types";
import { viewOf } from "@/lib/prefill/view";
import { tellsThemToAct } from "@/lib/real-account-text";

// The text of the report page as a REAL account will see it for a price rise (K1) and a refund request
// (K2) with the sheet mounted (the flag on, forced here only): the card's own words in the mode where the
// person does it, and everything on the sheet outside its steps and its letter, in every state of the
// done line. Every sentence is held to the rule for real accounts: nothing tells the person to switch,
// cancel, move, file or claim, none of the banned words appears, and nothing says Jane or "we" does it.

const BANNED: [string, RegExp][] = [
  ["you should", /\byou should\b/i],
  ["you need", /\byou need\b/i],
  ["must", /\bmust\b/i],
  ["claim", /\bclaim(?:s|ing)?\b/i],
  ["deduct", /\bdeduct/i],
  ["guarantee", /\bguarantee/i],
  ["will get back", /\bwill get back\b/i],
  ["qualif*", /\bqualif/i],
  ["eligib*", /\beligib/i],
  ["entitle*", /\bentitle/i],
  ["owe", /\bowe\b/i],
  // A price or a refund is never promised or explained as a cause.
  ["because of", /\bbecause of your\b/i],
  ["worked", /\bit worked\b/i],
];
const JANE_DOES =
  /\b(?:we|our team)\b|\bJane (?:will|does|cancels|asks|contacts|watches|gives)\b|\bfor you\b\.?$/i;

const loaded = (entry: Entry, input: FillInput): LoadedSheet => ({
  entry,
  sheet: fill(entry, input),
  ref: input.ref,
  sample: false,
  canStore: true,
  sensitive: false,
  subject: null,
  aboutName: null,
  findingId: "f1",
  year: null,
});
const textOf = (markup: string) =>
  markup
    .replace(/<style>[\s\S]*?<\/style>/g, "")
    .replace(/<(?:br|\/p|\/li|\/div|\/h\d|\/pre|\/button|\/span|\/summary)[^>]*>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");

// The sheet as a person reads it, without its steps lists and without the letter they send, marked
// done on Oct 16 with the given done line.
function sheetVoice(entry: Entry, input: FillInput, check: CheckLine | null): string {
  const view = viewOf(loaded(entry, input), {
    decisionId: "d1",
    doneOn: check ? "2026-10-16" : null,
    today: "2026-12-02",
    check,
  });
  const voiceOnly = {
    ...view,
    sheet: {
      ...view.sheet,
      parts: view.sheet.parts.filter((p) => p.kind !== "steps" && p.kind !== "message"),
    },
  };
  return textOf(renderToStaticMarkup(<FillSheetClient initial={voiceOnly} />));
}

const sentences = (text: string) =>
  text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

const bill = (over: Partial<Parameters<typeof openBillLine>[1]> = {}) =>
  openBillLine("Netflix", {
    doneOn: "2026-10-16",
    before: 1_799,
    lower: null,
    still: [],
    dueOn: "2026-11-14",
    over: false,
    ...over,
  });
const credit = (over: Partial<Parameters<typeof openRefundLine>[1]> = {}) =>
  openRefundLine("Gadget Shop", {
    doneOn: "2026-10-16",
    credits: [],
    until: "2026-12-15",
    over: false,
    ...over,
  });
const asCheck = (line: string, rules: { short: string; rule: string }): CheckLine => ({
  line,
  ...rules,
});

const STATES: [string, Entry, FillInput, CheckLine | null][] = [
  ["K1 not marked done", entryById("fight-price-increase")!, noor(), null],
  [
    "K1 too early",
    entryById("fight-price-increase")!,
    noor(),
    asCheck(bill(), billRule("2026-10-16")),
  ],
  [
    "K1 a lower bill",
    entryById("fight-price-increase")!,
    noor(),
    asCheck(bill({ lower: { date: "2026-11-14", amountCents: 1_549 } }), billRule("2026-10-16")),
  ],
  [
    "K1 the same price",
    entryById("fight-price-increase")!,
    noor(),
    asCheck(bill({ still: [{ date: "2026-11-14", amountCents: 1_799 }] }), billRule("2026-10-16")),
  ],
  [
    "K1 none in the window",
    entryById("fight-price-increase")!,
    noor(),
    asCheck(bill({ over: true }), billRule("2026-10-16")),
  ],
  ["K2 not marked done", entryById("request-refund")!, owen(), null],
  [
    "K2 none yet",
    entryById("request-refund")!,
    owen(),
    asCheck(credit(), creditRule("2026-10-16")),
  ],
  [
    "K2 a credit came",
    entryById("request-refund")!,
    owen(),
    asCheck(
      credit({ credits: [{ date: "2026-10-20", amountCents: -4_999 }] }),
      creditRule("2026-10-16"),
    ),
  ],
  [
    "K2 none in the window",
    entryById("request-refund")!,
    owen(),
    asCheck(credit({ over: true }), creditRule("2026-10-16")),
  ],
];

const CARDS = [
  ["a price rise", priceRise],
  ["a double charge", doubleCharge],
  ["a charge after cancelling", afterCancel],
  ["a trial that became a charge", trialCharge],
] as const;

describe("the real account's page for a price rise and a refund request, with the sheet", () => {
  it.each(CARDS)(
    "the card for %s, in the mode where the person does it, says what they may do",
    (_n, make) => {
      const found = make();
      const card = selfServe(
        buildCard({ id: "f1", ...found, explanation: null, explanationHash: null }),
      );
      expect(card.whatChanges).toMatch(/^If you want to/);
      expect(card.whatChanges).not.toMatch(JANE_DOES);
      for (const piece of [
        card.title,
        card.explanation,
        card.whatChanges,
        card.giveUp,
        ...card.alternatives,
      ]) {
        for (const sentence of sentences(piece)) {
          expect(tellsThemToAct(sentence), sentence).toBe(false);
          for (const [word, pattern] of BANNED)
            expect(pattern.test(sentence), `${word}: ${sentence}`).toBe(false);
        }
      }
    },
  );

  it.each(STATES)(
    "the sheet, %s: no instruction, no banned word, nobody 'does it for you'",
    (_n, entry, input, check) => {
      const text = sheetVoice(entry, input, check);
      for (const sentence of sentences(text)) {
        expect(tellsThemToAct(sentence), sentence).toBe(false);
        expect(JANE_DOES.test(sentence), sentence).toBe(false);
        for (const [word, pattern] of BANNED)
          expect(pattern.test(sentence), `${word}: ${sentence}`).toBe(false);
      }
      // No price, plan or refund is promised, and nothing says the message caused anything.
      expect(text).not.toMatch(
        /\bwill (?:be|get|come|go)\b|\bthanks to\b|\bbecause (?:you|of your|the message)\b/i,
      );
    },
  );
});
