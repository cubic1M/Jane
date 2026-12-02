import { describe, expect, it, vi } from "vitest";
import { DETECTORS } from "@/detectors";
import { billsAheadFor, detectionInputOf } from "@/detectors/recurring-source";
import { addDays, billsNextMonth, comingUpBills, monthAheadEnd } from "@/detection/forecast";
import { addMonths } from "@/lib/dates";
import { buildProfile, type ProfileInput } from "@/profile/build";
import { account, built, line, monthly } from "@/traps/__fixtures__/built";

// Matching fix 4 (walker 12-02 on 53af98e): the low balance card's "month of bills" is one month, today up to
// but not including the same day next month, so a rent due on the 1st counts once from Dec 1 (it was twice,
// Dec 1 and Jan 1); and an overdrawn account with no bills of its own is still a balance below zero.

const detector = DETECTORS.find(
  (d) => d.capability === "safe_to_spend" && d.topic === "low_balance",
)!;
const RENT = "RENT_AND_UTILITIES_RENT";
const PHONE = "RENT_AND_UTILITIES_TELEPHONE";
const NET = "RENT_AND_UTILITIES_INTERNET_AND_CABLE";
const INS = "GENERAL_SERVICES_INSURANCE";

type Row = ReturnType<typeof line>;
const row = (date: string, amountCents: number, description: string, pfc: string): Row => ({
  date,
  amountCents,
  description,
  pfc,
  accountId: "chk",
});
// A charge on one day of each month, the six months before `today` (the next ones are what Coming up expects).
const eachMonth = (today: string, day: number, cents: number, description: string, pfc: string) =>
  Array.from({ length: 6 }, (_, i) => {
    const first = addMonths(`${today.slice(0, 7)}-01`, -(i + 1));
    return row(`${first.slice(0, 8)}${String(day).padStart(2, "0")}`, cents, description, pfc);
  }).filter((r) => r.date < today);

// Dec 1: rent $1,600.00 on the 1st, a phone bill $75.49 on the 12th, internet $65.00 on the 20th, insurance
// $180.00 on the 28th. By hand, Dec 1 to Dec 31: 1,600.00 + 75.49 + 65.00 + 180.00 = $1,920.49. The month used to
// run to Jan 1 and take the rent twice: $3,520.49.
const renter = (today: string, cashCents: number): ProfileInput =>
  built("renter", "rent on the 1st", () => ({
    accounts: [account("chk", "checking", cashCents)],
    today,
    transactions: [
      ...eachMonth(today, 1, 160_000, "AVALON RENT", RENT),
      ...eachMonth(today, 12, 7_549, "VERIZON WIRELESS", PHONE),
      ...eachMonth(today, 20, 6_500, "COMCAST INTERNET", NET),
      ...eachMonth(today, 28, 18_000, "STATE FARM", INS),
    ].sort((a, b) => a.date.localeCompare(b.date)),
  })).data();

const cardFor = (data: ProfileInput) =>
  detector.detect({ profile: buildProfile(data), data, advice: false });

describe("a month of bills is one month, half-open", () => {
  it("is Dec 1 to Dec 31 on Dec 1: the rent once, $1,920.49 by hand", () => {
    const data = renter("2026-12-01", 60_000);
    const rows = billsNextMonth(detectionInputOf(data));
    expect(rows.map((b) => `${b.date} ${b.amountCents}`)).toEqual([
      "2026-12-01 160000",
      "2026-12-12 7549",
      "2026-12-20 6500",
      "2026-12-28 18000",
    ]);
    expect(billsAheadFor(data).cents).toBe(192_049);
    // The 31-day forecast still lists the second rent, the balance line's own.
    expect(
      comingUpBills(detectionInputOf(data), 31).filter((b) => b.date === "2027-01-01"),
    ).toHaveLength(1);
    const card = cardFor(data)!;
    expect(card.title).toBe(
      "Your cash covers about 1 week of your regular bills: $600.00 against about $1,920.49 a month",
    );
    expect(card.headline).toBe("Note cash covers about 1 week of bills");
  });

  it("the probe of the code's own sum equals the hand figure to the cent", () => {
    const data = renter("2026-12-01", 60_000);
    const probe = billsNextMonth(detectionInputOf(data)).reduce((n, b) => n + b.amountCents, 0);
    expect(probe).toBe(160_000 + 7_549 + 6_500 + 18_000);
  });

  it("ends the month on the same day next month, or the end of a shorter month", () => {
    const ends: Record<string, string> = {
      "2026-12-01": "2027-01-01",
      "2026-12-31": "2027-01-31",
      "2027-01-01": "2027-02-01",
      "2027-01-29": "2027-03-01",
      "2027-01-30": "2027-03-01",
      "2027-01-31": "2027-03-01",
      "2027-02-01": "2027-03-01",
      "2027-02-27": "2027-03-27",
      "2027-03-31": "2027-05-01",
      "2028-01-29": "2028-02-29",
      "2028-01-31": "2028-03-01",
      "2028-02-28": "2028-03-28",
      "2028-02-29": "2028-03-29",
    };
    for (const [day, end] of Object.entries(ends)) expect(monthAheadEnd(day), day).toBe(end);
  });

  it("holds a day: Jan 31 to Feb 28 takes a bill on the 28th and not a rent on Mar 1", () => {
    const today = "2027-01-31";
    const data: ProfileInput = built("renter", "bills on the 1st and the 28th", () => ({
      accounts: [account("chk", "checking", 50_000)],
      today,
      transactions: [
        ...eachMonth(today, 1, 160_000, "AVALON RENT", RENT),
        ...eachMonth(today, 28, 18_000, "STATE FARM", INS),
      ].sort((a, b) => a.date.localeCompare(b.date)),
    })).data();
    const rows = billsNextMonth(detectionInputOf(data)).map((b) => b.date);
    expect(rows).toEqual(["2027-02-01", "2027-02-28"]);
  });
});

