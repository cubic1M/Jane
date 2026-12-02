// Google's own services, as they head a card descriptor ("GOOGLE *YOUTUBE PREMIUM", "GOOGLE *GOOGLE
// ONE"). Google bills them itself and they end in their own consoles, not in Play: a charge headed by
// one is not read as billed through Google Play (src/lib/prefill/load/billed-via.ts). A Play charge is
// headed by the APP's own name ("GOOGLE *NETFLIX", "GOOGLE *CLOUDFLARE", "GOOGLE *FIBERY"), so the
// first word after the star is compared whole: with a store number's trailing digits taken off, it is
// Google's own only when it EQUALS one of these words, or when it STARTS WITH one of the two names
// below (a name that begins with either is Google's own product). A longer word that merely begins with
// "CLOUD" or "ADS" is an app.
export const GOOGLE_OWN_WORDS: readonly string[] = [
  "ONE",
  "FI",
  "NEST",
  "TV",
  "FITBIT",
  "PIXEL",
  "GSUITE",
  "WORKSPACE",
  "CLOUD",
  "ADS",
  "ADSENSE",
  "DOMAINS",
  "FIBER",
  "STORAGE",
  "FIREBASE",
];
export const GOOGLE_OWN_STARTS: readonly string[] = ["YOUTUBE", "GOOGLE"];
