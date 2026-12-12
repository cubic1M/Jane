// What each provider itself says about its fees: the provider's own page, and which side it puts a
// charge on. Written from the provider's published pages (the shared notes' bill-check/
// sample-bills.md has the quotes and the URLs). A fee is named here only when the provider's own words
// say it is theirs ("not a tax", "not government-mandated") or that government requires it.
//
// - company_fee: set by the provider, not a tax and not required by a government.
// - pass_through: collected for a government or a fund, or the provider does not say it is its own.
// - tax: a government tax or fee.
// - `read`: true when the page was read; false when only a search summary of it was seen. Part of the
//   reason for the lower confidence on a fee from an unread page.
// - `checkedOn`: the day the page was read (a fee list goes stale; a person should read the page
//   again before this is relied on past a year).
//
// The same name is on different sides at different providers, so a label is matched only against its
// own provider's list (src/lib/bills/classify.ts), never across providers.

export type FeeClass = "company_fee" | "pass_through" | "tax";
export type FeeEntry = {
  label: string;
  class: FeeClass;
  url: string;
  read: boolean;
  checkedOn: string;
  // For a federal universal service or 911 charge the file calls a company fee: the provider's own
  // sentence, as its page prints it (under 15 words), that says the charge is the company's and not
  // government-required. `url` is the page and `checkedOn` the day it was read. Without one it is a
  // pass-through (src/lib/bills/review3-fees.test.ts fails on an entry that has none).
  quote?: string;
};

const CHECKED = "2026-12-09";
// The federal universal service and 911 entries were read again on this day (bill-check/status.md, F7).
const AGAIN = "2026-12-12";
const again = (entries: FeeEntry[]): FeeEntry[] => entries.map((e) => ({ ...e, checkedOn: AGAIN }));
const said = (quote: string, entries: FeeEntry[]): FeeEntry[] =>
  entries.map((e) => ({ ...e, quote }));
const fee = (klass: FeeClass, url: string, read: boolean, ...labels: string[]): FeeEntry[] =>
  labels.map((label) => ({ label, class: klass, url, read, checkedOn: CHECKED }));
const company = (url: string, read: boolean, ...labels: string[]) =>
  fee("company_fee", url, read, ...labels);
const government = (url: string, read: boolean, ...labels: string[]) =>
  fee("tax", url, read, ...labels);
const passThrough = (url: string, read: boolean, ...labels: string[]) =>
  fee("pass_through", url, read, ...labels);

const COMCAST =
  "https://forums.businesshelp.comcast.com/conversations/billing-customer-service/common-taxes-and-fees-on-your-bill-answered/6a4bf420eb10f8656ed96f3c";
const ATT = "https://www.att.com/support/article/my-account/KM1022940/";
const VERIZON_WIRELESS = "https://www.verizon.com/support/surcharges";
const VERIZON_WIRELINE =
  "https://www.verizon.com/business/support/billing/understanding-billing-charges";
const SPECTRUM =
  "https://www.spectrumbusiness.net/support/account-billing/understanding-your-bill-taxes-fees-and-charges";
const COX = "https://cox.com/business/support/taxes-fees-and-surcharges-for-cox-services.html";
const TMOBILE =
  "https://www.t-mobile.com/responsibility/consumer-info/additional-info/regulatory-programs-fee";
const FRONTIER =
  "https://content.frontier.com/-/media/documents/corporate/terms/general-terms-business-2020.pdf";
const LUMEN = "http://docs.lumen.com/content/dam/docs/assets/taxes-fees-and-surcharges.pdf";
const RINGCENTRAL = "https://www.ringcentral.com/legal/taxes-and-fees/taxes-and-compliance.html";
const RINGCENTRAL_E911 = "https://www.ringcentral.com/legal/taxes-and-fees/e911.html";
const NEXTIVA =
  "https://www.nextiva.com/support/articles/how-to-read-and-understand-your-bill.html";
const EIGHT_X_EIGHT = "https://help.8x8.com/docs/understanding-your-8x8-billing-statement";
const EIGHT_X_EIGHT_E911 = "https://help.8x8.com/docs/e911-service-fees-and-taxes";

