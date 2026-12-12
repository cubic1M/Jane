import { describe, expect, it } from "vitest";
import type { ReaderAnswer } from "./schema";
import { buildFindings, findingsFor } from "./findings";
import { buildReport } from "./report";
import { loadFixture, loadPdf, toRuleBill } from "./test-fixtures";
import { validateReading } from "./validate";

// The made-up bills, read, checked, classified and run through every rule: what a person would be
// shown for each. The expected findings come from how each bill was drawn, not from the rules.

type Bill = Extract<ReaderAnswer, { isBill: true }>;

async function rows(name: string, vendorName?: string) {
  const fixture = loadFixture(name);
  const answer: Bill = structuredClone(fixture.answer);
  if (vendorName) answer.header.vendorName = vendorName;
  const pdf = fixture.contentType === "application/pdf" ? await loadPdf(name) : null;
  const result = validateReading({
    answer,
    pdf,
    contentType: fixture.contentType,
    today: "2026-12-09",
  });
  return { result, rule: toRuleBill(name, result) };
}
const codes = (found: { findings: { code: string }[] }) => found.findings.map((f) => f.code);

describe("a made-up bill, end to end", () => {
  it("cable, from a company Jane has no list for: nothing company-set stands out, the promotion is 73 days off", async () => {
    const { rule } = await rows("cable-three-page");
    // 73 days ahead is outside the 60-day window.
    expect(findingsFor(rule, undefined, "2026-12-09").findings).toEqual([]);
    // Sixty days ahead of the promotion's end, it is in the window and tied to its discount line. That line
    // prints no period of its own, so it is not called a month's worth (F6).
    const near = findingsFor(rule, undefined, "2026-12-22");
    expect(near.findings.map((f) => [f.code, f.amountCents, f.per])).toEqual([
      ["promo_ending", 2000, "once"],
    ]);
    expect(near.findings[0].confidencePct).toBe(85);
  });

  it("cable, as Comcast Business would print it: its own list makes the company-set fees show", async () => {
    const { rule, result } = await rows("cable-three-page", "Comcast Business");
    expect(result.vendorKey).toBe("comcast_business");
    const found = findingsFor(rule, undefined, "2026-12-09");
    // Regulatory cost recovery 11.40 + universal connectivity 3.87 = $15.27 of $207.28: 7.4%.
    expect(found.findings.map((f) => [f.code, f.amountCents, f.confidencePct])).toEqual([
      ["company_fee", 1527, 85],
    ]);
  });

  it("blocks, from a company Jane has no list for: a late fee and a tied promotion, and the fees it could not place", async () => {
    const { rule } = await rows("blocks-three-col");
    const found = findingsFor(rule, undefined, "2026-12-09");
    const by = Object.fromEntries(found.findings.map((f) => [f.code, f]));
    expect(by.late_fee).toMatchObject({ amountCents: 999, confidencePct: 90 });
    // The charges under "Surcharges and fees" are on no list: not called company fees, but not ignored.
    expect(by.company_fee).toBeUndefined();
    expect(found.hidden).toBe(1);
    expect(by.promo_ending).toMatchObject({ amountCents: 1000, per: "month" });
    expect(by.duplicate_charge).toBeUndefined();
  });

  it("blocks, as AT&T would print it: the same fees, now from the provider's page", async () => {
    const { rule } = await rows("blocks-three-col", "AT&T Mobility LLC");
    const fee = findingsFor(rule, undefined, "2026-12-09").findings.find(
      (f) => f.code === "company_fee",
    );
    // The provider's page calls its universal service charges cost recovery for what a government requires
    // (F7), so the $5.90 federal one is no longer counted: $12.75 less $5.90.
    expect(fee).toMatchObject({ amountCents: 685, confidencePct: 85 });
  });

  it("wireless: twelve lines, none of it a duplicate, no total left out", async () => {
    const { rule } = await rows("wireless-long");
    const found = findingsFor(rule, undefined, "2026-12-09");
    expect(codes(found)).not.toContain("duplicate_charge");
    expect(rule.sumChecked).toBe(true);
  });

  it("voip: the company-set fees are 20% of the bill, and the government ones are not counted", async () => {
    const { rule } = await rows("voip-table", "Nextiva");
    const found = findingsFor(rule, undefined, "2026-12-09");
    const fee = found.findings.find((f) => f.code === "company_fee");
    // Regulatory recovery 44.25 + E911 fee 13.75 = $58.00; State E-911 and the others are not.
    expect(fee).toMatchObject({ amountCents: 5800, confidencePct: 85 });
    expect(fee?.lineIds).toHaveLength(2);
    // The agreement ends Nov 4 2028: outside 90 days.
    expect(codes(found)).not.toContain("contract_ending");
    expect(codes(findingsFor(rule, undefined, "2028-08-10"))).toContain("contract_ending");
    expect(codes(findingsFor(rule, undefined, "2028-08-05"))).not.toContain("contract_ending");
  });

  it("a scan or a picture is never more than 70% sure", async () => {
    for (const name of ["scan-pdf", "image-png"]) {
      const { rule } = await rows(name, "Comcast Business");
      const found = findingsFor(rule, undefined, "2026-12-22");
      expect(found.findings.length, name).toBeGreaterThan(0);
      for (const f of found.findings) expect(f.confidencePct, name).toBeLessThanOrEqual(70);
    }
  });

  it("two months of one account: a price that rose is found, a bill alone has no such finding", async () => {
    const { rule: before } = await rows("cable-three-page");
    // A price rise needs both lines to print a period of the same length: give each bill's one.
    const internet = before.lines.find((l) => l.description === "Business Internet 300 Mbps")!;
    [internet.periodStart, internet.periodEnd] = ["2026-11-12", "2026-12-11"];
    const rose = structuredClone(before);
    const later = {
      ...rose,
      id: "later",
      billDate: "2026-12-12",
      lines: rose.lines.map((l) =>
        l.description === "Business Internet 300 Mbps"
          ? { ...l, id: `${l.id}:later`, amountCents: l.amountCents + 1000 }
          : { ...l, id: `${l.id}:later` },
      ),
    };
    const result = buildFindings([before, later], "2026-12-13");
    expect(result.get("later")?.findings.map((f) => [f.code, f.amountCents])).toEqual([
      ["price_rose", 1000],
    ]);
    expect(result.get(before.id)?.findings).toEqual([]);
  });
});

