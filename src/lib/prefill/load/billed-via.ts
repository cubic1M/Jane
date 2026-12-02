import { APP_STORE_DESCRIPTORS, NOT_GOOGLE_PLAY } from "@/config/cancel-methods";

// Whether a charge looks billed through Apple or Google Play, from its descriptor: a guess that the
// sheet hedges ("looks billed through Apple"). The descriptor is read here and goes no further: only
// the one word below leaves, never the text.
export type BilledVia = "apple" | "google" | "direct";

export function billedVia(descriptor: string | null): BilledVia {
  const text = (descriptor ?? "").toUpperCase();
  if (APP_STORE_DESCRIPTORS.apple.some((d) => text.includes(d))) return "apple";
  const google = APP_STORE_DESCRIPTORS.google.some((d) => text.includes(d));
  // Google's own services (Workspace, Cloud, Ads, Domains, Fiber) are not Play.
  // (A descriptor runs the words together: "GOOGLE *GSUITE_example.com", "GOOGLE *ADS1234567890";
  // letters after the word make it another word, digits and symbols do not.)
  const notPlay = NOT_GOOGLE_PLAY.some((w) => new RegExp(`(?<![A-Z0-9])${w}(?![A-Z])`).test(text));
  return google && !notPlay ? "google" : "direct";
}
