// "Narrowing check": when a pattern is narrowed to stop a false card, every real name the old
// pattern caught must still be caught, unless the name is on an explicit list with a reason.
// Lesson of #2479 (real collection agencies and public bodies went silent) and #2482.
export function narrowingLosses(
  oldPattern: RegExp,
  newPattern: RegExp,
  names: readonly string[],
  allowedLoss: Readonly<Record<string, string>> = {},
): string[] {
  const hit = (re: RegExp, s: string) => {
    re.lastIndex = 0;
    return re.test(s);
  };
  return names.filter((n) => hit(oldPattern, n) && !hit(newPattern, n) && !allowedLoss[n]);
}
