import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";
import { DOCUMENT_FILE_CSP } from "../security-headers";

// F15: a route that sends an uploaded file sets its own sandbox policy, but next.config.ts adds the API's
// policy to every /api route after it, and the later entry wins: so each such route needs its own entry
// there, as /api/documents/:documentId has.

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return name === "route.ts" ? [path] : [];
  });
}

describe("the sandbox on an uploaded file's route", () => {
  it("has an entry in next.config.ts after the API policy, for the bill's file", async () => {
    const rules = await nextConfig.headers!();
    const sources = rules.map((r) => r.source);
    const entry = rules.find((r) => r.source === "/api/business/bills/:id/file");
    expect(entry?.headers).toEqual([{ key: "Content-Security-Policy", value: DOCUMENT_FILE_CSP }]);
    expect(sources.indexOf("/api/business/bills/:id/file")).toBeGreaterThan(
      sources.indexOf("/api/:path*"),
    );
  });

  it("has one for every route that sends a file with the document sandbox", async () => {
    const rules = await nextConfig.headers!();
    const sources = new Set(rules.map((r) => r.source));
    const base = join(process.cwd(), "src/app");
    const files = routeFiles(join(base, "api")).filter((path) =>
      readFileSync(path, "utf8").includes("DOCUMENT_FILE_CSP"),
    );
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const path of files) {
      const source = path.slice(base.length, -"/route.ts".length).replace(/\[([^\]]+)\]/g, ":$1");
      expect(sources.has(source), `${source} has no entry in next.config.ts`).toBe(true);
    }
  });
});
