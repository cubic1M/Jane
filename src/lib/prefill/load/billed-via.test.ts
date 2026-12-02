import { describe, expect, it } from "vitest";
import { APP_STORE_DESCRIPTORS, NOT_GOOGLE_PLAY } from "@/config/cancel-methods";
import { billedVia } from "@/lib/prefill/load/billed-via";

// A Play charge is headed by the APP's name; Google's own services head their own.
const PLAY = [
  "Google *Netflix",
  "GOOGLE *CLOUDFLARE",
  "GOOGLE *CLOUDCONVERT",
  "GOOGLE *FIBERY",
  "GOOGLE *ONEPASSWORD",
  "GOOGLE *FITBOD",
  "GOOGLE *TVTIME",
  "GOOGLE *NETFLIX",
  "GOOGLE *ADSTERRA",
  "GOOGLE *STORAGEXYZ",
  "GOOGLE *DOMAINSXYZ",
  "GOOGLE *ADSXYZ",
  "GOOGLE *FITNESSAPP",
  "GOOGLE *NESTLE RECIPES",
  "GOOGLE PLAY STORE",
  "GOOGLE PLAY Spotify",
  "GOOGLE PLAY YOUTUBE PREMIUM",
];
const OWN = [
  "GOOGLE *ADS1234567890",
  "GOOGLE *GSUITE_example.com",
  "GOOGLE *CLOUD 01A2B3",
  "Google *Cloud 4021",
  "GOOGLE *YOUTUBEPREMIUM",
  "GOOGLE *YouTube TV",
  "Google *YouTube Music",
  "GOOGLE *GOOGLE ONE",
  "GOOGLE *GOOGLEONE",
  "GOOGLE *FI",
  "GOOGLE *NEST",
  "GOOGLE *NEST AWARE",
  "GOOGLE *DOMAINS",
  "GOOGLE *ADSENSE",
  "GOOGLE *FIBER",
  "GOOGLE *WORKSPACE",
  "GOOGLE *STORAGE",
  "GOOGLE *FIREBASE",
  "GOOGLE *FITBIT",
  "GOOGLE *PIXEL",
  "GOOGLE *TV",
];
const APPLE = ["APPLE.COM/BILL 866-712-7753 CA", "ITUNES.COM/BILL", "Apple.com/Bill"];
const DIRECT = ["NETFLIX.COM", "", "SPOTIFY USA", "GOOGLE FIBER INC"];

describe("billedVia", () => {
  it.each(APPLE)("%s looks billed through Apple", (descriptor) => {
    expect(billedVia(descriptor)).toBe("apple");
  });

  it.each(PLAY)("%s is an app billed through Google Play", (descriptor) => {
    expect(billedVia(descriptor)).toBe("google");
  });

  // Billed by Google itself, ended in the service's own console, not in Play.
  it.each(OWN)("%s is Google's own service, not Play", (descriptor) => {
    expect(billedVia(descriptor)).toBe("direct");
  });

  it.each(DIRECT)("%s is not an app-store charge", (descriptor) => {
    expect(billedVia(descriptor)).toBe("direct");
  });

  it("is direct when there is no descriptor", () => {
    expect(billedVia(null)).toBe("direct");
  });

  it("gives back one word, never the descriptor", () => {
    expect(["apple", "google", "direct"]).toContain(billedVia("APPLE.COM/BILL private words"));
  });
});

// The differential against main's billedVia (the (?![A-Z]) word rule over the whole descriptor).
const before = (descriptor: string): string => {
  const text = descriptor.toUpperCase();
  if (APP_STORE_DESCRIPTORS.apple.some((d) => text.includes(d))) return "apple";
  const google = APP_STORE_DESCRIPTORS.google.some((d) => text.includes(d));
  const notPlay = NOT_GOOGLE_PLAY.some((w) => new RegExp(`(?<![A-Z0-9])${w}(?![A-Z])`).test(text));
  return google && !notPlay ? "google" : "direct";
};

describe("billedVia against main's rule, over every fixture descriptor above", () => {
  const all = [...new Set([...APPLE, ...PLAY, ...OWN, ...DIRECT])];
  const differences = all
    .flatMap((d) => (before(d) === billedVia(d) ? [] : [`${d} | ${before(d)} | ${billedVia(d)}`]))
    .sort();

  it("differs on exactly these descriptors, each deliberate", () => {
    expect(differences).toEqual(
      [
        // Google's own services that main read as Play: Play's steps for a charge Play does not hold.
        "GOOGLE *YOUTUBEPREMIUM | google | direct",
        "GOOGLE *YouTube TV | google | direct",
        "Google *YouTube Music | google | direct",
        "GOOGLE *GOOGLE ONE | google | direct",
        "GOOGLE *GOOGLEONE | google | direct",
        "GOOGLE *FI | google | direct",
        "GOOGLE *NEST | google | direct",
        "GOOGLE *NEST AWARE | google | direct",
        "GOOGLE *ONE | google | direct",
        "GOOGLE *STORAGE | google | direct",
        "GOOGLE *FIREBASE | google | direct",
        "GOOGLE *FITBIT | google | direct",
        "GOOGLE *PIXEL | google | direct",
        "GOOGLE *TV | google | direct",
        "GOOGLE *ADSENSE | google | direct",
      ]
        .filter((row) => all.includes(row.split(" | ")[0]))
        .sort(),
    );
  });

  it("never reads a Play app as direct, or a Play app named like a Google service as Google's own", () => {
    for (const descriptor of PLAY) expect(billedVia(descriptor), descriptor).toBe("google");
  });
});
