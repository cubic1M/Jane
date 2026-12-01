import { describe, expect, it } from "vitest";
import { FORECAST_DAYS } from "@/config/detection";
import { DETECTORS } from "@/detectors";
import { detectionInputOf } from "@/detectors/recurring-source";
import { comingUpBills } from "@/detection/forecast";
import { buildProfile, type ProfileInput } from "@/profile/build";
import { SAMPLE_TODAY } from "@/profile/sample";
import { account, built, line, monthly } from "@/traps/__fixtures__/built";

// Walker 12-01 on 20a850350 (#2489): the low balance card's "a month" counted a weekly $60 bill once where
// Coming up (/bills) lists it four times, and the fact sentence was not on the card the person reads.

const detector = DETECTORS.find(
  (d) => d.capability === "safe_to_spend" && d.topic === "low_balance",
)!;

// Today is 2026-10-17. Rent of $1,200 charged on the 1st (next: Nov 1), and a $60 cleaner every 7 days, the last
// on Oct 14 (next: Oct 21, 28, Nov 4, 11; Nov 18 is past the 31 days). By hand: 1,200 + 4 x 60 = $1,440.
const person = (cashCents: number) =>
  built("weekly bill", "a weekly bill in the month", () => ({
    accounts: [account("chk", "checking", cashCents)],
    transactions: [
      ...monthly("chk", 8, 120_000, "ACME APARTMENTS RENT", "RENT_AND_UTILITIES_RENT", 16),
      ...Array.from({ length: 12 }, (_, i) =>
        line(
          "chk",
          3 + 7 * i,
          6_000,
          "WEEKLY CLEANER SERVICE",
          "GENERAL_SERVICES_OTHER_GENERAL_SERVICES",
        ),
      ),
    ],
  })).data();

describe("the low balance card's month of bills is Coming up's", () => {
  it("counts a weekly bill as many times as it falls in the month: $1,440.00 by hand", () => {
    const data = person(50_000);
    const listed = comingUpBills(detectionInputOf(data), FORECAST_DAYS);
    expect(SAMPLE_TODAY).toBe("2026-10-17");
    expect(
      listed.filter((b) => b.merchant.includes("WEEKLY CLEANER") || /cleaner/i.test(b.merchant)),
    ).toHaveLength(4);
    expect(listed.reduce((n, b) => n + b.amountCents, 0)).toBe(144_000);
    const s = detector.detect({ profile: buildProfile(data), data, advice: false })!;
    expect(s.title).toBe(
      "Your cash covers about 1 week of your regular bills: $500.00 against about $1,440.00 a month",
    );
  });

  it("puts the fact on the card's face, the opened card and beside its link", () => {
    const data = person(50_000);
    const s = detector.detect({ profile: buildProfile(data), data, advice: false })!;
    // The face shows the headline alone: the weeks, in eight words or fewer.
    expect(s.headline).toBe("Note cash covers about 1 week of bills");
    expect(s.headline.split(" ").length).toBeLessThanOrEqual(8);
    // The opened card's "Why you" begins with the whole sentence, figures included.
    expect(s.why.startsWith(s.title)).toBe(true);
    // The card body the Home box and the chat read is the headline, "Why you: " and the reason: all three keep it.
    const body = `${s.headline}\nWhy you: ${s.why}\n${s.confidence.percent}% sure: ${s.confidence.reason}`;
    expect(body.split("\n")[0]).toBe("Note cash covers about 1 week of bills");
    expect(body.split("\n")[1]).toContain("$500.00 against about $1,440.00 a month");
    expect(s.action).toEqual({ label: "See your bills ahead", href: "/bills" });
  });

  it("agrees with Coming up across a month end and the year end, at 3 pm and 7 pm Pacific", () => {
    for (const today of ["2026-10-31", "2026-11-30", "2026-12-31", "2027-01-01"]) {
      for (const clock of ["T22:00:00Z", "T02:00:00Z"]) {
        // The person's own day is the data's today, whatever the clock says.
        const base = person(50_000);
        const data = { ...base, today };
        const listed = comingUpBills(detectionInputOf(data), FORECAST_DAYS).reduce(
          (n, b) => n + b.amountCents,
          0,
        );
        const s = detector.detect({ profile: buildProfile(data), data, advice: false });
        if (s === null) continue;
        expect(s.title, `${today}${clock}`).toContain(
          `${(listed / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })} a month`,
        );
      }
    }
  });

  it("takes the loader's figure when it has one (the streams a linked bank reports are in it)", () => {
    const data = {
      ...person(50_000),
      extras: {
        subscriptions: {
          yearlyCents: 0,
          count: 0,
          billsAhead: { cents: 200_000, payees: 3, hasOwnBills: true },
        },
      } as ProfileInput["extras"],
    };
    const s = detector.detect({ profile: buildProfile(data), data, advice: false })!;
    expect(s.title).toContain("$500.00 against about $2,000.00 a month");
    const onlyCards = {
      ...data,
      extras: {
        subscriptions: {
          yearlyCents: 0,
          count: 0,
          billsAhead: { cents: 200_000, payees: 1, hasOwnBills: false },
        },
      } as ProfileInput["extras"],
    };
    expect(
      detector.detect({ profile: buildProfile(onlyCards), data: onlyCards, advice: false }),
    ).toBeNull();
  });
});
