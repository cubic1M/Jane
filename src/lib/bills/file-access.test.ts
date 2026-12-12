import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The uploaded file is only ever read through src/lib/bills/file.ts, and only written by the upload.
// A page, a list or a report that names the file's table or its bytes would carry the file with it.

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "generated" ? [] : sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("the bill file", () => {
  const files = sources("src").filter((f) => !f.endsWith("src/lib/db-scoped.ts"));
  const naming = (pattern: RegExp) =>
    files.filter((f) => pattern.test(readFileSync(f, "utf8"))).sort();

  it("is read from its table by one file, and written by one more", () => {
    expect(naming(/businessBillFiles?\b/)).toEqual([
      "src/lib/bills/file.ts",
      "src/lib/bills/upload.ts",
    ]);
  });

  it("is named as a column only where it is written and where it is read", () => {
    expect(
      naming(/encryptedBytes/).filter((f) => /src\/(lib\/bills|app\/business)\//.test(f)),
    ).toEqual(["src/lib/bills/file.ts", "src/lib/bills/upload.ts"]);
  });

  it("is read only by the job, and opened for its owner only by the file route", () => {
    expect(naming(/\breadBillFile\(/)).toEqual([
      "src/lib/bills/file.ts",
      "src/lib/bills/read-job.ts",
    ]);
    expect(naming(/\bopenBillFile\(/)).toEqual([
      "src/app/api/business/bills/[id]/file/route.ts",
      "src/lib/bills/file.ts",
    ]);
  });

  it("gives a bill list and a report no way to ask for the bytes", () => {
    const bill = readFileSync("prisma/schema.prisma", "utf8").match(
      /^model BusinessBill \{[\s\S]*?^\}/m,
    )![0];
    expect(bill).not.toMatch(/\bBytes\b/);
  });
});