describe("a bill dated the 31st is one bill in the month, read on the 31st (CodeRabbit)", () => {
  it("is not counted on Jan 31 and again on Feb 28", () => {
    const today = "2027-01-31";
    const data: ProfileInput = built("31st", "a bill on the 31st", () => ({
      accounts: [account("chk", "checking", 50_000)],
      today,
      transactions: ["2026-07-31", "2026-08-31", "2026-10-31", "2026-12-31"].map((d) =>
        row(d, 9_000, "BIG WATER CO", "RENT_AND_UTILITIES_WATER"),
      ),
    })).data();
    const all = comingUpBills(detectionInputOf(data), 31).filter((b) => /WATER/i.test(b.merchant));
    const kept = billsNextMonth(detectionInputOf(data)).filter((b) => /WATER/i.test(b.merchant));
    expect(kept.length).toBeLessThanOrEqual(1);
    expect(kept.length).toBeLessThanOrEqual(all.length);
  });
});

describe("frozen calendar sweep: a rent due on the 1st is counted once on every day, at 3 pm and 7 pm Pacific", () => {
  const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => addDays(from, i));
  const SWEEP = [...days("2026-11-28", 37), ...days("2027-02-27", 4), ...days("2028-02-27", 4)];
  const clocks = ["2026-12-31T23:00:00Z", "2027-01-01T03:00:00Z"];
  const answers: Record<string, string[]> = {};
  for (const clock of clocks) {
    it(`at ${clock}`, () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(clock));
      const out: string[] = [];
      for (const today of SWEEP) {
        const data = renter(today, 60_000);
        const rents = billsNextMonth(detectionInputOf(data)).filter((b) =>
          /AVALON/i.test(b.merchant),
        );
        expect(rents.length, today).toBe(1);
        out.push(`${today} ${cardFor(data)?.title ?? "none"}`);
      }
      vi.useRealTimers();
      answers[clock] = out;
    });
  }
  it("3 pm and 7 pm agree", () => {
    expect(answers[clocks[0]!]).toEqual(answers[clocks[1]!]);
  });
});

describe("a balance below zero is a fact worth the card with no bills ahead", () => {
  const nothing = (cashCents: number, extra: Row[] = [], today?: string) =>
    built("no bills", "one-off charges only", () => ({
      accounts: [account("chk", "checking", cashCents)],
      ...(today ? { today } : {}),
      transactions: [
        line("chk", 9, 4_317, "ZZ HARDWARE 0101", null),
        line("chk", 40, 2_864, "ZZ SHOP", null),
        ...extra,
      ],
    })).data();

  it("says it as a fact, with no bills and no advice", () => {
    const card = cardFor(nothing(-33_500))!;
    expect(card.headline).toBe("Note your account is overdrawn");
    expect(card.title).toBe(
      "You're $335.00 overdrawn, and no regular bills of your own are expected in the next month",
    );
    expect(card.short).toBe("You're $335.00 overdrawn.");
    expect(card.factOnly).toBe(true);
    expect(card.urgency).toBe("now");
    expect(card.worthCents).toBe(33_500);
    const words = `${card.title} ${card.headline} ${card.short} ${card.why}`;
    expect(words).not.toMatch(/\b(?:switch|cancel|move|file|claim|should|must|transfer)\b/i);
  });

  it("is silent at zero or above, and for cash against no bills", () => {
    expect(cardFor(nothing(0))).toBeNull();
    expect(cardFor(nothing(1))).toBeNull();
    expect(cardFor(nothing(10_000))).toBeNull();
  });

  it("counts an overdraft fee seen in the data", () => {
    const card = cardFor(
      nothing(-1_000, [line("chk", 20, 3_400, "OVERDRAFT FEE", "BANK_FEES_OVERDRAFT_FEES")]),
    )!;
    expect(card.why).toContain("overdraft fees have cost you $34.00");
    expect(card.worthCents).toBe(3_400);
  });

  it("with only payments to the person's own card, an overdrawn balance still has the card", () => {
    const data = built("cards only", "only a card payment is regular", () => ({
      accounts: [account("chk", "checking", -5_000)],
      transactions: monthly(
        "chk",
        6,
        90_000,
        "CHASE CARD PAYMENT",
        "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT",
        3,
      ),
    })).data();
    expect(billsAheadFor(data).hasOwnBills).toBe(false);
    expect(cardFor(data)?.headline).toBe("Note your account is overdrawn");
    const fine = { ...data, accounts: [account("chk", "checking", 5_000)] };
    expect(cardFor(fine)).toBeNull();
  });

  it("with bills ahead the card is the one it was", () => {
    const card = cardFor(renter("2026-12-01", -20_000))!;
    expect(card.title).toBe(
      "You're $200.00 overdrawn, against about $1,920.49 a month in regular bills",
    );
  });
});
