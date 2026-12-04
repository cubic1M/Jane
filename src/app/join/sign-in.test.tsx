import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const google = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/auth", () => ({
  get googleEnabled() {
    return google.enabled;
  },
}));
vi.mock("@/lib/auth-actions", () => ({ joinWithEmail: vi.fn(), joinWithGoogle: vi.fn() }));
vi.mock("@/components/auth-error", () => ({ AuthError: () => null }));

import { SignIn } from "./sign-in";
import { TermsLine } from "./terms-line";

const html = () => renderToStaticMarkup(<SignIn searchParams={Promise.resolve({})} />);

describe("signed out on /join", () => {
  it("asks for an email and nothing else: no invite, no Terms box, no beta line", () => {
    const page = html();
    expect(page.match(/<input(?![^>]*type="hidden")/g)).toHaveLength(1);
    expect(page).toContain('type="email"');
    expect(page.match(/<button/g)).toHaveLength(1);
    expect(page).not.toMatch(/invite|private beta|checkbox/i);
  });

  it("offers Google when it is set up", () => {
    google.enabled = true;
    expect(html()).toContain("Continue with Google");
    expect(html().match(/<button/g)).toHaveLength(2);
    google.enabled = false;
  });
});

describe("the Terms line under the boxes", () => {
  it("says ticking both agrees, with both pages linked", () => {
    const line = renderToStaticMarkup(<TermsLine />);
    expect(line.replace(/<[^>]+>/g, "")).toBe(
      "By ticking both boxes you also agree to the Terms and Privacy Policy.",
    );
    expect(line).toContain('href="/terms"');
    expect(line).toContain('href="/privacy"');
  });
});
