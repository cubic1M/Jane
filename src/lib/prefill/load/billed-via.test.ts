import { describe, expect, it } from "vitest";
import { billedVia } from "@/lib/prefill/load/billed-via";

describe("billedVia", () => {
  it.each([
    ["APPLE.COM/BILL 866-712-7753 CA", "apple"],
    ["ITUNES.COM/BILL", "apple"],
    ["Google *Netflix", "google"],
    ["GOOGLE PLAY STORE", "google"],
    // Google's own services are not Play.
    ["GOOGLE *GSUITE_example.com", "direct"],
    ["Google *Cloud 4021", "direct"],
    ["GOOGLE *DOMAINS", "direct"],
    ["GOOGLE *ADS1234567890", "direct"],
    // Another word that only begins with a service's.
    ["GOOGLE *ADSENSE", "google"],
    ["NETFLIX.COM", "direct"],
    ["", "direct"],
  ])("%s reads as %s", (descriptor, expected) => {
    expect(billedVia(descriptor)).toBe(expected);
  });

  it("is direct when there is no descriptor", () => {
    expect(billedVia(null)).toBe("direct");
  });

  it("gives back one word, never the descriptor", () => {
    expect(["apple", "google", "direct"]).toContain(billedVia("APPLE.COM/BILL private words"));
  });
});
