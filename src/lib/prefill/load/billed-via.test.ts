import { describe, expect, it } from "vitest";
import { billedVia } from "@/lib/prefill/load/billed-via";

describe("billedVia", () => {
  it.each([
    ["APPLE.COM/BILL 866-712-7753 CA", "apple"],
    ["ITUNES.COM/BILL", "apple"],
    // An app on Google Play: headed by the app's own name.
    ["Google *Netflix", "google"],
    ["GOOGLE *ONEPASSWORD", "google"],
    ["GOOGLE *FITNESSAPP", "google"],
    ["GOOGLE *NESTLE RECIPES", "google"],
    ["GOOGLE PLAY STORE", "google"],
    ["NETFLIX.COM", "direct"],
    ["", "direct"],
  ])("%s reads as %s", (descriptor, expected) => {
    expect(billedVia(descriptor)).toBe(expected);
  });

  // Wrong the other way: billed by Google itself, ended in the service's own console, not in Play.
  it.each([
    "GOOGLE *GSUITE_example.com",
    "Google *Cloud 4021",
    "GOOGLE *CLOUDFLARE",
    "GOOGLE *DOMAINS",
    "GOOGLE *ADS1234567890",
    "GOOGLE *ADSENSE",
    "GOOGLE *YOUTUBE PREMIUM",
    "GOOGLE *YOUTUBETV",
    "Google *YouTube Music",
    "GOOGLE *GOOGLE ONE",
    "GOOGLE *Google Storage",
    "GOOGLE *NEST AWARE",
    "GOOGLE *FI WIRELESS",
    "GOOGLE *FITBIT PREMIUM",
    "GOOGLE *FIBER",
    "GOOGLE *WORKSPACE",
    "GOOGLE *PIXEL CARE",
    "GOOGLE *TV",
  ])("%s is billed by Google itself, not through Play", (descriptor) => {
    expect(billedVia(descriptor)).toBe("direct");
  });

  it("is direct when there is no descriptor", () => {
    expect(billedVia(null)).toBe("direct");
  });

  it("gives back one word, never the descriptor", () => {
    expect(["apple", "google", "direct"]).toContain(billedVia("APPLE.COM/BILL private words"));
  });
});
