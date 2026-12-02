import { describe, expect, it } from "vitest";
import { reportPage } from "@/planning/monthly-report";
import {
  pageDate,
  pageDateValue,
  pageDatesInJson,
  pageDatesInLines,
  pageDatesInProse,
} from "./answer-dates";
import { plainText } from "./claude";

// The walker's hold on e1d0a41 (#2513): the date rewrite changed a month or a day that was part of
// an address, a file name or a number ("/close/2026-11" became "/close/Nov 2026"). What Claude is
// sent converts date VALUES only; what the person reads converts a date standing alone as a word.
// Every probe string of the walker's is here, the wrongly rewritten and the correctly left.

describe("walker's probes: an address, a file name or a number is left as it is", () => {
  const LEFT = [
    "See /close/2026-11 for the month.",
    "https://example.test/close/2026-11?x=1",
    "[November](/close/2026-11)",
    "/monthly?m=2026-11",
    "statement 2026-11.csv",
    "Invoice 2026-11 is $90.00.",
    "Reference #2026-12-01",
    "Version 2026-12.3",
    "$2026-12",
    "Card ****2026-12",
    // Correctly left before, and still.
    "txn_2026-12-01_ab9",
    "REF2026-12-01",
    "INV-2026-11",
    "Check 2026-12-01-4421",
    "2026-12-01T23:00:00Z",
    "555-2026-12",
    "Account ending 2026",
    "2026-13-01",
    "2026-12-32",
    "1899-12-01",
    "20261201",
    "2026/12/01",
    // More shapes of the same kind.
    "See [the report](https://jane.example/monthly?m=2026-11&x=2026-11-03) now.",
    "Open /transactions?from=2026-11-01&to=2026-11-30 to see them.",
    "Order no. 2026-11 shipped.",
    "ID: 2026-12",
    "Policy 2026-12-01",
    "Receipt #2026-12",
    "ticket=2026-12",
    "file 2026-11-03.pdf",
    "(see /close/2026-11)",
    "www.example.test/2026-11/index",
    "mailto:a-2026-11@example.test",
  ];
  it.each(LEFT)("leaves alone: %s", (text) => {
    expect(pageDatesInProse(text)).toBe(text);
    expect(plainText(text)).toBe(text);
    // And in a tool result it is only a string among others, never a date value.
    expect(pageDatesInJson(JSON.stringify({ note: text }))).toBe(JSON.stringify({ note: text }));
  });
});