describe("two completely read bills of one account", () => {
  it("find the price that rose, from the bills as drawn, as sure as the rule gets", async () => {
    const [september, november] = await Promise.all([
      rows("monthly-october"),
      rows("monthly-november"),
    ]);
    for (const { result } of [september, november]) {
      expect(result).toMatchObject({ status: "read", sumChecked: true, totalInFile: true });
    }
    const found = buildFindings([september.rule, november.rule], "2026-12-09");
    expect(
      found.get("monthly-november")?.findings.map((f) => [f.code, f.amountCents, f.confidencePct]),
    ).toEqual([["price_rose", 1000, 90]]);
    expect(found.get("monthly-october")?.findings).toEqual([]);
  });
});

describe("what the person is shown", () => {
  it("is 'nothing to flag' only for what was checked, on a clean bill from an unknown company", async () => {
    const { rule, result } = await rows("cable-three-page");
    const report = buildReport(
      {
        status: "read",
        reason: null,
        checkLevel: result.checkLevel,
        sumChecked: result.sumChecked,
        complete: result.sumChecked && result.totalInFile,
        balanceOff: false,
        hasFeeList: false,
        hasContractSentence: false,
        unusedDates: 0,
      },
      findingsFor(rule, undefined, "2026-12-09"),
    );
    expect(report.state).toBe("nothing");
    expect(report.checked).toContain("The lines add up to the charges the bill states.");
    expect(report.checked.join(" ")).not.toMatch(/company-set fees|bill before/);
    expect(report.notChecked.join(" ")).toMatch(/need the bill before from the same account/);
  });
});
