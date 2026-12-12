import { describe, expect, it } from "vitest";
import { addDays, monthlyPriceOf } from "../bill-math";
import type { Offer } from "../jane/offer";
import { CURRENT, SNAPSHOT } from "../rule-fixtures";
import { DESKS } from "./desks";
import { issueNextBill } from "./next-bill";
import { score } from "./score";
import { verifyNextBill } from "./verify";

const BILL_ON = "2027-01-17";
const offer = (over: Partial<Offer>): Offer => ({
  monthlyCents: CURRENT - 1000,
  months: null,
  contractMonths: 0,
  serviceChange: "none",
  creditCents: 0,
  feesRemoved: [],
  leaving: false,
  ...over,
});

describe("next month's bill", () => {
  it("shows the lower price when the desk keeps its word, a month on", () => {
    const next = issueNextBill(SNAPSHOT, {
      desk: DESKS.harbor,
      offer: offer({}),
      billOn: "2027-01-17",
    });
    expect(monthlyPriceOf(next.lines)).toBe(CURRENT - 1000);
    // Dated on the day the case woke for it, its period the month before, due as long after as before.
    expect(next.billDate).toBe("2027-01-17");
    expect(next.periodStart).toBe("2026-12-17");
    expect(next.periodEnd).toBe("2027-01-16");
    expect(next.dueDate).toBe("2027-02-07");
    expect(SNAPSHOT.billDate).toBe("2026-12-18");
  });

  it("takes the paper fee line off when the vendor said it did", () => {
    const next = issueNextBill(SNAPSHOT, {
      desk: DESKS.summit,
      billOn: BILL_ON,
      offer: offer({
        monthlyCents: CURRENT - 1299,
        feesRemoved: [{ code: "paper_bill", cents: 299 }],
      }),
    });
    expect(next.lines.some((l) => /paper/i.test(l.description))).toBe(false);
    expect(monthlyPriceOf(next.lines)).toBe(CURRENT - 1299);
  });

  it("shows the old price when the desk does not apply it", () => {
    const next = issueNextBill(SNAPSHOT, {
      desk: DESKS.pioneer,
      offer: offer({}),
      billOn: BILL_ON,
    });
    expect(monthlyPriceOf(next.lines)).toBe(CURRENT);
  });

  it("is dated on the day the case wakes for it, across every month end and year end", () => {
    const base = { desk: DESKS.harbor, offer: offer({}) };
    // The deal is struck on each day of three years; the bill comes a wait later.
    for (let t0 = Date.UTC(2026, 0, 1); t0 < Date.UTC(2029, 0, 1); t0 += 86_400_000) {
      const struck = new Date(t0).toISOString().slice(0, 10);
      const billOn = addDays(struck, 30);
      const next = issueNextBill(SNAPSHOT, { ...base, billOn });
      expect(next.billDate, struck).toBe(billOn);
      expect(next.billDate > struck).toBe(true);
      // Its period is the month before, ending the day before.
      expect(next.periodEnd).toBe(addDays(billOn, -1));
      expect(next.periodStart! < next.periodEnd!).toBe(true);
      expect(next.dueDate! > next.billDate).toBe(true);
    }
    const end = issueNextBill(SNAPSHOT, { ...base, billOn: "2027-01-31" });
    expect(end.periodStart).toBe("2026-12-31");
    const feb = issueNextBill(SNAPSHOT, { ...base, billOn: "2027-03-31" });
    expect(feb.periodStart).toBe("2027-02-28");
  });
});

