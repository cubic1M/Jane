import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { TaxEstimateView } from "@/lib/tax-estimate";
import type { CreditCard, CreditsView } from "@/lib/tax-credits-view";

const built = vi.hoisted(() => ({ view: null as unknown as CreditsView }));
vi.mock("@/lib/tax-credits-view", async (orig) => ({
  ...(await orig<typeof import("@/lib/tax-credits-view")>()),
  buildCredits: () => built.view,
}));

import { CreditsSection } from "./credits";

const card = (o: Partial<CreditCard>): CreditCard => ({
  ruleId: "r",
  name: "A credit",
  state: "counted",
  countedCents: 0,
  range: null,
  highCents: 0,
  reason: "",
  need: null,
  moreNeeded: 0,
  source: { title: "IRS Form 1", url: "https://www.irs.gov/f1" },
  facts: [],
  ...o,
});

const html = (v: Partial<CreditsView>) => {
  built.view = { year: 2026, cards: [], couldChangeCents: 0, empty: false, ...v };
  return renderToStaticMarkup(<CreditsSection view={{} as TaxEstimateView} />);
};

describe("the credits section", () => {
  it("shows its empty state when no rule knows the year", () => {
    expect(html({ empty: true })).toContain("no credit rules for 2026");
  });

  it("shows the four states, each card opening to its reason and source", () => {
    const out = html({
      couldChangeCents: 150_000,
      cards: [
        card({
          ruleId: "a",
          name: "Education credit",
          countedCents: 240_000,
          reason: "In your estimate: $2,400 off your tax.",
        }),
        card({
          ruleId: "b",
          name: "Care credit",
          state: "may_fit",
          range: "about $600",
          reason: "May fit: about $600.",
        }),
        card({
          ruleId: "c",
          name: "Saver's credit",
          state: "cant_tell",
          need: "Your filing status",
          moreNeeded: 2,
          range: "about $1,000",
        }),
        card({
          ruleId: "d",
          name: "Aid credit",
          state: "doesnt_fit",
          reason: "It needs half-time study.",
        }),
      ],
    });
    expect(out).toContain("In your estimate (1)");
    expect(out).toContain("May fit (1)");
    expect(out).toContain("Can&#x27;t tell yet (1)");
    expect(out).toContain("Doesn&#x27;t fit this year (1)");
    expect(out).toContain("Jane needs: Your filing status, and 2 more after that.");
    expect(out).toContain("It needs half-time study.");
    expect(out).toContain("up to about $1,500");
    expect(out).toContain("https://www.irs.gov/f1");
    // The one that doesn't fit is folded away.
    expect(out).toMatch(/<details><summary[^>]*>Doesn&#x27;t fit this year/);
  });
});
