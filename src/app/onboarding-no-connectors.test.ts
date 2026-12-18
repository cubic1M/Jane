import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Founder rule (11-19): signing up for Jane is one step plus one bank link. Opening an account with
// a partner, allowing an adapter or granting an AI happens only from the card or settings page that
// needs it (spec step 309: /settings/connections), never in sign-up or onboarding. Every file on the
// way in, from the landing page through sign-up, the first bank link, the scan, an invite and Try
// Jane, stays free of the permission core's code and its prompts. Reverses part of Lean cut 8
// (#2473) by the founders' decision of 2026-12-18, reworded for the account.

const ONBOARDING = [
  "src/app/page.tsx",
  "src/app/(auth)",
  "src/app/connect",
  "src/app/scanning",
  "src/app/join",
  "src/app/import/page.tsx",
  "src/app/try",
];

function files(path: string): string[] {
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory())
    return /\.(tsx?|mdx?)$/.test(path) && !/\.test\./.test(path) ? [path] : [];
  return readdirSync(path).flatMap((name) => files(join(path, name)));
}

const PROMPTS = [
  /@\/lib\/connectors/,
  /@\/config\/connectors/,
  /connect-tap/,
  /<ConnectTap\b/,
  /settings\/connections/,
  /\bconnectorIds?\b/,
  // Granting an AI, allowing an adapter, or planning a move.
  /\bgrant(Access|Consent)\b/,
  /\bplanAction\b/,
  /\ballowConnector\b/,
];

describe("sign-up and onboarding ask for no account permission", () => {
  const all = ONBOARDING.flatMap(files);

  it("covers the way in", () => {
    expect(all.length).toBeGreaterThan(5);
    expect(all).toContain("src/app/connect/page.tsx");
    expect(all.some((file) => file.startsWith("src/app/try/"))).toBe(true);
  });

  it.each(all)("%s offers no adapter and grants no AI", (file) => {
    const source = readFileSync(file, "utf8");
    for (const prompt of PROMPTS) expect(source, `${file} matches ${prompt}`).not.toMatch(prompt);
  });
});
