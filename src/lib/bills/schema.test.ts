import { describe, expect, it } from "vitest";
import { UNTRUSTED_TEXT_RULE } from "@/lib/untrusted-text";
import { parseReaderAnswer, READER_PROMPT, READER_SCHEMA } from "./schema";
import { loadFixture } from "./test-fixtures";

describe("the form Claude fills", () => {
  it("asks for nothing but a copy, and says the bill is other people's text", () => {
    expect(READER_PROMPT).toContain(UNTRUSTED_TEXT_RULE);
    expect(READER_PROMPT).toMatch(/Never add up, compare, estimate/);
    expect(READER_PROMPT).toMatch(/is_subtotal true/);
  });

  it("has no free-text field for an opinion, and closes every object", () => {
    const text = JSON.stringify(READER_SCHEMA);
    expect(text).not.toMatch(/"(summary|advice|recommend|comment|explanation|opinion)/i);
    const objects = text.match(/"type":"object"/g)?.length ?? 0;
    const closed = text.match(/"additionalProperties":false/g)?.length ?? 0;
    expect(closed).toBe(objects);
  });

  it("lists every property as required, so none can be left out", () => {
    const walk = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      const n = node as Record<string, unknown>;
      if (n.properties) {
        expect([...(n.required as string[])].sort()).toEqual(Object.keys(n.properties).sort());
      }
      Object.values(n).forEach(walk);
    };
    walk(READER_SCHEMA);
  });
});

describe("parseReaderAnswer", () => {
  it("reads a fixture's answer whole", () => {
    const { answer, raw } = loadFixture("cable-three-page");
    expect(answer.lines).toHaveLength((raw.lines as unknown[]).length);
    expect(answer.header.vendorName).toBe("Northline Business Internet");
    expect(answer.header.pageCount).toBe(3);
  });

  it.each([null, undefined, "text", 5, [], [{}]])("is null for %j", (raw) => {
    expect(parseReaderAnswer(raw)).toBeNull();
  });

  it("is not a bill unless it says so", () => {
    expect(parseReaderAnswer({})).toEqual({ isBill: false });
    expect(parseReaderAnswer({ is_bill: "true" })).toEqual({ isBill: false });
    expect(parseReaderAnswer({ is_bill: false, lines: [{}] })).toEqual({ isBill: false });
  });

  it("makes every wrong type the empty value", () => {
    const answer = parseReaderAnswer({
      is_bill: true,
      header: { vendor_name: 5, bill_date: { a: 1 }, page_count: "3" },
      lines: [{ page: "2", amount: 12.5, description: null, is_subtotal: "yes" }, "junk", null],
      services: [{ speed_down_mbps: 1.5, kind: 3 }],
      notes: "none",
    });
    expect(answer).toMatchObject({
      isBill: true,
      header: { vendorName: "", billDate: "", pageCount: -1 },
      lines: [{ page: -1, amount: "", description: "", isSubtotal: false }],
      services: [{ speedDownMbps: -1, kind: "" }],
      notes: [],
    });
    expect((answer as { lines: unknown[] }).lines).toHaveLength(1);
  });

  it("cuts long text and drops control characters", () => {
    const answer = parseReaderAnswer({
      is_bill: true,
      header: { vendor_name: `Acme${String.fromCharCode(0)}\n${"x".repeat(500)}` },
      lines: [],
      services: [],
      notes: [],
    });
    const name = answer?.isBill ? answer.header.vendorName : "";
    expect(name.length).toBeLessThanOrEqual(120);
    expect(name).not.toMatch(/[\u0000\n]/);
  });
});
