import type { FactOrigin, TaxFactKey } from "@/config/tax-facts";
import type { Cited, ParamStatus } from "@/config/tax-params";
import type { TaxFact } from "@/planning/tax-engine/facts";

// Where a figure came from (tax roadmap 1.7, step T11): the facts it read, the cited parameters it
// used, the rules behind it, and the parts it is made of. Pure data, JSON-safe, so a stored finding
// can keep it and a replay can recompute from it.

export type FactRef = Readonly<{
  key: TaxFactKey;
  member: string;
  value: unknown;
  origin: FactOrigin | null;
  asOf: string | null;
  confidence: number;
}>;

export type ParamRef = Readonly<{
  // The group and field, for example "savers.agiLimit.single".
  path: string;
  year: number;
  value: unknown;
  source: string;
  where: string;
  status: ParamStatus;
}>;

// "agi", "credit.aotc", "refund" ...
export type FigureId = string;

export type Figure = Readonly<{
  id: FigureId;
  cents: number;
  // The arithmetic in words: "min(4,000 - 0, 2,000) + 25% x ...".
  formula: string;
  inputs: readonly FactRef[];
  params: readonly ParamRef[];
  ruleIds: readonly string[];
  parts: readonly Figure[];
  rounding: "cents" | "line" | "tax_table";
}>;

export const factRef = (f: TaxFact<unknown>): FactRef => ({
  key: f.key,
  member: f.member,
  value: f.value,
  origin: f.origin,
  asOf: f.asOf,
  confidence: f.confidence,
});

// A reference to one figure of a cited group, for a Figure's `params`.
export const paramRef = (
  path: string,
  year: number,
  value: unknown,
  group: Pick<Cited<unknown>, "source" | "where" | "status">,
): ParamRef => ({
  path,
  year,
  value,
  source: group.source,
  where: group.where,
  status: group.status,
});

// A figure with no parts: the common case for a rule's amount.
export const figureOf = (
  id: FigureId,
  cents: number,
  formula: string,
  more: Partial<Pick<Figure, "inputs" | "params" | "ruleIds" | "parts" | "rounding">> = {},
): Figure => ({
  id,
  cents,
  formula,
  inputs: [],
  params: [],
  ruleIds: [],
  parts: [],
  rounding: "cents",
  ...more,
});
