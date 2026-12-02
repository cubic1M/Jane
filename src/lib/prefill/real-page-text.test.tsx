import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { FillSheetClient } from "@/components/fill-sheet-client";
import { cancelSubscriptionEmail } from "@/config/prefill/cancel-subscription-email";
import { feeRefundRequest } from "@/config/prefill/fee-refund-request";
import { buildCard } from "@/lib/cards";
import { selfServe } from "@/lib/diy";
import { findingOfType } from "@/lib/__fixtures__/findings";
import { fill } from "@/lib/prefill/fill";
import { harborContext, marcus, priya } from "@/lib/prefill/__fixtures__/people";
import type { LoadedSheet } from "@/lib/prefill/load/sheet";
import type { Entry, FillInput } from "@/lib/prefill/types";
import { viewOf } from "@/lib/prefill/view";
import { tellsThemToAct } from "@/lib/real-account-text";

// The text of the report page as a REAL account will see it with the sheet mounted (the flag on): the
// card's own words (what it found, what changes, what you give up, the other options) in the mode where
// the person does it, and everything on the sheet outside its steps part. Every sentence is held to the
// rule for real accounts: nothing tells the person to switch, cancel, move, file or claim, and none of
// the sheet's banned words appears. (Steps, after the person's own Yes, and the message they send in
// their own voice are where an instruction may be.)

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
];
// Jane or "we" doing something it does not do in this mode.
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
    .replace(/<(?:br|\/p|\/li|\/div|\/h\d|\/pre|\/button|\/span)[^>]*>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");

// The sheet as a person reads it, without its steps lists and without the letter they send.
function sheetVoice(entry: Entry, input: FillInput): string {
  const l = loaded(entry, input);
  const view = viewOf(l, { decisionId: "d1", doneOn: null, today: "2026-12-02" });
  const voiceOnly = {
    ...view,
    sheet: {
      ...view.sheet,
      parts: view.sheet.parts.filter((p) => p.kind !== "steps" && p.kind !== "message"),
    },
  };
  return textOf(renderToStaticMarkup(<FillSheetClient initial={voiceOnly} />));
}

const CASES: [string, "subscription_review" | "bank_fees", Entry, FillInput][] = [
  ["a subscription", "subscription_review", cancelSubscriptionEmail, priya()],
  ["bank fees", "bank_fees", feeRefundRequest, marcus({ context: harborContext() })],
];

describe.each(CASES)(
  "the real account's page for %s, with the sheet",
  (_name, type, entry, input) => {
    const card = selfServe(
      buildCard({ id: "f1", ...findingOfType(type), explanation: null, explanationHash: null }),
    );
    const cardWords = [
      card.title,
      card.explanation,
      card.whatChanges,
      card.giveUp,
      ...card.alternatives,
    ];
    const sentences = (text: string) =>
      text
        .split(/(?<=[.!?])\s+|\n+/)
        .map((s) => s.trim())
        .filter(Boolean);

    it("the line under 'If you do it yourself' says what the person may do, never that Jane or 'we' does it", () => {
      expect(card.whatChanges).toMatch(/^If you want to/);
      expect(card.whatChanges).not.toMatch(JANE_DOES);
    });

    it("no sentence of the card or the sheet tells the person to act, and no banned word appears", () => {
      for (const piece of [...cardWords, sheetVoice(entry, input)]) {
        for (const sentence of sentences(piece)) {
          expect(tellsThemToAct(sentence), sentence).toBe(false);
          for (const [word, pattern] of BANNED)
            expect(pattern.test(sentence), `${word}: ${sentence}`).toBe(false);
        }
      }
    });

    it("the sheet's own voice never says Jane or 'we' does something", () => {
      for (const sentence of sentences(sheetVoice(entry, input))) {
        expect(JANE_DOES.test(sentence), sentence).toBe(false);
      }
    });
  },
);
