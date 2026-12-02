import { describe, expect, it } from "vitest";
import { COMING_UP_DAYS, COMING_UP_DRAWN } from "@/config/home";
import { PEOPLE } from "@/config/people";
import { billsNextMonth } from "@/detection/forecast";
import { detectionInputOf } from "@/detectors/recurring-source";
import { comingUp } from "@/insights/coming-up";
import { comingUpReply } from "@/lib/jane-agent/replies";
import { inputFor, SAMPLE_TODAY } from "@/profile/sample";
import type { ProfileInput } from "@/profile/build";
import { account, built } from "@/traps/__fixtures__/built";
import { addDays } from "@/detection/units";
import { billsAhead, comingUpRows } from "./coming-up";

// Hold at 3c5f23a (walker, Dec 2): the chat's "What bills are coming up?" and Home's strip were
// built with their own window (31 days, seven rows) and not from billsNextMonth, the one month of
// bills /bills, the low balance card and the chat's recurring answer read. A rent on the 1st at
// Dec 1 was listed on Dec 1 AND Jan 1; and nine bills said "7 things, $1,800.49" where /bills and
// the card said $1,920.49, because the cap of seven rows cut the total too.

const INTENT = { kind: "coming_up", days: null } as Parameters<typeof comingUpReply>[0];

type Tx = ProfileInput["transactions"][number];
const tx = (date: string, cents: number, description: string, pfc: string): Tx => ({
  date,
  amountCents: cents,
  description,
  pfc,
  accountId: "chk",
});
// Six months of a bill on one day of the month, the last on or before `lastMonth`.
const bill = (day: number, cents: number, name: string, pfc: string, months: string[]): Tx[] =>
  months.map((m) => tx(`${m}-${String(day).padStart(2, "0")}`, cents, name, pfc));
const GENERAL = "GENERAL_SERVICES_OTHER_GENERAL_SERVICES";
const UP_TO_NOV = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];

const person = (today: string, transactions: Tx[]): ProfileInput => ({
  ...built("bills", "bills", () => ({ accounts: [account("chk", "checking", 900_000)] })).data(),
  today,
  transactions,
});

// Rent $1,400 on the 1st, and four more bills: $15.49 + $70.00 + $45.00 + $150.00 = $280.49.
// By hand on Dec 1, the month runs Dec 1 through Jan 1: five bills, $1,680.49, rent once.
const FIVE = (rentPaidToday: boolean): Tx[] => [
  ...bill(1, 140_000, "ACME APARTMENTS RENT", "RENT_AND_UTILITIES_RENT", [
    ...UP_TO_NOV,
    ...(rentPaidToday ? ["2026-12"] : []),
  ]),
  ...bill(5, 1_549, "STREAMFLIX", GENERAL, UP_TO_NOV),
  ...bill(10, 7_000, "PHONE COMPANY", GENERAL, UP_TO_NOV),
  ...bill(15, 4_500, "CITY GYM", GENERAL, UP_TO_NOV),
  ...bill(20, 15_000, "POWER AND LIGHT", GENERAL, UP_TO_NOV),
];
// Nine monthly bills: $1,400 + 150 + 100 + 70 + 45 + 40 + 30 + 60 + 25.49 = $1,920.49.
const NINE: Tx[] = [
  ...bill(1, 140_000, "ACME APARTMENTS RENT", "RENT_AND_UTILITIES_RENT", UP_TO_NOV),
  ...bill(3, 15_000, "POWER AND LIGHT", GENERAL, UP_TO_NOV),
  ...bill(6, 10_000, "WATER WORKS", GENERAL, UP_TO_NOV),
  ...bill(9, 7_000, "PHONE COMPANY", GENERAL, UP_TO_NOV),
  ...bill(12, 4_500, "CITY GYM", GENERAL, UP_TO_NOV),
  ...bill(15, 4_000, "INTERNET CO", GENERAL, UP_TO_NOV),
  ...bill(18, 3_000, "TRASH SERVICE", GENERAL, UP_TO_NOV),
  ...bill(21, 6_000, "CAR WASH CLUB", GENERAL, UP_TO_NOV),
  ...bill(24, 2_549, "STREAMFLIX", GENERAL, UP_TO_NOV),
];

const total = (rows: { amountCents: number | null }[]) =>
  rows.reduce((n, r) => n + (r.amountCents ?? 0), 0);
const money = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