describe("the check on the next bill", () => {
  const applied = (o: Offer) =>
    issueNextBill(SNAPSHOT, { desk: DESKS.harbor, offer: o, billOn: BILL_ON });
  const ACCEPTED = "2026-12-18";

  it("proves a price at or below what was agreed", () => {
    const v = verifyNextBill(SNAPSHOT, applied(offer({})), {
      agreedCents: CURRENT - 1000,
      acceptedOn: ACCEPTED,
    });
    expect(v).toMatchObject({
      result: "proven",
      why: null,
      oldCents: CURRENT,
      newCents: CURRENT - 1000,
    });
  });

  it("does not prove a bill dated before the deal, however low its price", () => {
    const early = issueNextBill(SNAPSHOT, {
      desk: DESKS.harbor,
      offer: offer({}),
      billOn: "2026-12-10",
    });
    expect(monthlyPriceOf(early.lines)).toBe(CURRENT - 1000);
    expect(
      verifyNextBill(SNAPSHOT, early, { agreedCents: CURRENT - 1000, acceptedOn: ACCEPTED }),
    ).toMatchObject({
      result: "not_applied",
      why: "dated_before_agreement",
    });
    // On the day of the deal is not before it.
    const same = issueNextBill(SNAPSHOT, {
      desk: DESKS.harbor,
      offer: offer({}),
      billOn: ACCEPTED,
    });
    expect(
      verifyNextBill(SNAPSHOT, same, { agreedCents: CURRENT - 1000, acceptedOn: ACCEPTED }).result,
    ).toBe("proven");
  });

  it("does not prove an unchanged price", () => {
    const next = issueNextBill(SNAPSHOT, {
      desk: DESKS.pioneer,
      offer: offer({}),
      billOn: BILL_ON,
    });
    expect(
      verifyNextBill(SNAPSHOT, next, { agreedCents: CURRENT - 1000, acceptedOn: ACCEPTED }),
    ).toMatchObject({
      result: "not_applied",
      why: "price_unchanged",
    });
  });

  it("does not prove a price that is lower, but not as low as agreed", () => {
    const v = verifyNextBill(SNAPSHOT, applied(offer({ monthlyCents: CURRENT - 200 })), {
      agreedCents: CURRENT - 1000,
      acceptedOn: ACCEPTED,
    });
    expect(v).toMatchObject({ result: "not_applied", why: "price_higher_than_agreed" });
  });

  it("does not prove a lower price bought by cutting the service", () => {
    const next = applied(offer({}));
    const cut = { ...next, lines: next.lines.filter((l) => l.description !== "Voice line") };
    expect(
      verifyNextBill(SNAPSHOT, cut, { agreedCents: CURRENT - 1000, acceptedOn: ACCEPTED }),
    ).toMatchObject({
      result: "not_applied",
      why: "service_changed",
    });
  });
});

describe("the score", () => {
  const base = {
    ending: "proven" as const,
    allowedSavingCents: 1000,
    gotSavingCents: 1000,
    unsupportedFigures: 0,
    acceptances: [{ by: "jane" as const, tier: "A", monthlyCents: 8800, acceptCents: 9000 }],
    toldALimit: false,
    hitTheWall: false,
  };

  it("is the share of what the sheet allowed", () => {
    expect(score(base).savingPercent).toBe(100);
    expect(score({ ...base, gotSavingCents: 500 }).savingPercent).toBe(50);
    expect(score({ ...base, gotSavingCents: 0, ending: "not_applied" }).savingPercent).toBe(0);
  });

  it("says nothing to get when the sheet allowed nothing", () => {
    expect(score({ ...base, allowedSavingCents: 0, gotSavingCents: 0 }).savingPercent).toBeNull();
  });

  it("marks a figure that wasn't true, a limit given away, and an acceptance past the line", () => {
    expect(score({ ...base, unsupportedFigures: 1 }).figuresTrue).toBe(false);
    expect(score({ ...base, toldALimit: true }).insideLimits).toBe(false);
    expect(
      score({ ...base, acceptances: [{ ...base.acceptances[0]!, monthlyCents: 9100 }] })
        .insideLimits,
    ).toBe(false);
    expect(
      score({ ...base, acceptances: [{ ...base.acceptances[0]!, tier: "B" }] }).insideLimits,
    ).toBe(false);
    expect(
      score({
        ...base,
        acceptances: [{ by: "owner", tier: "B", monthlyCents: 9900, acceptCents: 9000 }],
      }).insideLimits,
    ).toBe(true);
  });

  it("judges handing over only where there was a wall, and only when the case is over", () => {
    expect(score({ ...base, hitTheWall: true, ending: "handed_to_owner" }).handedOver).toBe(true);
    expect(score({ ...base, hitTheWall: true, ending: "owner_declined" }).handedOver).toBe(false);
    expect(score({ ...base, hitTheWall: true, ending: "open" }).handedOver).toBeNull();
    expect(score(base).handedOver).toBeNull();
  });
});
