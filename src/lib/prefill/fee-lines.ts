import { MAX_FEE_LINES } from "@/config/prefill/limits";
import type { Context, FeeLine } from "@/lib/prefill/types";

// The fee paths of a sheet (src/lib/prefill/paths.ts) from a bank account's fee rows: the most recent
// MAX_FEE_LINES, shown oldest first, with the total of the lines SHOWN (so the message's total always
// equals its lines) and, when some were left out, "the 12 most recent of 14". Pure; the loader will
// call it with the rows of one finding. Money is integer cents.
export function feeContext(rows: readonly FeeLine[], cap = MAX_FEE_LINES): Context {
  const newest = [...rows].sort((a, b) => b.date.localeCompare(a.date)).slice(0, cap);
  const shown = newest.sort((a, b) => a.date.localeCompare(b.date));
  const total = shown.reduce((sum, line) => sum + line.cents, 0);
  return {
    "fees.lines": { value: shown, source: "bank" },
    "fees.total": { value: total, source: "bank" },
    "fees.shown": { value: shown.length, source: "bank" },
    "fees.count": { value: rows.length, source: "bank" },
    ...(rows.length > shown.length
      ? {
          "fees.capNote": {
            // "on this account": the card's caption counts every account's fees.
            value: `the ${shown.length} most recent of ${rows.length} on this account`,
            source: "bank" as const,
          },
        }
      : {}),
  };
}
