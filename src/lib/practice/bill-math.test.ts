import { describe, expect, it } from "vitest";
import {
  addDays,
  addMonths,
  dollars,
  monthlyPriceOf,
  paperFeeOf,
  totalChargesOf,
  type SnapLine,
} from "./bill-math";

const line = (over: Partial<SnapLine>): SnapLine => ({
  position: 1,
  page: 1,
  sectionHeading: "Monthly",
  description: "Internet",
  quote: "Internet",
  amountCents: 0,
  isSubtotal: false,
  periodStart: null,
  periodEnd: null,
  servicePosition: null,
  chargeClass: "recurring",
  classSource: "heading",
  ...over,
});

describe("what a month costs on a bill", () => {
  const lines = [
    line({ position: 1, amountCents: 8000 }),
    line({
      position: 2,
      description: "Paper bill fee",
      chargeClass: "company_fee",
      amountCents: 299,
    }),
    line({ position: 3, description: "Promo", chargeClass: "discount", amountCents: -1000 }),
    line({ position: 4, description: "State tax", chargeClass: "tax", amountCents: 700 }),
    line({
      position: 5,
      description: "Subtotal",
      chargeClass: "recurring",
      amountCents: 9999,
      isSubtotal: true,
    }),
    line({ position: 6, description: "Payment", chargeClass: "payment", amountCents: -5000 }),
  ];

  it("adds recurring charges, company fees and discounts; not taxes, subtotals or payments", () => {
    expect(monthlyPriceOf(lines)).toBe(8000 + 299 - 1000);
  });

  it("finds the paper bill fee", () => {
    expect(paperFeeOf(lines)?.amountCents).toBe(299);
    expect(paperFeeOf([lines[0]!])).toBeNull();
  });

  it("totals every charge but the payments and subtotals", () => {
    expect(totalChargesOf(lines)).toBe(8000 + 299 - 1000 + 700);
  });
});

describe("months and days", () => {
  it("keeps the day, or the last day of a shorter month", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-03-31", 1)).toBe("2026-04-30");
    expect(addMonths("2026-10-31", 1)).toBe("2026-11-30");
  });

  it("goes over a year end both ways", () => {
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
    expect(addMonths("2026-12-31", 2)).toBe("2027-02-28");
    expect(addMonths("2026-11-30", 3)).toBe("2027-02-28");
    expect(addMonths("2027-01-15", -1)).toBe("2026-12-15");
    expect(addMonths("2026-01-01", 24)).toBe("2028-01-01");
  });

  it("matches a reference for every day of three years", () => {
    for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2029, 0, 1); t += 86_400_000) {
      const d = new Date(t);
      const day = d.toISOString().slice(0, 10);
      for (const n of [1, 12, 24]) {
        const result = new Date(`${addMonths(day, n)}T00:00:00Z`);
        const months = d.getUTCFullYear() * 12 + d.getUTCMonth() + n;
        expect(result.getUTCFullYear() * 12 + result.getUTCMonth()).toBe(months);
        expect(result.getUTCDate()).toBeLessThanOrEqual(d.getUTCDate());
        // Never short by more than the month's own length.
        expect(result.getUTCDate() === d.getUTCDate() || result.getUTCDate() >= 28).toBe(true);
      }
    }
  });

  it("adds days across month and year ends", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2026-02-27", 2)).toBe("2026-03-01");
    expect(addDays("2028-02-27", 2)).toBe("2028-02-29");
  });

  it("refuses what is not a day", () => {
    expect(() => addMonths("12/15/2026", 1)).toThrow();
    expect(() => addDays("tomorrow", 1)).toThrow();
  });

  it("writes dollars", () => {
    expect(dollars(5)).toBe("$0.05");
    expect(dollars(123456)).toBe("$1,234.56");
  });
});
