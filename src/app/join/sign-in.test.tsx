import { readFileSync } from "node:fs";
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
vi.mock("./google-font", () => ({ googleButtonFont: { className: "google-sans" } }));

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

describe("the Google button, as Google draws it", () => {
  const button = () => {
    google.enabled = true;
    const found = html().match(/<button[^>]*join-google.*?<\/button>/)?.[0] ?? "";
    google.enabled = false;
    return found;
  };

  it("is a submit button saying exactly Continue with Google, in Google's face", () => {
    expect(button()).toContain('type="submit"');
    expect(button()).toContain("google-sans");
    expect(button().replace(/<[^>]+>/g, "")).toBe("Continue with Google");
  });

  it("draws the four-colour G itself: nothing is loaded from anywhere", () => {
    for (const colour of ["#EA4335", "#4285F4", "#FBBC05", "#34A853"]) {
      expect(button()).toContain(`fill="${colour}"`);
    }
    expect(button()).not.toMatch(/<img|href=|src=|url\(/);
  });

  it("uses Google's colours for the light and the dark button, and Google's spacing", () => {
    const css = readFileSync(new URL("./google-button.css", import.meta.url), "utf8");
    const [light, dark] = css.split("@media (prefers-color-scheme: dark)");
    for (const colour of ["#ffffff", "#747775", "#1f1f1f"]) expect(light).toContain(colour);
    for (const colour of ["#131314", "#8e918f", "#e3e3e3"]) expect(dark).toContain(colour);
    for (const rule of [
      "padding: 0 12px;",
      "gap: 10px;",
      "font-size: 14px;",
      "line-height: 20px;",
      "height: 48px;",
    ]) {
      expect(css).toContain(rule);
    }
    // Square, like the button above it: no corner shape of its own.
    expect(css).not.toContain("border-radius:");
  });

  it("keeps a focus ring and a disabled look", () => {
    const css = readFileSync(new URL("./google-button.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.join-google:focus-visible \{\s*outline: 2px solid/);
    expect(css).toContain(".join-google:disabled");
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
