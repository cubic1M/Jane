import { describe, expect, it } from "vitest";
import { cleanText, squash } from "./text";

describe("cleanText", () => {
  it("keeps one plain line, cut to the limit", () => {
    expect(cleanText("  Internet \n 300\tMbps  ", 50)).toBe("Internet 300 Mbps");
    expect(cleanText("x".repeat(500), 20)).toHaveLength(20);
  });

  it("drops control, line-break and invisible characters", () => {
    const text = `a${String.fromCharCode(0)}b${String.fromCharCode(0x202e)}c${String.fromCharCode(0x2028)}d${String.fromCharCode(0x200b)}e`;
    expect(cleanText(text, 50)).toBe("a b c d e");
  });

  it("is empty for anything that is not text", () => {
    expect(cleanText(12, 10)).toBe("");
    expect(cleanText(null, 10)).toBe("");
    expect(cleanText({ a: 1 }, 10)).toBe("");
  });
});

describe("squash", () => {
  it("ignores case, spacing, punctuation, curly quotes, dashes and soft hyphens", () => {
    const soft = String.fromCharCode(0xad);
    expect(squash("Regulatory  Cost-Recovery")).toBe(squash("regulatory cost recovery"));
    expect(squash(`Regu${soft}latory`)).toBe("regulatory");
    expect(squash("AT&T’s “fee”")).toBe(squash("att's fee"));
  });

  it("keeps different words different", () => {
    expect(squash("State 911 fee")).not.toBe(squash("State 988 fee"));
  });
});
