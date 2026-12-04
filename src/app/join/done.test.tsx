import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth-actions", () => ({ joinWithAnotherEmail: vi.fn() }));

import { Done } from "./done";

const html = renderToStaticMarkup(
  <Done phone="+16505550123" email="sam@example.test" ready onChange={() => {}} />,
);
// What the beta's activity log may read: everything outside data-private (src/lib/activity).
const recordable = html.replace(/<span data-private[^>]*>.*?<\/span>/g, "");

describe("the end screen", () => {
  it("shows the number on record and who is signed in", () => {
    expect(html).toContain("(650) 555-0123");
    expect(html).toContain("sam@example.test");
  });

  it("keeps both out of reach of the activity log", () => {
    expect(recordable).not.toContain("0123");
    expect(recordable).not.toContain("sam@example.test");
  });

  it("offers another number and another account", () => {
    expect(html.replace(/<[^>]+>/g, "")).toContain("Change number");
    expect(html).toContain("Not you?");
    expect(html).toContain("Use a different email");
  });

  it("waits for the page's script before the number can be changed", () => {
    const early = renderToStaticMarkup(
      <Done phone="+16505550123" email="sam@example.test" ready={false} onChange={() => {}} />,
    );
    expect(early).toMatch(/<button type="button" disabled=""/);
  });
});
