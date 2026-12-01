import { describe, expect, it } from "vitest";
import { investingPageLinks } from "./page-links";

// Gate A, the dead-end crawl (11-15): the Investing page never links a page that only says it is
// unavailable. The practice portfolio page is gone (lean cut, 2026-11-30).
describe("the Investing page's links", () => {
  it("link no practice portfolio page", () => {
    expect(investingPageLinks().every((l) => !l.href.startsWith("/investments/practice"))).toBe(
      true,
    );
  });
});
