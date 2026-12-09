import { VENDORS, type Vendor } from "@/config/bills";
import { squash } from "./text";

// The vendor a bill's own name stands for, or null. The name is cut down to letters and digits;
// an alias must equal it, or be a whole word of it ("AT&T Mobility LLC" → att, attmobility).
// The longest alias wins a tie.
export function resolveVendor(nameOnBill: string): Vendor | null {
  const whole = squash(nameOnBill);
  if (!whole) return null;
  const words = nameOnBill
    .split(/[^\p{L}\p{N}&]+/u)
    .map(squash)
    .filter(Boolean);
  const phrases = new Set<string>([whole]);
  for (let i = 0; i < words.length; i++) {
    let joined = "";
    for (let j = i; j < Math.min(words.length, i + 4); j++) {
      joined += words[j];
      phrases.add(joined);
    }
  }
  let best: { vendor: Vendor; length: number } | null = null;
  for (const vendor of VENDORS) {
    for (const alias of vendor.aliases) {
      if (phrases.has(alias) && (!best || alias.length > best.length)) {
        best = { vendor, length: alias.length };
      }
    }
  }
  return best?.vendor ?? null;
}
