import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RECORD_FACT_KEYS, RECORD_FACT_LABELS, RECORD_ORIGIN_WORDS } from "@/config/record-facts";

// Who may write the record, and how it reads on the page. A text scan like forget-doors.test.ts:
// a guard against accident, not a barrier.

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

// Every file that saves a fact to the record, and why. A new writer is a new line here, read by a
// reviewer. contact.full_name and contact.email are written ONLY by the explicit "my name" and "my
// email for letters" edit on What Jane knows.
const WRITERS: Record<string, string> = {
  "src/lib/record/store.ts": "the store itself",
  "src/app/settings/memory/record-actions.ts":
    "the explicit 'my name' and 'my email for letters' edit on What Jane knows",
  "src/lib/prefill/answer.ts":
    "one answer to a blank on a fill sheet: the key is the blank's own (the entry's `writes`), the subject is derived from the person's own finding, never from the client",
};

describe("who writes the record", () => {
  it("only the listed files call writeRecordFact", () => {
    const callers = sources("src")
      .filter((file) => /\bwriteRecordFact\s*\(/.test(readFileSync(file, "utf8")))
      .sort();
    expect(callers).toEqual(Object.keys(WRITERS).sort());
  });

  it("the two contact keys are named only by the registry, the one edit that writes them, the page that lists them and the prefill entries that read them", () => {
    const named = sources("src")
      .filter((file) => /["']contact\.(full_name|email)["']/.test(readFileSync(file, "utf8")))
      .sort();
    expect(named).toEqual(
      [
        "src/app/settings/memory/record-actions.ts",
        "src/config/record-facts.ts",
        // The page lists them under their own names.
        "src/app/settings/memory/record-section.tsx",
        // Prefill entries READ them to fill a blank (src/config/prefill/, and the made-up people the
        // tests fill them with); only writeRecordFact writes, and the test above names its callers.
        "src/config/prefill/cancel-subscription-email.ts",
        "src/config/prefill/fee-refund-request.ts",
        "src/config/prefill/fight-price-increase.ts",
        "src/config/prefill/request-refund.ts",
        "src/lib/prefill/__fixtures__/people.ts",
      ].sort(),
    );
  });
});

describe("how the record reads on What Jane knows", () => {
  it("every key has a plain label, and no label or source word gives advice or says what to do", () => {
    expect(Object.keys(RECORD_FACT_LABELS).sort()).toEqual([...RECORD_FACT_KEYS].sort());
    const words = [
      ...Object.values(RECORD_FACT_LABELS),
      ...(["name", "email"] as const).flatMap((type) =>
        (["told", "account"] as const).map((origin) => RECORD_ORIGIN_WORDS[origin](type)),
      ),
    ];
    for (const text of words) {
      expect(text).not.toMatch(/\b(should|must|need|cancel|file|claim|switch|move)\b/i);
    }
  });
});