export const VENDOR_FEES: Readonly<Record<string, readonly FeeEntry[]>> = {
  comcast_business: [
    ...company(
      COMCAST,
      true,
      "Regulatory Cost Recovery",
      "Broadcast TV Fee",
      "Regional Sports Fee",
      "Directory Listing Management Fee",
      "Voice Network Investment",
    ),
    ...said(
      "This is not a tax or government-mandated fee.",
      again(
        company(
          COMCAST,
          true,
          "Universal Connectivity Charge",
          "Federal Universal Service Fee",
          "Federal USF Fee",
        ),
      ),
    ),
    ...government(
      COMCAST,
      true,
      "Federal Excise Tax",
      "Franchise Fee",
      "Gross Receipts Tax",
      "State Communications Tax",
      "Sales Tax",
      "988 Fee",
      "California Public Purpose Fund",
    ),
    // The page says the 911 fee funds states' and localities' systems; it never says tax or its own.
    ...again(passThrough(COMCAST, true, "911 Fee")),
  ],
  att_business: [
    ...company(
      ATT,
      true,
      "Administrative Fee",
      "Regulatory Cost Recovery",
      "Property Tax Allotment",
      "Cost Assessment",
      "State Cost Recovery",
    ),
    // The page lists "911 and 988 taxes", so these two are a tax by the provider's own word.
    ...again(government(ATT, true, "911 Service Fee", "State 911 Service Fee")),
    ...government(
      ATT,
      true,
      "State and Municipal Telecommunications Tax",
      "State Sales Tax",
      "County Sales Tax",
      "City Sales Tax",
    ),
    // The page calls these cost recovery fees for contributions the government requires; the words "not a
    // tax or charge the government requires" were seen on one read of it and not on the next, so they are
    // not taken as the company's own.
    ...again(passThrough(ATT, true, "Federal Universal Service", "State Universal Service")),
  ],
  verizon_business: [
    ...company(
      VERIZON_WIRELESS,
      true,
      "Regulatory Charge",
      "Administrative Charge",
      "Administrative and Telco Recovery Charge",
    ),
    ...company(VERIZON_WIRELINE, true, "Carrier Cost Recovery Charge", "Broadcast Fee"),
    // The universal service funds: Verizon's wireless page calls its own charges for them "not taxes", and
    // its wireline page says the FCC regulates the federal one and that some states assess the state one.
    // The two pages disagree, so these are neither a company fee nor a tax here: no finding.
    ...again(
      passThrough(
        VERIZON_WIRELESS,
        true,
        "Federal Universal Service Charge",
        "Federal Universal Service Fund USF Charge",
        "State Universal Service Charge",
      ),
    ),
    ...government(VERIZON_WIRELINE, true, "Federal Excise Tax", "FCC Line Charge"),
    // The wireline page says state law mandates the 911 fee; it does not call it a tax.
    ...again(passThrough(VERIZON_WIRELINE, true, "Emergency Service Fee for 911")),
  ],
  spectrum_business: [
    ...company(SPECTRUM, false, "Broadcast TV Surcharge", "Regulatory Recovery Fee"),
    ...government(SPECTRUM, false, "Franchise Fee"),
  ],
  cox_business: [
    ...company(
      COX,
      false,
      "Regulatory Cost Recovery Fee",
      "Broadcast Surcharge",
      "Regional Sports Surcharge",
      "Access Recovery Fee",
    ),
  ],
  tmobile_business: [...company(TMOBILE, false, "Regulatory Programs and Telco Recovery Fee")],
  frontier_business: [
    ...company(FRONTIER, false, "Carrier Cost Recovery Surcharge", "HSI Surcharge"),
    // The terms list "E-911" among charges "government mandated or Frontier initiated" without saying which.
    ...again(passThrough(FRONTIER, true, "E-911")),
  ],
  lumen_business: [
    // Lumen files all of these under its own word "Tax" but says in the same document that they are
    // not government taxes.
    ...company(
      LUMEN,
      true,
      "Cost Recovery Fee",
      "Property Surcharge",
      "Administrative Expense Fee",
      "Texas Recovery Surcharge",
      "Virginia Recovery Surcharge",
    ),
    // The same document says the federal fund's rate is set by the FCC and that carriers are required to
    // contribute: a regulatory charge, not the company's own.
    ...again(passThrough(LUMEN, true, "Federal Universal Service Fund")),
  ],
  ringcentral: [
    ...company(RINGCENTRAL, true, "Compliance and Administrative Cost Recovery Fee"),
    ...said(
      "This is not a government-mandated charge.",
      again(company(RINGCENTRAL_E911, true, "E911 Service Fee")),
    ),
  ],
  nextiva: [
    ...company(NEXTIVA, true, "Regulatory Recovery Fee"),
    ...said(
      "This fee is not a tax or charge assessed by any governmental agency.",
      again(company(NEXTIVA, true, "E911 Fee")),
    ),
    ...government(
      NEXTIVA,
      true,
      "Federal FCC Regulatory Fee VoIP",
      "State Communications Service Tax",
    ),
    // The page says states and localities charge their own USF and 911 fees; it names neither label.
    ...again(passThrough(NEXTIVA, true, "Federal FUSF VoIP", "State E-911")),
  ],
  "8x8": [
    ...company(EIGHT_X_EIGHT, false, "Regulatory Recovery Fee"),
    // The 911 tax is the one a state or local authority assesses.
    ...said(
      "is not a tax, and it is not remitted to any government agency",
      again(company(EIGHT_X_EIGHT_E911, true, "E911 Service Fee")),
    ),
    ...again(government(EIGHT_X_EIGHT_E911, true, "E911 Tax")),
    ...again(passThrough(EIGHT_X_EIGHT, true, "Universal Service Surcharge")),
  ],
};
