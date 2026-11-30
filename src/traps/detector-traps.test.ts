import { describe, expect, it } from "vitest";

// src/lib/suggestions pulls the database client; nothing here touches it.
import { ADVICE_TOPICS } from "@/config/suggestions";
import { PERSON_IDS } from "@/config/people";
import { buildProfile } from "@/profile/build";
import { inputFor } from "@/profile/sample";
import { forRealAccount, forTheBeta } from "@/lib/suggestions";
import { DETECTORS, type Detector } from "@/detectors";
import { TAX_RULE_DETECTORS } from "@/detectors/tax-rules";
import {
  TRAP_MIN_FIRES,
  TRAP_MIN_SILENT,
  isTrapped,
  trapSetFor,
} from "./__fixtures__/detector-traps";
import { NO_TRAPS_YET, NO_TRAPS_YET_MAX } from "./__fixtures__/no-traps-yet";
import { SAMPLE_REACH } from "./__fixtures__/sample-reach";

// Gate 1 for the suggestion detectors: every detector a real beta person can get has traps, or is
// on the list that only shrinks.

const keyOf = (d: Detector) => `${d.capability}:${d.topic}`;
const isAdvice = (d: Detector) => (ADVICE_TOPICS as readonly string[]).includes(d.topic);
// What a real account is shown (src/lib/suggestions.ts detectForWork): advice false, then the two
// filters.
const shownTo = (d: Detector, data: Parameters<typeof buildProfile>[0]): boolean => {
  const s = d.detect({ profile: buildProfile(data), data, advice: false });
  return s !== null && forTheBeta([s]).length === 1 && forRealAccount(s);
};

// The rule engine's cards (src/detectors/tax-rules.ts) are one detector per rule and year, tried by
// the tax bench's cases (src/tax-bench), not by sample people.
const RULE_ENGINE = new Set<Detector>(TAX_RULE_DETECTORS);
const REAL = DETECTORS.filter((d) => !isAdvice(d) && !RULE_ENGINE.has(d));

describe("detector traps", () => {
  it("registers each detector once", () => {
    const keys = REAL.map(keyOf);
    expect(keys.length).toBe(new Set(keys).size);
  });

  it("pins what every detector a real person can get does for the sample people", () => {
    expect(Object.keys(SAMPLE_REACH).sort()).toEqual(REAL.map(keyOf).sort());
  });

  it("gives every detector a real person can get its traps, or lists it as not yet", () => {
    const missing = REAL.map(keyOf).filter((k) => !isTrapped(k) && !NO_TRAPS_YET.includes(k));
    expect(
      missing,
      `no traps: ${missing.join(", ")}. A detector needs at least ${TRAP_MIN_FIRES} people it fires for and ${TRAP_MIN_SILENT} it stays silent for (src/traps/__fixtures__/detector-traps.ts).`,
    ).toEqual([]);
    const done = NO_TRAPS_YET.filter((k) => isTrapped(k));
    expect(
      done,
      `trapped now, take off src/traps/__fixtures__/no-traps-yet.ts: ${done.join(", ")}`,
    ).toEqual([]);
    const unknown = NO_TRAPS_YET.filter((k) => !REAL.some((d) => keyOf(d) === k));
    expect(unknown, "on the list but not a detector a real person can get").toEqual([]);
  });

  it("pins who each detector fires for among the sample people, trapped or not", () => {
    const moved = REAL.flatMap((d) => {
      const now = PERSON_IDS.filter((id) => shownTo(d, inputFor(id)));
      const pinned = [...(SAMPLE_REACH[keyOf(d)] ?? [])];
      return now.join() === pinned.join()
        ? []
        : [`${keyOf(d)}: now ${now.join()}, pinned ${pinned.join()}`];
    });
    expect(moved, "edit src/traps/__fixtures__/sample-reach.ts").toEqual([]);
  });

  it("never lets the list of detectors without traps grow", () => {
    expect(NO_TRAPS_YET.length).toBe(NO_TRAPS_YET_MAX);
  });

  for (const d of REAL) {
    const key = keyOf(d);
    if (!isTrapped(key)) continue;
    const set = trapSetFor(key);
    describe(key, () => {
      for (const p of set.fires) {
        it(`fires for ${p.name} (${p.why})`, () => {
          expect(shownTo(d, p.data())).toBe(true);
        });
      }
      for (const p of set.silent) {
        it(`stays silent for ${p.name} (${p.why})`, () => {
          expect(shownTo(d, p.data())).toBe(false);
        });
      }
    });
  }
});
