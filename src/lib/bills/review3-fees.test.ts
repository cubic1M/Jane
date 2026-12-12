import { describe, expect, it } from "vitest";
import { VENDOR_FEES } from "@/config/bill-fees";

// G7: a federal universal service or 911 charge is the company's own only where the provider's own page
// says so in a sentence, kept with the entry: the words, the page and the day it was read. Without one it is
// a pass-through, which the report never calls company-set.

const USF_OR_911 = /universal|usf|911/i;

describe("the federal universal service and 911 entries the file calls a company fee", () => {
  const entries = Object.entries(VENDOR_FEES).flatMap(([vendor, list]) =>
    list
      .filter((e) => e.class === "company_fee" && USF_OR_911.test(e.label))
      .map((e) => ({ vendor, ...e })),
  );

  it("are the six whose providers say so", () => {
    expect(entries.map((e) => `${e.vendor}: ${e.label}`).sort()).toEqual([
      "8x8: E911 Service Fee",
      "comcast_business: Federal USF Fee",
      "comcast_business: Federal Universal Service Fee",
      "comcast_business: Universal Connectivity Charge",
      "nextiva: E911 Fee",
      "ringcentral: E911 Service Fee",
    ]);
  });

  it.each(entries.map((e) => [`${e.vendor}: ${e.label}`, e] as const))(
    "%s carries the provider's sentence, its page and the day it was read",
    (_, entry) => {
      expect(entry.quote, "no quoted sentence").toBeTruthy();
      const words = entry.quote!.trim().split(/\s+/);
      expect(words.length).toBeLessThan(15);
      // Its own words that the charge is not a tax / not government-required.
      expect(entry.quote).toMatch(/\bnot\b.*\b(government|governmental|tax)/i);
      expect(entry.url).toMatch(/^https:\/\//);
      expect(entry.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(entry.read).toBe(true);
    },
  );

  it("is the rule for every entry, so a new one can not be added without its sentence", () => {
    for (const [vendor, list] of Object.entries(VENDOR_FEES)) {
      for (const e of list) {
        if (e.class === "company_fee" && USF_OR_911.test(e.label)) {
          expect(e.quote, `${vendor}: ${e.label}`).toBeTruthy();
        }
        // A pass-through or a tax says nothing of being the company's own.
        if (e.class !== "company_fee") expect(e.quote, `${vendor}: ${e.label}`).toBeUndefined();
      }
    }
  });
});
