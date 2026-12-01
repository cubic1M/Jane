// Google's own services, as they head a card descriptor ("GOOGLE *YOUTUBE PREMIUM", "GOOGLE *GOOGLE
// ONE"). Google bills them itself and they end in their own consoles, not in Play: a charge headed by
// one is not read as billed through Google Play (src/lib/prefill/load/billed-via.ts). A Play charge
// is headed by the app's own name ("GOOGLE *NETFLIX"). The first word after the star is compared:
// a short word must be that word exactly (a prefix would catch "ONEPASSWORD"), a long one by its start
// ("CLOUDFLARE", "ADSENSE" and "ADS1234567890" all start a Google ads or cloud word).
export const GOOGLE_OWN_EXACT: readonly string[] = ["ONE", "FI", "NEST", "TV", "FITBIT", "PIXEL"];
export const GOOGLE_OWN_PREFIX: readonly string[] = [
  "GOOGLE",
  "YOUTUBE",
  "GSUITE",
  "WORKSPACE",
  "CLOUD",
  "ADS",
  "DOMAINS",
  "FIBER",
  "STORAGE",
  "FIREBASE",
];
