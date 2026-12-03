import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { cancelSubscriptionEmail } from "@/config/prefill/cancel-subscription-email";
import { feeRefundRequest } from "@/config/prefill/fee-refund-request";
import { taxPapersAndAnswers } from "@/config/prefill/tax-papers-and-answers";
import { fill } from "@/lib/prefill/fill";
import { harborContext, lena, marcus, priya } from "@/lib/prefill/__fixtures__/people";
import type { LoadedSheet } from "@/lib/prefill/load/sheet";
import type { Entry, FillInput } from "@/lib/prefill/types";
import { viewOf } from "@/lib/prefill/view";
import { FillSheetClient } from "./fill-sheet-client";

// What a person sees of a sheet, drawn on the server: the count line first, then the questions, then
// the parts; the three controls that are theirs (copy, their own mail app, save) and never a Send.

const loaded = (entry: Entry, input: FillInput, over: Partial<LoadedSheet> = {}): LoadedSheet => ({
  entry,
  sheet: fill(entry, input),
  ref: input.ref,
  sample: input.flags.sample,
  canStore: !input.flags.sample,
  sensitive: false,
  subject: null,
  aboutName: null,
  findingId: "f1",
  year: null,
  ...over,
});
const draw = (l: LoadedSheet, extra: { decisionId?: string | null; doneOn?: string | null } = {}) =>
  renderToStaticMarkup(
    <FillSheetClient
      initial={viewOf(l, { decisionId: "d1", doneOn: null, today: "2026-12-01", ...extra })}
    />,
  );

describe("the fill sheet", () => {
  it("opens with the count line, in a polite live region, then the question that is missing", () => {
    const html = draw(loaded(cancelSubscriptionEmail, priya(), { aboutName: "Streamflix" }));
    expect(html).toContain("Ending a subscription: Streamflix");
    expect(html).toMatch(
      /aria-live="polite"[^>]*>.*Jane filled 4 of 5: 2 you told it, 2 from your bank\./,
    );
    // The one missing question comes before the values and the message.
    expect(html.indexOf("support email")).toBeGreaterThan(0);
    expect(html.indexOf("support email")).toBeLessThan(html.indexOf("Subject: Please cancel"));
    expect(html).toContain("<label for=");
    expect(html).toMatch(/<input[^>]*type="email"/);
  });

  it("puts a source chip and a Change button on every value the person can change", () => {
    const html = draw(loaded(cancelSubscriptionEmail, priya()));
    expect(html).toContain("Your answer, Nov 14");
    expect(html).toContain("Your bank");
    expect(html).toContain('aria-label="Change Name on the account"');
    // The company and the latest charge are read from the bank: no Change.
    expect(html).not.toContain('aria-label="Change Company"');
  });

  it("labels an account value as one to check, and does not count it", () => {
    const html = draw(
      loaded(
        feeRefundRequest,
        marcus({ record: () => null, account: { name: "Marcus L.", email: null } }),
      ),
    );
    expect(html).toContain("From your account: check it");
    expect(html).toContain("1 more uses your account: check it.");
    expect(html).toContain("Jane filled 4 of 7: 4 from your bank.");
  });

  it("offers copy, their own mail app and save, and no Send anywhere", () => {
    const html = draw(
      loaded(cancelSubscriptionEmail, priya({ record: priya().record }), {
        aboutName: "Streamflix",
      }),
    );
    expect(html).toContain("Copy");
    expect(html).toContain("Open in your mail app");
    expect(html).toContain("Save as text");
    expect(html).toContain("Save as PDF");
    expect(html).toMatch(
      /href="mailto:\?subject=Please%20cancel%20my%20Streamflix%20subscription&amp;body=/,
    );
    // No control says send, post, submit to the company or file (the word appears only in "I sent it").
    const controls = [...html.matchAll(/<(?:button|a)\b[^>]*>([\s\S]*?)<\/(?:button|a)>/g)].map(
      (m) => m[1].replace(/<[^>]+>/g, ""),
    );
    expect(controls.filter((c) => /\bsend\b|\bsubmit\b|\bfile\b/i.test(c))).toEqual([]);
  });

  it("hides the mail link for sample data, and says nothing typed is saved", () => {
    const html = draw(loaded(cancelSubscriptionEmail, priya({ flags: { sample: true } })));
    expect(html).not.toContain("mailto:");
    expect(html).not.toContain("Open in your mail app");
    expect(html).toContain("Sample data: nothing you type here is saved.");
    // Copy and save stay.
    expect(html).toContain("Save as text");
  });

  it("asks 'I did it' for a cancel and 'I sent it' for a message to the bank, and only with a decision", () => {
    expect(draw(loaded(cancelSubscriptionEmail, priya()))).toContain("I did it");
    expect(draw(loaded(feeRefundRequest, marcus({ context: harborContext() })))).toContain(
      "I sent it",
    );
    expect(draw(loaded(cancelSubscriptionEmail, priya()), { decisionId: null })).not.toContain(
      "I did it",
    );
    const done = draw(loaded(cancelSubscriptionEmail, priya()), { doneOn: "2026-11-30" });
    expect(done).toContain("You marked this done on Nov 30, 2026.");
    expect(done).not.toMatch(/<button[^>]*>I did it/);
    expect(done).toContain("Nice work.");
    // A message to the bank that was sent: only the fact. Nothing is counted, nothing promised.
    const sent = draw(loaded(feeRefundRequest, marcus({ context: harborContext() })), {
      doneOn: "2026-11-30",
    });
    expect(sent).toContain("You marked this sent on Nov 30, 2026.");
    expect(sent).not.toContain("Nice work");
    expect(sent).not.toMatch(/<button[^>]*>I sent it/);
  });

  it("says what the transactions show since it was marked done, as a fact with its rule", () => {
    const check = {
      line: "No charge from Streamflix since Nov 30, 2026.",
      short: "Only a charge after Nov 30, 2026 counts.",
      rule: "Jane counts a charge as coming back when it is dated after Nov 30, 2026.",
    };
    const l = loaded(cancelSubscriptionEmail, priya());
    const html = renderToStaticMarkup(
      <FillSheetClient
        initial={viewOf(l, { decisionId: "d1", doneOn: "2026-11-30", today: "2026-12-01", check })}
      />,
    );
    expect(html).toContain("You marked this done on Nov 30, 2026.");
    expect(html).toContain("No charge from Streamflix since Nov 30, 2026.");
    expect(html).toContain("data-check-rule-short");
    expect(html).toContain("How Jane checks");
    expect(html).toContain('data-check-rule="true"');
    // With a fact to show, no congratulations beside it.
    expect(html).not.toContain("Nice work");
  });

  it("shows a tax sheet as papers and what the person told Jane, with no count and no form", () => {
    const html = draw(loaded(taxPapersAndAnswers, lena(), { findingId: null, year: 2026 }), {
      decisionId: null,
    });
    expect(html).toContain("Papers you may be asked for");
    expect(html).toContain("What you told Jane");
    expect(html).not.toContain("Jane filled");
    expect(html).toContain('href="/taxes"');
    expect(html).not.toContain("Open in your mail app");
    expect(html).not.toContain("I did it");
  });

  it("has a print rule that leaves only the sheet", () => {
    expect(draw(loaded(cancelSubscriptionEmail, priya()))).toContain("@media print");
  });
});
