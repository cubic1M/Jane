// The names of the practice vendors, and nothing else about them: Jane's side may know who is on the
// list (it is on the owner's form) but never what a desk will do.

export const DESK_IDS = [
  "harbor",
  "summit",
  "lakeline",
  "cornerstone",
  "pioneer",
  "northgate",
] as const;

export type DeskId = (typeof DESK_IDS)[number];

export const isDeskId = (value: unknown): value is DeskId =>
  typeof value === "string" && (DESK_IDS as readonly string[]).includes(value);

// What the vendor knows about the account, from the bill the case was made from.
export type DeskContext = {
  // Makes the run replay the same: the case's own id.
  seed: string;
  currentCents: number;
  priceBeforeCents: number | null;
  paperFeeCents: number | null;
  accountLast4: string | null;
  serviceAddress: string | null;
};
