// Business miles are kept for each tax year (walk fault 1, Nov 28: a mileage entry made in January
// replaced the miles of the year before). A tax profile holds them twice:
//  - businessMilesByYear, { "2026": 1200, "2027": 10 }, one number for each year;
//  - the older pair businessMiles + businessMilesYear, the latest entry, still written so the code
//    that ran before the column (and a rollback) finds it (docs/migrations.md, expand then contract).
// While both versions of the code run, an old instance can only change the old pair, so for the year
// the old pair holds it is the one read; every other year is read from the object. An old row has
// only the old pair: it reads as the year it was entered for.
// The limit: code from before the column writes only the old pair, so if one such instance wrote a
// year's miles and then another year's while the object still held an earlier number for the first,
// that first number would be lost. That needs the old code to run past a change of year after this
// one is deployed: the old code is gone well before January (the deploy and the first entry of the
// new year are weeks apart), and nothing else writes the old pair on its own.

export const MILES_SELECT = {
  businessMiles: true,
  businessMilesYear: true,
  businessMilesByYear: true,
} as const;

export type MilesRecord = {
  businessMiles: number | null;
  businessMilesYear: number | null;
  businessMilesByYear?: unknown;
};

const wholeMiles = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0;

// The object's miles for each year, ignoring anything that is not a year or a whole number of miles.
export function milesByYear(profile: MilesRecord | null | undefined): Record<string, number> {
  const raw = profile?.businessMilesByYear;
  const kept: Record<string, number> = {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return kept;
  for (const [year, miles] of Object.entries(raw)) {
    if (/^\d{4}$/.test(year) && wholeMiles(miles)) kept[year] = miles;
  }
  return kept;
}

// The miles driven in a tax year; 0 when none were entered for it.
export function milesIn(profile: MilesRecord | null | undefined, year: number): number {
  if (!profile) return 0;
  if (profile.businessMilesYear === year) return profile.businessMiles ?? 0;
  return milesByYear(profile)[String(year)] ?? 0;
}

// What to write when a year's miles become `miles`: the object with that year set (every other
// year as it is, an old row's pair carried in first) and the old pair as the latest entry.
export function milesWritten(profile: MilesRecord | null | undefined, year: number, miles: number) {
  const byYear = milesByYear(profile);
  if (profile?.businessMilesYear != null && profile.businessMiles != null) {
    byYear[String(profile.businessMilesYear)] = profile.businessMiles;
  }
  byYear[String(year)] = miles;
  return { businessMiles: miles, businessMilesYear: year, businessMilesByYear: byYear };
}
