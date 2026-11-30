import { describe, expect, it } from "vitest";
import { FindingType } from "@/generated/prisma/client";
import { detect } from "@/detection/detect";
import { FINDING_TRAPS } from "./__fixtures__/finding-traps";

// Gate 1 for the Finding cards: every type has made-up people it must fire for (at least two) and
// near-misses it must stay silent for (at least three), and they do.

const TYPES = Object.values(FindingType) as FindingType[];

describe("finding traps", () => {
  it("has a trap set for every finding type, and none for a type that does not exist", () => {
    expect(Object.keys(FINDING_TRAPS).sort()).toEqual([...TYPES].sort());
  });

  for (const type of TYPES) {
    const set = FINDING_TRAPS[type];
    describe(type, () => {
      it("has at least two people it fires for and three it stays silent for", () => {
        expect(set.fires.length).toBeGreaterThanOrEqual(2);
        expect(set.silent.length).toBeGreaterThanOrEqual(3);
      });
      for (const t of set.fires) {
        it(`fires for: ${t.name} (${t.why})`, () => {
          expect(detect(t.data).map((c) => c.type)).toContain(type);
        });
      }
      for (const t of set.silent) {
        it(`stays silent for: ${t.name} (${t.why})`, () => {
          const hit = detect(t.data).filter((c) => c.type === type);
          expect(hit.map((c) => c.title)).toEqual([]);
        });
      }
    });
  }
});
