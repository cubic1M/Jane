// Two checks for a changed pattern, on real names, so a change cannot lose a true card or add a
// false one without a test saying so (lessons of #2479 and #2487).
//
// Narrowing check: every name the OLD pattern caught must still be caught, unless it is on an
// explicit list with a reason. Widening check: every name the OLD pattern did NOT catch and the new
// one does must be on an explicit must-fire list with a reason.
export type Matcher = RegExp | ((name: string) => boolean);

const hit = (m: Matcher, s: string): boolean => {
  if (typeof m === "function") return m(s);
  m.lastIndex = 0;
  return m.test(s);
};

export function narrowingLosses(
  oldPattern: Matcher,
  newPattern: Matcher,
  names: readonly string[],
  allowedLoss: Readonly<Record<string, string>> = {},
): string[] {
  return names.filter((n) => hit(oldPattern, n) && !hit(newPattern, n) && !allowedLoss[n]);
}

export function wideningGains(
  oldPattern: Matcher,
  newPattern: Matcher,
  names: readonly string[],
  mustFire: Readonly<Record<string, string>> = {},
): string[] {
  return names.filter((n) => !hit(oldPattern, n) && hit(newPattern, n) && !mustFire[n]);
}
