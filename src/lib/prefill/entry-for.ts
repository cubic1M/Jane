import { entryForFinding } from "@/config/prefill";
import type { FindingType } from "@/generated/prisma/client";
import type { Entry } from "@/lib/prefill/types";

// The entry a card leads to, or null (the old do-it-yourself kit stays). Whether the sheet is on for
// this person is a separate question (src/config/prefill-flags.ts, answered by sheetForPage).
export const entryFor = (card: { findingType: FindingType }): Entry | null =>
  entryForFinding(card.findingType);