// What the chat's backup answer says, as a count and a figure.
function chatSays(data: ProfileInput) {
  const rows = comingUpRows(detectionInputOf(data), []);
  const body = comingUpReply(INTENT, rows).body;
  const head = /^(\d+) things? (?:is|are) coming up(?:, (\$[\d,]+\.\d{2}) in all)?\./.exec(body);
  return { rows, body, count: head ? Number(head[1]) : 0, total: head?.[2] ?? null };
}

describe("what's coming up: the chat, Home's strip and /bills read one function", () => {
  it.each([
    ["rent due today, not yet paid", false],
    ["rent paid today", true],
  ])("a rent on the 1st at Dec 1, %s: five bills, $1,680.49, the rent once", (_why, paid) => {
    const data = person("2026-12-01", FIVE(paid));
    const listed = billsNextMonth(detectionInputOf(data));
    expect(listed).toHaveLength(5);
    expect(total(listed)).toBe(168_049);
    const chat = chatSays(data);
    expect(chat.count).toBe(5);
    expect(chat.total).toBe("$1,680.49");
    expect(chat.rows.filter((r) => /RENT/i.test(r.label))).toHaveLength(1);
    expect(chat.body).toContain("5 things are coming up, $1,680.49 in all.");
  });

  it("nine bills: the chat says 9 things and $1,920.49, whatever is drawn", () => {
    const data = person("2026-12-01", NINE);
    const chat = chatSays(data);
    expect(billsNextMonth(detectionInputOf(data))).toHaveLength(9);
    expect(chat.count).toBe(9);
    expect(chat.total).toBe("$1,920.49");
    expect(chat.rows).toHaveLength(9);
    // Seven are listed in words, then "and 2 more": the head's count and total are all nine.
    const lines = chat.body.split("\n").filter((l) => l.startsWith("- "));
    expect(lines).toHaveLength(COMING_UP_DRAWN + 1);
    expect(lines.at(-1)).toBe("- and 2 more: see Bills");
  });

  it.each(["2026-12-01", "2026-12-02", "2026-11-30"])(
    "the same on the person's own day %s (3 pm and 7 pm Pacific are one day: the data's today)",
    (today) => {
      for (const txs of [FIVE(false), FIVE(true), NINE]) {
        const data = person(today, txs);
        const listed = billsNextMonth(detectionInputOf(data));
        const chat = chatSays(data);
        expect(chat.count).toBe(listed.length);
        expect(chat.total).toBe(listed.length === 0 ? null : money(total(listed)));
      }
    },
  );

  it("seven bills or fewer: no 'more' line", () => {
    expect(chatSays(person("2026-12-01", FIVE(false))).body).not.toContain("more: see Bills");
  });

  it("a person with no bills hears what they heard before", () => {
    const data = person("2026-12-01", []);
    expect(chatSays(data).body).toBe("Nothing is coming up that I can see.");
  });

  it("Home's rows, the chat's answer and billsNextMonth agree for every sample person", () => {
    const changed: string[] = [];
    for (const { id } of PEOPLE) {
      const input = detectionInputOf(inputFor(id));
      const listed = billsNextMonth(input);
      const rows = comingUpRows(input, []);
      // Same count and total as /bills and the low balance card, whatever is drawn.
      expect(
        rows.filter((r) => r.kind === "bill"),
        id,
      ).toHaveLength(listed.length);
      expect(total(rows), id).toBe(total(listed));
      const said = comingUpReply(INTENT, rows).body;
      if (rows.length > 0) {
        expect(said, id).toContain(
          `${rows.length === 1 ? "1 thing is" : `${rows.length} things are`} coming up`,
        );
      }
      // The old window, for the differential: 31 days of bills, at most seven rows.
      const old = comingUp(billsAhead(input, COMING_UP_DAYS), [], input.asOf, {
        days: COMING_UP_DAYS,
        limit: 7,
      });
      if (old.length !== rows.length || total(old) !== total(rows)) {
        changed.push(
          `${id}: ${old.length} rows ${money(total(old))} -> ${rows.length} rows ${money(total(rows))}`,
        );
      }
    }
    // Only people with a bill on both ends of the month, or more than seven bills, change.
    expect(SAMPLE_TODAY).toBe("2026-10-17");
    expect(addDays(SAMPLE_TODAY, COMING_UP_DAYS)).toBe("2026-11-17");
    // The differential (old window against billsNextMonth), each changed person named in the PR:
    // today every one of them is a person the old cap of seven cut, with the figure cut as well.
    expect(changed.length).toBeGreaterThan(0);
    for (const line of changed) expect(line, line).toMatch(/: 7 rows/);
  });
});
