import { describe, expect, it } from "vitest";
import { CANCEL_METHODS } from "@/config/cancel-methods";
import { MERCHANT_SEED } from "@/config/merchant-seed";
import { findInDirectory, normalizeAlias } from "@/data-sources/merchant-directory";
import { directoryRowIsCompany } from "@/lib/prefill/load/merchant";

// A directory row's cancel page reaches a sheet only when the row IS the charge's company by the whole-
// name rule (cancelMethodOf's), not through the directory's loose match (a name inside a name). The
// differential: every name Jane holds for a company (the steps file and the directory seed), old
// answer (the loose row's link) against new.
const rows = [
  ...MERCHANT_SEED.map((m) => ({
    key: m.key,
    aliases: m.aliases,
    name: m.name,
    category: null,
    cancelUrl: m.cancelUrl as string | null,
  })),
  // The row the team added in production, which the walk (12-01) found on a YouTube TV sheet.
  {
    key: "youtube premium",
    aliases: ["youtube"],
    name: "YouTube Premium",
    category: null,
    cancelUrl: "https://www.youtube.com/paid_memberships",
  },
];

// Names a charge might carry: every name the lists hold, plus other products of the same companies.
const names = [
  ...new Set([
    ...CANCEL_METHODS.flatMap((m) => m.aliases),
    ...MERCHANT_SEED.flatMap((m) => [m.key, m.name.toLowerCase(), ...m.aliases]),
    "youtube tv",
    "youtube music",
    "netflix games",
    "spotify ads",
    "hulu live tv",
    "disney cruise",
    "amazon prime video",
    "adobe stock",
  ]),
];

const urlOf = (key: string | undefined) => rows.find((r) => r.key === key)?.cancelUrl ?? null;
const loose = (name: string) => findInDirectory(normalizeAlias(name) ?? "", rows);
const whole = (name: string) => {
  const row = loose(name);
  return row && directoryRowIsCompany(normalizeAlias(name) ?? "", row) ? row : null;
};

describe("a directory link and the whole-name rule", () => {
  it("a company's own names that reached its row before still reach it", () => {
    for (const m of MERCHANT_SEED) {
      for (const name of [m.key, m.name]) {
        if (loose(name)?.key === m.key) expect(whole(name)?.key, name).toBe(m.key);
      }
    }
  });

  it("differs from the loose match on exactly these names, each deliberate", () => {
    const differences = names
      .flatMap((name) => {
        const was = urlOf(loose(name)?.key);
        const is = urlOf(whole(name)?.key);
        return was === is ? [] : [`${name} | ${was} | ${is}`];
      })
      .sort();
    expect(differences).toEqual(
      [
        // Another product than the row's: its page would be the wrong one.
        "youtube tv | https://www.youtube.com/paid_memberships | null",
        "amazon prime video | https://www.amazon.com/mc | null",
        "prime video | https://www.amazon.com/mc | null",
        // Billed by an app store or an abbreviation the steps file does not hold for that row: no page, the
        // usual steps (or the store's own, for an app-store charge) show instead.
        "apple tv | https://apps.apple.com/account/subscriptions | null",
        "itunes | https://apps.apple.com/account/subscriptions | null",
        "itunes com | https://apps.apple.com/account/subscriptions | null",
        "google play store | https://play.google.com/store/account/subscriptions | null",
        "nflx | https://www.netflix.com/cancelplan | null",
      ].sort(),
    );
  });
});
