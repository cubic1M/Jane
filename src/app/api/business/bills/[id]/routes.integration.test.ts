import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

const mocks = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/session", () => ({ getCurrentUser: mocks.getCurrentUser, requireUser: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
// The routes read through the app's own client: here, the test database's. CI has no database behind
// DATABASE_URL.
const app = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return app.client;
  },
}));

import { logAudit } from "@/lib/audit";
import { DOCUMENT_FILE_CSP } from "@/lib/security-headers";
import { addBill } from "@/lib/bills/upload";
import { loadFixture } from "@/lib/bills/test-fixtures";
import { GET as getFile } from "./file/route";
import { GET as getStatus } from "./status/route";

// The two routes under /api/business/bills/[id], against a real database: only the owner gets anything,
// everyone else the same 404 as a missing bill, nothing at all while the bill check is off, and the
// file comes with the headers /api/documents/[documentId] sends.

const url = process.env.TEST_DATABASE_URL;
const KEY = randomBytes(32).toString("base64");

describe.runIf(url)("the bill routes", () => {
  let client: PrismaClient;
  const people: string[] = [];
  let alice: string;
  let bob: string;
  let billId: string;
  let pngId: string;
  const pdf = loadFixture("cable-three-page");

  const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
  const request = (path: string) => new NextRequest(`http://localhost${path}`);
  const as = (id: string | null) => mocks.getCurrentUser.mockResolvedValue(id ? { id } : null);

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    app.client = client;
    const make = async () => {
      const user = await client.user.create({
        data: { email: `routes-${crypto.randomUUID()}@example.com` },
      });
      people.push(user.id);
      return user.id;
    };
    [alice, bob] = [await make(), await make()];
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", KEY);
    const one = await addBill(
      alice,
      {
        file: { name: "bill.pdf", type: "application/pdf", size: pdf.bytes.length },
        bytes: pdf.bytes,
      },
      { client },
    );
    const png = loadFixture("image-png");
    const two = await addBill(
      alice,
      { file: { name: "photo.png", type: "image/png", size: png.bytes.length }, bytes: png.bytes },
      { client },
    );
    if (!one.ok || !two.ok) throw new Error("upload");
    [billId, pngId] = [one.id, two.id];
  });
  beforeEach(() => {
    vi.stubEnv("BUSINESS", "1");
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", KEY);
    vi.mocked(logAudit).mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await client.$executeRaw`DELETE FROM jobs WHERE payload->>'userId' = ANY(${people})`;
    await client.user.deleteMany({ where: { id: { in: people } } });
    await client.$disconnect();
  });

  describe("the status", () => {
    it("is the bill's status and nothing else, for its owner", async () => {
      as(alice);
      const response = await getStatus(request("/x"), ctx(billId));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: "uploaded", reason: null });
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    });

    it("is a 401 signed out, and the same 404 for another person's bill, a missing one and an odd id", async () => {
      as(null);
      expect((await getStatus(request("/x"), ctx(billId))).status).toBe(401);
      as(bob);
      const others = await Promise.all(
        [billId, "nope", "../../etc", "x".repeat(200), "a\u0000b"].map((id) =>
          getStatus(request("/x"), ctx(id)),
        ),
      );
      expect(others.map((r) => r.status)).toEqual([404, 404, 404, 404, 404]);
      expect(await others[0].json()).toEqual({ error: "Not found" });
    });

    it("is a 404 for everyone while the bill check is off", async () => {
      vi.stubEnv("BUSINESS", "");
      as(alice);
      expect((await getStatus(request("/x"), ctx(billId))).status).toBe(404);
    });
  });

  describe("the file", () => {
    it("is the original, for its owner, with the headers the documents route sends", async () => {
      as(alice);
      const response = await getFile(request("/x"), ctx(billId));
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer()).equals(pdf.bytes)).toBe(true);
      expect(response.headers.get("content-type")).toBe("application/pdf");
      expect(response.headers.get("content-length")).toBe(String(pdf.bytes.length));
      // A PDF always downloads: Chrome won't show one in a sandboxed document.
      expect(response.headers.get("content-disposition")).toMatch(
        /^attachment; filename="bill\.pdf"/,
      );
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("content-security-policy")).toBe(DOCUMENT_FILE_CSP);
      expect(response.headers.get("content-security-policy")).toMatch(/^sandbox;/);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(logAudit).toHaveBeenCalledWith({ type: "user", id: alice }, "business_bill_viewed", {
        type: "business_bill",
        id: billId,
      });
    });

    it("opens a picture in the page, and saves it when asked to", async () => {
      as(alice);
      expect((await getFile(request("/x"), ctx(pngId))).headers.get("content-disposition")).toMatch(
        /^inline;/,
      );
      expect(
        (await getFile(request("/x?download=1"), ctx(pngId))).headers.get("content-disposition"),
      ).toMatch(/^attachment;/);
    });

    it("sends exactly the headers the documents route sends", async () => {
      const source = (await import("node:fs")).readFileSync(
        "src/app/api/documents/[documentId]/route.ts",
        "utf8",
      );
      const mine = (await import("node:fs")).readFileSync(
        "src/app/api/business/bills/[id]/file/route.ts",
        "utf8",
      );
      const names = (text: string) =>
        [...text.matchAll(/"([a-z-]+)":\s/g)]
          .map((m) => m[1])
          .filter((n) => /^(content|x-|cache)/.test(n))
          .sort();
      expect(names(mine)).toEqual(names(source));
    });

    it("is a 401 signed out, and says nothing to anyone else, and writes no audit row for them", async () => {
      as(null);
      expect((await getFile(request("/x"), ctx(billId))).status).toBe(401);
      as(bob);
      const response = await getFile(request("/x"), ctx(billId));
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Not found" });
      expect(logAudit).not.toHaveBeenCalled();
    });

    it("is a 404 for everyone while the bill check is off", async () => {
      vi.stubEnv("BUSINESS", "");
      as(alice);
      expect((await getFile(request("/x"), ctx(billId))).status).toBe(404);
      expect(logAudit).not.toHaveBeenCalled();
    });
  });
});
