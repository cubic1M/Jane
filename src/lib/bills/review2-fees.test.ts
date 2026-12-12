import { describe, expect, it } from "vitest";
import { VENDOR_FEES } from "@/config/bill-fees";
import { classifyLine } from "./classify";

// F7: federal and state universal service and 911 charges, held to what each provider's own page says
// (bill-check/status.md has what each page said on 2026-12-12). A charge is the company's own only where
// the provider's own words say it is.

const classOf = (vendor: string, label: string) => {
  const entry = (VENDOR_FEES[vendor] ?? []).find((e) => e.label === label);
  expect(entry, `${vendor}: ${label}`).toBeDefined();
  return entry!.class;
};
const classified = (vendor: string, label: string) =>
  classifyLine(
    { description: label, sectionHeading: "Surcharges and fees", amountCents: 500 },
    vendor,
  ).chargeClass;

describe("what the providers' own pages say about universal service and 911", () => {
  it.each([
    // Their own words: not a tax, not government-mandated.
    ["comcast_business", "Federal USF Fee", "company_fee"],
    ["comcast_business", "Federal Universal Service Fee", "company_fee"],
    ["comcast_business", "Universal Connectivity Charge", "company_fee"],
    ["ringcentral", "E911 Service Fee", "company_fee"],
    ["nextiva", "E911 Fee", "company_fee"],
    ["8x8", "E911 Service Fee", "company_fee"],
    // A government fund's charge, or a 911 fee the page never calls the company's own.
    ["lumen_business", "Federal Universal Service Fund", "pass_through"],
    ["att_business", "Federal Universal Service", "pass_through"],
    ["att_business", "State Universal Service", "pass_through"],
    ["verizon_business", "Federal Universal Service Charge", "pass_through"],
    ["verizon_business", "State Universal Service Charge", "pass_through"],
    ["verizon_business", "Emergency Service Fee for 911", "pass_through"],
    ["comcast_business", "911 Fee", "pass_through"],
    ["frontier_business", "E-911", "pass_through"],
    ["nextiva", "State E-911", "pass_through"],
    ["nextiva", "Federal FUSF VoIP", "pass_through"],
    ["8x8", "Universal Service Surcharge", "pass_through"],
    // The one 911 charge a page calls a tax.
    ["8x8", "E911 Tax", "tax"],
  ])("%s: %s is %s", (vendor, label, expected) => {
    expect(classOf(vendor, label)).toBe(expected);
    expect(classified(vendor, label)).toBe(expected);
  });

  it("makes no universal service or 911 charge a company fee except where the provider's own words say so", () => {
    const allowed = new Set([
      "comcast_business: Federal USF Fee",
      "comcast_business: Federal Universal Service Fee",
      "comcast_business: Universal Connectivity Charge",
      "ringcentral: E911 Service Fee",
      "nextiva: E911 Fee",
      "8x8: E911 Service Fee",
    ]);
    const found = Object.entries(VENDOR_FEES).flatMap(([vendor, entries]) =>
      entries
        .filter((e) => e.class === "company_fee" && /universal|usf|911/i.test(e.label))
        .map((e) => `${vendor}: ${e.label}`),
    );
    expect(found.sort()).toEqual([...allowed].sort());
  });

  it("names, for each of them, the provider's own page that was read again", () => {
    for (const [vendor, entries] of Object.entries(VENDOR_FEES)) {
      for (const e of entries.filter((x) => /universal|usf|911/i.test(x.label))) {
        expect(e.checkedOn, `${vendor}: ${e.label}`).toBe("2026-12-12");
        expect(e.read, `${vendor}: ${e.label}`).toBe(true);
      }
    }
  });
});
