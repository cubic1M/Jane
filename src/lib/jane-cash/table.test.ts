import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LINEAGE } from "@/config/lineage";

// The Jane Cash waitlist's table (spec step 298) holds who joined and when, and nothing else: no
// amount, rate or balance, and not where the join came from. It is keyed on the person, so a second
// join can't add a row, and it goes with them. Read from the schema and the migration, so this holds
// on every test run, with or without a database.

const model = (): string => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const body = schema.match(/^model JaneCashWaitlistEntry \{([\s\S]*?)^\}/m)?.[1];
  if (!body) throw new Error("prisma/schema.prisma has no JaneCashWaitlistEntry model");
  return body;
};

// Each field's line, without comments, blank lines or the model's own @@ attributes.
const fieldLines = (body: string): string[] =>
  body
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, "").trim())
    .filter((line) => line.length > 0 && !line.startsWith("@@"));

// The migration that makes the table, found by what it does, so a rename at rebase doesn't lose it.
const migration = (): string => {
  const dir = "prisma/migrations";
  const found = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => readFileSync(join(dir, entry.name, "migration.sql"), "utf8"))
    .filter((sql) => /CREATE TABLE "jane_cash_waitlist"/.test(sql));
  expect(found).toHaveLength(1);
  // Comments say why; only the statements count here.
  return found[0]
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
};

describe("the jane_cash_waitlist table", () => {
  it("is the model's table, with exactly user_id and joined_at as its columns", () => {
    const body = model();
    expect(body).toMatch(/@@map\("jane_cash_waitlist"\)/);
    const columns = fieldLines(body)
      // The relation to the user is no column of its own.
      .filter((line) => !/^\w+\s+User\??\s/.test(line))
      .map((line) => line.match(/@map\("(\w+)"\)/)?.[1] ?? line.split(/\s+/)[0]);
    expect(columns).toEqual(["user_id", "joined_at"]);
  });

  it("is keyed on the person, and deleted with them", () => {
    const lines = fieldLines(model());
    expect(lines.find((line) => line.startsWith("userId "))).toMatch(/\s@id\s/);
    // No other key: one row per person is the whole point.
    expect(lines.filter((line) => /\s@id\b|\s@unique\b/.test(line))).toHaveLength(1);
    const relation = lines.find((line) => /^user\s+User\s/.test(line));
    expect(relation).toMatch(/fields: \[userId\], references: \[id\], onDelete: Cascade/);
  });

  // The spec names the class: the person entered it by tapping. Not "record" or "system", which
  // the lineage test would take as readily (it only asks that the model is listed).
  it("is classed as entered by the person", () => {
    expect(LINEAGE.JaneCashWaitlistEntry).toBe("entered");
  });

  it("is made by an additive migration with the same two columns, the key and the cascade", () => {
    const sql = migration();
    const table = sql.match(/CREATE TABLE "jane_cash_waitlist" \(([\s\S]*?)\n\);/)?.[1] ?? "";
    const columns = [...table.matchAll(/^\s+"(\w+)"\s/gm)].map(([, name]) => name);
    expect(columns).toEqual(["user_id", "joined_at"]);
    expect(table).toMatch(/CONSTRAINT "jane_cash_waitlist_pkey" PRIMARY KEY \("user_id"\)/);
    expect(sql).toMatch(
      /ALTER TABLE "jane_cash_waitlist" ADD CONSTRAINT "jane_cash_waitlist_user_id_fkey" FOREIGN KEY \("user_id"\) REFERENCES "users"\("id"\) ON DELETE CASCADE/,
    );
    // One new table and nothing else: no other table touched, nothing dropped or rewritten.
    expect(sql.match(/CREATE TABLE/g)).toHaveLength(1);
    expect([...sql.matchAll(/ALTER TABLE "(\w+)"/g)].map(([, name]) => name)).toEqual([
      "jane_cash_waitlist",
    ]);
    expect(sql).not.toMatch(
      /\bDROP\b|\bDELETE\s+FROM\b|\bUPDATE\s+"?\w+"?\s+SET\b|\bTRUNCATE\b|\bRENAME\b/i,
    );
  });
});

// Every file in src that isn't a test, nor the generated client.
const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return path.includes("generated") ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });

describe("who writes the jane_cash_waitlist table", () => {
  // Through Prisma (the model or the scopedFor key) or in SQL.
  const WRITE =
    /\bjaneCashWaitlist(?:Entry)?\s*\.\s*(?:create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\b|\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?jane_cash_waitlist\b/i;

  it("is src/lib/jane-cash/waitlist.ts alone, so every join goes through its one insert", () => {
    const writers = sourceFiles("src").filter((file) => WRITE.test(readFileSync(file, "utf8")));
    expect(writers).toEqual([join("src", "lib", "jane-cash", "waitlist.ts")]);
  });
});
