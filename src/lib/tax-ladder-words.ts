import { formatWholeDollars } from "@/lib/money";

// What the ladder says about the result, in its own small file: the taps on the page (a client
// component) read it, and must not pull the tax figures in with it.

// What a correction is compared by, before and after.
export type Snapshot = { totalTaxCents: number; refundCents: number; withholdingKnown: boolean };

// The result as a few words: "about $664 back", "about $1,200 owed", or the tax alone when what was
// withheld can't be seen.
export const resultWords = (s: Snapshot): string =>
  !s.withholdingKnown
    ? s.totalTaxCents < 0
      ? // Credits that are paid out with no tax owed: money back, not a negative tax.
        `about ${formatWholeDollars(-s.totalTaxCents)} back`
      : `about ${formatWholeDollars(s.totalTaxCents)} of tax`
    : s.refundCents >= 0
      ? `about ${formatWholeDollars(s.refundCents)} back`
      : `about ${formatWholeDollars(-s.refundCents)} owed`;
