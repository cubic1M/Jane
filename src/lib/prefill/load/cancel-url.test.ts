import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The company's cancel page on a fill sheet (merchants.cancelUrl) is shown as the kit shows it today:
// a link the team wrote or checked by hand, https only, without waiting for `reviewedAt` (the founder's
// decision, kept as it is). What makes that safe is who can WRITE it, and this pins it: the directory
// is written by the admin form (validateMerchant: https only) and, for its suggested email only, by the
// contact finder; no model path writes a cancel page. A text scan, like the other guards on the record:
// a guard against accident, not a barrier.

function sources(dir: string, pattern: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "generated" || entry.name === "node_modules"
        ? []
        : sources(path, pattern);
    }
    return pattern.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const files = [...sources("src", /\.tsx?$/), ...sources("scripts", /\.(?:ts|mjs)$/)];
const read = (file: string) => readFileSync(file, "utf8");

describe("who writes the merchant directory's cancel page", () => {
  it("only the admin form and the contact finder write the directory through Prisma", () => {
    const writers = files
      .filter((f) => /\.merchant\.(?:create|createMany|update|updateMany|upsert)\(/.test(read(f)))
      .sort();
    expect(writers).toEqual([
      "src/app/admin/merchants/actions.ts",
      "src/lib/agent/find-contact.ts",
    ]);
  });

  it("the contact finder (a model's search) writes only the suggested email, never a page or the email Jane uses", () => {
    const source = read("src/lib/agent/find-contact.ts");
    const data = /\.merchant\.update\(\{[\s\S]*?data:\s*\{([\s\S]*?)\}/.exec(source)?.[1] ?? "";
    expect(data).toMatch(/suggestedSupportEmail/);
    expect(data).not.toMatch(/cancelUrl|supportUrl|supportEmail:|reviewedAt/);
  });

  it("the admin form that writes the page has no model in it, and only https is taken", () => {
    const actions = read("src/app/admin/merchants/actions.ts");
    expect(actions).not.toMatch(/anthropic/i);
    expect(read("src/lib/merchants.ts")).toMatch(/https:\/\//);
  });

  it("no other code writes the directory in SQL, apart from the seed script that prints it", () => {
    const raw = files
      .filter((f) => /(?:INSERT INTO|UPDATE)\s+"?merchants"?\b/.test(read(f)))
      .sort();
    expect(raw).toEqual(["scripts/merchant-seed-sql.ts"]);
  });

  it("no file that talks to a model writes the directory, except the contact finder's suggested email", () => {
    const withModel = files.filter((f) => /@\/lib\/anthropic|@anthropic-ai\/sdk/.test(read(f)));
    const writesDirectory = withModel.filter((f) =>
      /\.merchant\.(?:create|createMany|update|updateMany|upsert)\(/.test(read(f)),
    );
    expect(writesDirectory).toEqual(["src/lib/agent/find-contact.ts"]);
  });
});
