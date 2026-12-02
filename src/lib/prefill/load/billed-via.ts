import { APP_STORE_DESCRIPTORS } from "@/config/cancel-methods";
import { GOOGLE_OWN_STARTS, GOOGLE_OWN_WORDS } from "@/config/prefill/google-services";

// Whether a charge looks billed through Apple or Google Play, from its descriptor: a guess that the
// sheet hedges ("looks billed through Apple"). The descriptor is read here and goes no further: only
// the one word below leaves, never the text.
export type BilledVia = "apple" | "google" | "direct";

export function billedVia(descriptor: string | null): BilledVia {
  const text = (descriptor ?? "").toUpperCase();
  if (APP_STORE_DESCRIPTORS.apple.some((d) => text.includes(d))) return "apple";
  if (!APP_STORE_DESCRIPTORS.google.some((d) => text.includes(d))) return "direct";
  if (/GOOGLE\s*PLAY/.test(text)) return "google";
  // "GOOGLE *<name>": the first word after the star, without a store number's trailing digits
  // ("ADS1234567890" is "ADS"; "CLOUD 01A2B3" is "CLOUD"). Play when it is an app's name, not when it
  // is one of Google's own services (src/config/prefill/google-services.ts).
  const word = (/GOOGLE\s*\*\s*([A-Z0-9]+)/.exec(text)?.[1] ?? "").replace(/\d+$/, "");
  const own = GOOGLE_OWN_WORDS.includes(word) || GOOGLE_OWN_STARTS.some((s) => word.startsWith(s));
  return own ? "direct" : "google";
}
