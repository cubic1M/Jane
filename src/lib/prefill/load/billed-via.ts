import { APP_STORE_DESCRIPTORS } from "@/config/cancel-methods";
import { GOOGLE_OWN_EXACT, GOOGLE_OWN_PREFIX } from "@/config/prefill/google-services";

// Whether a charge looks billed through Apple or Google Play, from its descriptor: a guess that the
// sheet hedges ("looks billed through Apple"). The descriptor is read here and goes no further: only
// the one word below leaves, never the text.
export type BilledVia = "apple" | "google" | "direct";

export function billedVia(descriptor: string | null): BilledVia {
  const text = (descriptor ?? "").toUpperCase();
  if (APP_STORE_DESCRIPTORS.apple.some((d) => text.includes(d))) return "apple";
  if (!APP_STORE_DESCRIPTORS.google.some((d) => text.includes(d))) return "direct";
  if (/GOOGLE\s*PLAY/.test(text)) return "google";
  // "GOOGLE *<name>": Play when the name is an app's, not when it is one of Google's own services.
  const name = /GOOGLE\s*\*\s*([A-Z0-9]+)/.exec(text)?.[1] ?? "";
  const own =
    GOOGLE_OWN_EXACT.includes(name) || GOOGLE_OWN_PREFIX.some((word) => name.startsWith(word));
  return own ? "direct" : "google";
}