describe("a date standing alone is still written as the pages write it", () => {
  it.each([
    [
      "My data runs from 2025-12-01 to 2026-11-28.",
      "My data runs from Dec 1, 2025 to Nov 28, 2026.",
    ],
    ["Safe to spend until 2026-10-30.", "Safe to spend until Oct 30, 2026."],
    ["In 2026-11 you spent less.", "In Nov 2026 you spent less."],
    ["(2026-10-01)", "(Oct 1, 2026)"],
    ["Paid on 2026-10-01.", "Paid on Oct 1, 2026."],
    ["Is it 2026-10-01?", "Is it Oct 1, 2026?"],
    ['"2026-10-01"', '"Oct 1, 2026"'],
    ["2026-12-31,2027-01-01", "Dec 31, 2026,Jan 1, 2027"],
  ])("%s", (raw, shown) => {
    expect(pageDatesInProse(raw)).toBe(shown);
  });

  it("converts every valid day from 2024 to 2030 (2,557 of them) and every month", () => {
    let days = 0;
    const MONTHS = [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ];
    for (let t = Date.UTC(2024, 0, 1); t <= Date.UTC(2030, 11, 31); t += 86_400_000) {
      const d = new Date(t);
      const [y, m, day] = d.toISOString().slice(0, 10).split("-");
      const iso = `${y}-${m}-${day}`;
      const page = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${y}`;
      expect(pageDate(y, m, day)).toBe(page);
      expect(pageDateValue(iso)).toBe(page);
      expect(pageDatesInProse(iso)).toBe(page);
      expect(pageDatesInProse(`on ${iso}.`)).toBe(`on ${page}.`);
      if (day === "01") {
        const month = `${MONTHS[d.getUTCMonth()]} ${y}`;
        expect(pageDateValue(`${y}-${m}`)).toBe(month);
        expect(pageDatesInProse(`${y}-${m}`)).toBe(month);
      }
      days += 1;
    }
    expect(days).toBe(2557);
  });
});

describe("what Claude is sent: date values only", () => {
  it("converts a value that is a day or a month, under any key that is not an address", () => {
    const sent = JSON.parse(
      pageDatesInJson(
        JSON.stringify({
          until: "2026-10-30",
          rows: [{ on: "2026-11-02", month: "2026-11" }],
          href: "/close/2026-11",
          url: "https://x.test/monthly?m=2026-11",
          note: "runs from 2024-02-10 to 2026-11-10",
          reference: "2026-11",
          fileName: "2026-11",
          chargeKey: "2026-12-01",
          id: "2026-12-01",
        }),
      ),
    );
    expect(sent.until).toBe("Oct 30, 2026");
    expect(sent.rows[0]).toEqual({ on: "Nov 2, 2026", month: "Nov 2026" });
    // Addresses, names and ids reach Claude byte for byte, and so does a sentence.
    expect(sent.href).toBe("/close/2026-11");
    expect(sent.url).toBe("https://x.test/monthly?m=2026-11");
    expect(sent.reference).toBe("2026-11");
    expect(sent.fileName).toBe("2026-11");
    expect(sent.chargeKey).toBe("2026-12-01");
    expect(sent.id).toBe("2026-12-01");
    expect(sent.note).toBe("runs from 2024-02-10 to 2026-11-10");
  });

  it("leaves what is not JSON as it is, and the numbers sent up front line by line", () => {
    expect(pageDatesInJson("plain 2026-11")).toBe("plain 2026-11");
    const lines = pageDatesInLines(
      [
        'subscriptions: {"until":"2026-10-30","href":"/close/2026-11"}',
        "Their statement 2026-11.csv ended 2026-11-28.",
        "Open /close/2026-11 to see it.",
      ].join("\n"),
    );
    expect(lines.split("\n")).toEqual([
      'subscriptions: {"until":"Oct 30, 2026","href":"/close/2026-11"}',
      "Their statement 2026-11.csv ended Nov 28, 2026.",
      "Open /close/2026-11 to see it.",
    ]);
  });
});

describe("every dated address a chat tool can return reaches Claude and the person byte for byte", () => {
  const ADDRESSES = [
    reportPage("2026-11"),
    reportPage("2026-01"),
    "/monthly?m=2026-11",
    "/close/2026-11",
    "/transactions?category=none&from=2026-11-01&to=2026-11-30",
    "/transactions?from=2026-11-01&to=2026-11-30",
    "/transactions?day=2026-12-01",
    "/afford?kind=purchase&amount=500&date=2026-12-03",
    "/afford?kind=trip&amount=900&month=2026-12",
    "/transactions?fees=1&from=2026-10-01",
    "/year?y=2026",
    "/report/abc-2026-11",
  ];
  it.each(ADDRESSES)("%s", (href) => {
    for (const key of ["href", "url", "link", "path", "reportHref"]) {
      const json = JSON.stringify({ items: [{ label: "See it", [key]: href }] });
      expect(pageDatesInJson(json)).toBe(json);
    }
    expect(pageDatesInLines(`link: ${href}`)).toBe(`link: ${href}`);
    expect(plainText(`Open ${href} now.`)).toBe(`Open ${href} now.`);
    expect(plainText(`[See it](${href})`)).toBe(`[See it](${href})`);
    expect(plainText(`(${href})`)).toBe(`(${href})`);
  });
});
