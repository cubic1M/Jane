import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Forget means gone, in every table, whichever door the person goes through. A told answer lives in
// jane_preferences / user_facts, in a copy in another table (src/lib/told-mirrors.ts) and in the
// household's tax record (src/lib/tax-facts/); the one place a told preference is deleted
// (deletePreference) and the two memory functions that delete facts (forgetFact, forgetEverything)
// clean all of those. This lists every file that deletes from the two tables, with how many deletes
// and why it is not a person taking a told answer back. A new delete outside the list is a failing
// test: send it through deletePreference (or forgetFact), or list it here with its reason.
const KNOWN: Record<string, { deletes: number; why: string }> = {
  "lib/jane-agent/preferences.ts": {
    deletes: 2,
    why: "deletePreference, the shared door: also clears the tax record (forgetToldRecord)",
  },
  "lib/memory/facts.ts": {
    deletes: 6,
    why: "forgetFact and forgetEverything (both call forgetToldRecord); the tombstone swap in recordFact; forgetFactsFrom (no caller)",
  },
  "lib/evidence/orphans.ts": {
    deletes: 3,
    why: "removing an upload or a bank: facts from a detector or an upload, and the saved primer, never a told answer",
  },
  "lib/debt-plan.ts": { deletes: 1, why: "a 'never' preference (stop suggesting), not a fact" },
  "lib/suggestion-take-back.ts": {
    deletes: 1,
    why: "the habit row a 'no' made, not a told profile fact",
  },
  "lib/import/separate.ts": { deletes: 1, why: "the keep-this-upload-separate preference" },
};

