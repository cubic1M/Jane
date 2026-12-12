import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The permission letter's table, read from the schema and the migration (no database needed).

const schema = readFileSync("prisma/schema.prisma", "utf8");
const body = /^model PermissionLetter \{([\s\S]*?)^\}/m.exec(schema)?.[1] ?? "";
const migration = readFileSync(
  "prisma/migrations/20270605000000_permission_letters/migration.sql",
  "utf8",
);

describe("the permission letters table", () => {
  it("is one model, named so the bill check's table test does not claim it", () => {
    expect(body).not.toBe("");
    expect(schema).not.toMatch(/^model BusinessLetter\b/m);
    expect(body).toMatch(/@@map\("permission_letters"\)/);
  });

  it("has the person's id and goes with the person and the business", () => {
    expect(body).toMatch(/^\s+userId\s+String\s+@map\("user_id"\)/m);
    expect(body).toMatch(/user\s+User\s+@relation\([^)]*onDelete: Cascade/);
    expect(body).toMatch(/business\s+Business\s+@relation\([^)]*onDelete: Cascade/);
  });

  it("keeps a letter when its bill goes", () => {
    expect(body).toMatch(/bill\s+BusinessBill\?\s+@relation\([^)]*onDelete: SetNull/);
  });

  it("holds the account number only encrypted, and nothing a vendor's code or PIN would be", () => {
    const columns = [...body.matchAll(/^\s+(\w+)\s+\S+/gm)].map((m) => m[1]);
    expect(columns).toContain("accountNumberEnc");
    expect(columns).not.toContain("accountNumber");
    for (const column of columns) {
      expect(column, column).not.toMatch(/pin|passcode|passcode|password|security_?code|secret/i);
    }
  });

  it("is additive: one table, and only the guard's trigger", () => {
    expect(migration.match(/CREATE TABLE/g)).toHaveLength(1);
    expect(migration).not.toMatch(/DROP |ALTER TABLE "(?!permission_letters)/i);
    expect(migration).toMatch(/CREATE TRIGGER permission_letters_guard/);
  });
});
