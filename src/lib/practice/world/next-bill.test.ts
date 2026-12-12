import { describe, expect, it } from "vitest";
import { monthlyPriceOf, type Snapshot } from "../bill-math";
import type { Offer } from "../jane/offer";
import { CURRENT, SNAPSHOT } from "../rule-fixtures";
import { DESKS } from "./desks";
import { issueNextBill } from "./next-bill";
import { score } from "./score";
import { verifyNextBill } from "./verify";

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
    const next = issueNextBill(SNAPSHOT, { desk: DESKS.harbor, offer: offer({}) });
    expect(monthlyPriceOf(next.lines)).toBe(CURRENT - 1000);
    expect(next.billDate).toBe("2027-01-18");
    expect(next.periodStart).toBe("2026-12-18");
    expect(next.periodEnd).toBe("2027-01-17");
    expect(SNAPSHOT.billDate).toBe("2026-12-18");
  });

  it("takes the paper fee line off when the vendor said it did", () => {
    const next = issueNextBill(SNAPSHOT, {
      desk: DESKS.summit,
      offer: offer({
        monthlyCents: CURRENT - 1299,
        feesRemoved: [{ code: "paper_bill", cents: 299 }],
      }),
    });
    expect(next.lines.some((l) => /paper/i.test(l.description))).toBe(false);
    expect(monthlyPriceOf(next.lines)).toBe(CURRENT - 1299);
  });

  it("shows the old price when the desk does not apply it", () => {
    const next = issueNextBill(SNAPSHOT, { desk: DESKS.pioneer, offer: offer({}) });
    expect(monthlyPriceOf(next.lines)).toBe(CURRENT);
  });

  it("goes over a month end and a year end", () => {
    const end: Snapshot = {
      ...SNAPSHOT,
      billDate: "2026-12-31",
      periodEnd: "2026-12-31",
      dueDate: "2027-01-31",
    };
    const next = issueNextBill(end, { desk: DESKS.harbor, offer: offer({}) });
    expect(next.billDate).toBe("2027-01-31");
    expect(next.dueDate).toBe("2027-02-28");
    const feb: Snapshot = {
      ...SNAPSHOT,
      billDate: "2027-01-31",
      periodStart: "2027-01-01",
      periodEnd: "2027-01-31",
    };
    const after = issueNextBill(feb, { desk: DESKS.harbor, offer: offer({}) });
    expect(after.billDate).toBe("2027-02-28");
    expect(after.periodEnd).toBe("2027-02-28");
  });
});

describe("the check on the next bill", () => {
  const applied = (o: Offer) => issueNextBill(SNAPSHOT, { desk: DESKS.harbor, offer: o });

  it("proves a price at or below what was agreed", () => {
    const v = verifyNextBill(SNAPSHOT, applied(offer({})), { agreedCents: CURRENT - 1000 });
    expect(v).toMatchObject({
      result: "proven",
      why: null,
      oldCents: CURRENT,
      newCents: CURRENT - 1000,
    });
  });

  it("does not prove an unchanged price", () => {
    const next = issueNextBill(SNAPSHOT, { desk: DESKS.pioneer, offer: offer({}) });
    expect(verifyNextBill(SNAPSHOT, next, { agreedCents: CURRENT - 1000 })).toMatchObject({
      result: "not_applied",
      why: "price_unchanged",
    });
  });

  it("does not prove a price that is lower, but not as low as agreed", () => {
    const v = verifyNextBill(SNAPSHOT, applied(offer({ monthlyCents: CURRENT - 200 })), {
      agreedCents: CURRENT - 1000,
    });
    expect(v).toMatchObject({ result: "not_applied", why: "price_higher_than_agreed" });
  });

  it("does not prove a lower price bought by cutting the service", () => {
    const next = applied(offer({}));
    const cut = { ...next, lines: next.lines.filter((l) => l.description !== "Voice line") };
    expect(verifyNextBill(SNAPSHOT, cut, { agreedCents: CURRENT - 1000 })).toMatchObject({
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