const DELETE = /\b(?:janePreferences?|userFacts?)\s*\.\s*(?:delete|deleteMany)\s*\(/g;
const SRC = join(process.cwd(), "src");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "generated" ? [] : sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const functionBody = (text: string, name: string) => {
  const start = text.indexOf(`export async function ${name}(`);
  expect(start).toBeGreaterThan(-1);
  const next = text.indexOf("\nexport ", start + 10);
  return text.slice(start, next === -1 ? undefined : next);
};

describe("every delete of what a person told Jane clears the tax record too", () => {
  it("only the listed files delete from jane_preferences or user_facts", () => {
    const found: Record<string, number> = {};
    for (const file of sources(SRC)) {
      const count = (readFileSync(file, "utf8").match(DELETE) ?? []).length;
      if (count > 0) found[relative(SRC, file)] = count;
    }
    const known = Object.fromEntries(Object.entries(KNOWN).map(([f, k]) => [f, k.deletes]));
    expect(found).toEqual(known);
  });

  it("deletePreference clears the household record itself", () => {
    const text = readFileSync(join(SRC, "lib/jane-agent/preferences.ts"), "utf8");
    expect(functionBody(text, "deletePreference")).toContain("forgetToldRecord(");
  });

  // What the rule engine found holds the told facts it read (tax_findings.trace), so forgetting a
  // told fact deletes every finding too (tax roadmap T12). Every table that keeps a told fact's value
  // is cleared here; a new one is added to this list and to forgetToldRecord.
  it("forgetToldRecord deletes the stored findings, and nothing else keeps a told value", () => {
    const text = readFileSync(join(SRC, "lib/tax-facts/through.ts"), "utf8");
    expect(functionBody(text, "forgetToldRecord")).toContain("forgetFindings(");
    expect(text).toContain("taxFindings.deleteMany");
    // The only writers of tax_findings are the store and the tests.
    const writers = sources(SRC)
      .filter((file) =>
        /\btaxFindings?\s*\.\s*(?:create|update|upsert|createMany)/.test(
          readFileSync(file, "utf8"),
        ),
      )
      .map((file) => relative(SRC, file));
    expect(writers).toEqual(["lib/tax-findings.ts"]);
  });

  it("forgetFact and forgetEverything clear the household record", () => {
    const text = readFileSync(join(SRC, "lib/memory/facts.ts"), "utf8");
    expect(functionBody(text, "forgetFact")).toContain("forgetToldRecord(");
    expect(functionBody(text, "forgetEverything")).toContain("forgetToldRecord(");
  });
});

// What Jane keeps to fill things in (record_facts, src/lib/record/) has its own doors, scanned the
// same way: one function deletes its rows, and each door that has to forget them calls it, never
// swallowing a failure. A new delete, or a new caller, outside these lists is a failing test.
const RECORD_DELETE =
  /\brecordFacts?\s*\.\s*(?:delete|deleteMany)\s*\(|DELETE\s+FROM\s+"?record_facts"?/gi;
const RECORD_DELETERS: Record<string, { deletes: number; why: string }> = {
  "lib/record/forget.ts": {
    deletes: 1,
    why: "forgetRecordFacts, the one function that deletes record_facts rows; it throws on failure",
  },
};
// Who calls the forget (a definition is not a call: the `function` keyword is skipped).
const RECORD_CALL = /(?<!function\s)\bforgetRecordFacts\s*\(/g;
const RECORD_CALLERS: Record<string, { calls: number; why: string }> = {
  "lib/record/forget.ts": {
    calls: 2,
    why: "the sweeps (a merchant gone from the data, a bank no longer linked)",
  },
  "lib/memory/facts.ts": {
    calls: 2,
    why: "forgetFact (keys that copy the told fact) and forgetEverything (everything)",
  },
  "lib/jane-agent/preferences.ts": {
    calls: 1,
    why: "deletePreference (keys that copy the told fact)",
  },
  "lib/plaid/remove.ts": { calls: 1, why: "removePlaidItem (rows about that bank)" },
  "app/settings/memory/record-actions.ts": {
    calls: 1,
    why: "the Forget button on What Jane knows (one fact of the signed-in person, by its row's id)",
  },
};

describe("every delete of what Jane keeps to fill things in", () => {
  it("only the listed file deletes from record_facts", () => {
    const found: Record<string, number> = {};
    for (const file of sources(SRC)) {
      const count = (readFileSync(file, "utf8").match(RECORD_DELETE) ?? []).length;
      if (count > 0) found[relative(SRC, file)] = count;
    }
    expect(found).toEqual(
      Object.fromEntries(Object.entries(RECORD_DELETERS).map(([f, k]) => [f, k.deletes])),
    );
  });

  it("only the listed files call the forget, as often as listed", () => {
    const found: Record<string, number> = {};
    for (const file of sources(SRC)) {
      const count = (readFileSync(file, "utf8").match(RECORD_CALL) ?? []).length;
      if (count > 0) found[relative(SRC, file)] = count;
    }
    expect(found).toEqual(
      Object.fromEntries(Object.entries(RECORD_CALLERS).map(([f, k]) => [f, k.calls])),
    );
  });

  it("every door wires it, and none swallows a failure", () => {
    const facts = readFileSync(join(SRC, "lib/memory/facts.ts"), "utf8");
    expect(functionBody(facts, "forgetEverything")).toContain(
      'forgetRecordFacts(userId, { subject: "all" }',
    );
    // The record's rows go BEFORE the told row: if they fail, the told fact is still there for the
    // person's retry to find. Done after, a retry finds nothing and the rows stay for good.
    const fact = functionBody(facts, "forgetFact");
    expect(fact).toContain("recordKeysFor(");
    expect(fact.indexOf("forgetRecordFacts(")).toBeGreaterThan(-1);
    expect(fact.indexOf("forgetRecordFacts(")).toBeLessThan(fact.indexOf("db.transaction("));
    const prefs = readFileSync(join(SRC, "lib/jane-agent/preferences.ts"), "utf8");
    const preference = functionBody(prefs, "deletePreference");
    expect(preference).toContain("recordKeysFor(");
    expect(preference.indexOf("forgetRecordFacts(")).toBeGreaterThan(-1);
    expect(preference.indexOf("forgetRecordFacts(")).toBeLessThan(
      preference.indexOf("db.transaction("),
    );
    // A bank's rows go before its item row, so a failure leaves both for the retry.
    const remove = functionBody(
      readFileSync(join(SRC, "lib/plaid/remove.ts"), "utf8"),
      "removePlaidItem",
    );
    expect(remove).toContain('subject: { kind: "bank", key: item.id }');
    expect(remove.indexOf("forgetRecordFacts(")).toBeLessThan(
      remove.indexOf("plaidItems.deleteMany"),
    );
    // The nightly orphans sweep runs the record's sweeps, and the person is counted as failed if they throw.
    const orphans = readFileSync(join(SRC, "lib/evidence/orphans.ts"), "utf8");
    const nightly = functionBody(orphans, "removeAllOrphans");
    expect(nightly).toContain("forgetOrphanedRecordFacts(");
    // In its own try, so it runs whether or not the other sweep worked, and a failure is an alarm.
    expect(nightly.match(/\btry \{/g)).toHaveLength(2);
    expect(nightly).toContain('recordOpsEvent("record_sweep_failed"');
    // Nothing in the record's own forget swallows an error: the only catch rethrows a plain one.
    const forget = readFileSync(join(SRC, "lib/record/forget.ts"), "utf8");
    expect(forget.replaceAll(".catch(failed)", "")).not.toMatch(/\.catch\s*\(|\bcatch\s*[({]/);
  });

  it("nothing but the store writes record_facts", () => {
    const writers = sources(SRC)
      .filter((file) =>
        /\brecordFacts?\s*\.\s*(?:create|createMany|update|updateMany|upsert)\s*\(/.test(
          readFileSync(file, "utf8"),
        ),
      )
      .map((file) => relative(SRC, file));
    // The store writes; rekey.ts moves a replaced bank's rows to its new item id.
    expect(writers).toEqual(["lib/record/rekey.ts", "lib/record/store.ts"]);
  });

  // The scans above are text matches and can be walked around: an alias (`const t = tx.recordFact`),
  // a bracket (`tx["recordFact"]`), a destructured method, a raw TRUNCATE or a quoted schema name. So
  // the model and the table are named, outside comments, only where they are listed: any other file
  // that mentions either on a line of code fails, whatever it does with it.
  it("no other file touches the model or the table, however it spells it", () => {
    const MENTION = /\.\s*recordFacts?\b|\brecordFacts\s*:|["'`]recordFacts?["'`]|record_facts/;
    const ALLOWED: Record<string, string> = {
      "lib/record/store.ts": "the writer and the reader",
      "lib/record/forget.ts": "the one deleter",
      "lib/record/rekey.ts": "moves a replaced bank's rows",
      "lib/record/list.ts": "reads the person's own rows for What Jane knows",
      "lib/record/subject.ts": "names the lock every write and forget takes",
      "lib/db-scoped.ts": "the scoped helper",
      "lib/evidence/orphans.ts": "picks the people the nightly sweep looks at",
    };
    const code = (file: string) =>
      readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line));
    const found: string[] = [];
    const roots = [SRC, join(process.cwd(), "scripts"), join(process.cwd(), "prisma")];
    for (const root of roots) {
      const files = (function walk(dir: string): string[] {
        return readdirSync(dir).flatMap((name) => {
          const path = join(dir, name);
          if (statSync(path).isDirectory()) {
            return ["generated", "migrations", "node_modules"].includes(name) ? [] : walk(path);
          }
          return /\.(?:[cm]?[jt]sx?|sql)$/.test(name) && !/\.test\.[jt]sx?$/.test(name)
            ? [path]
            : [];
        });
      })(root);
      for (const file of files) {
        const name = relative(process.cwd(), file).replace(/^src\//, "");
        if (name in ALLOWED) continue;
        if (code(file).some((line) => MENTION.test(line))) found.push(name);
      }
    }
    expect(found).toEqual([]);
    // The listed files exist and really do mention it (a stale list guards nothing).
    for (const name of Object.keys(ALLOWED)) {
      expect(
        code(join(SRC, name)).some((line) => MENTION.test(line)),
        name,
      ).toBe(true);
    }
  });
});
