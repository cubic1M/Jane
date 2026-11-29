import {
  TAX_FACT_CONFIDENCE,
  type FactOrigin,
  type StoredFactStatus,
  type TaxFactKey,
} from "@/config/tax-facts";
import {
  mergeFacts,
  type Member,
  type StoredFact,
  type TaxHousehold,
} from "@/planning/tax-engine/facts";

// A household record built from plain seeds, for the bench and the tests (no database): the same
// merge rule as the loader (mergeFacts), so a rule sees what it would see for a real person. A fact
// that is not seeded is unknown.

export type FactSeed = Readonly<{
  key: TaxFactKey;
  value: unknown;
  member?: string;
  origin?: FactOrigin;
  status?: StoredFactStatus;
  confidence?: number;
  asOf?: string;
}>;

export type HouseholdSeed = Readonly<{
  taxYear: number;
  today?: string;
  facts?: readonly FactSeed[];
  members?: readonly Member[];
}>;

export function householdOf(seed: HouseholdSeed): TaxHousehold {
  const today = seed.today ?? `${seed.taxYear}-12-01`;
  const rows: StoredFact[] = (seed.facts ?? []).map((f, i) => {
    const origin = f.origin ?? "answer";
    const status = f.status ?? "known";
    return {
      key: f.key,
      memberKey: f.member ?? "self",
      value: { v: f.value },
      status,
      origin,
      sourceRef: null,
      confidence: f.confidence ?? TAX_FACT_CONFIDENCE[status === "inferred" ? "inferred" : origin],
      asOf: f.asOf ?? today,
      // A fixed order, never the clock.
      recordedAt: new Date(Date.UTC(2000, 0, 1, 0, 0, i)),
    };
  });
  return {
    userId: "bench",
    taxYear: seed.taxYear,
    today,
    facts: mergeFacts(rows),
    members: seed.members ?? [],
  };
}
