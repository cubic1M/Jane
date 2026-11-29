import { randomBytes } from "node:crypto";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Walk fault 5 (Nov 28): from April 16, 2027 the Taxes heading said "Taxes: 2026" over 2027 figures
// (a fixed constant). The heading names the year the page's figures are for: last year until the end
// of April's filing deadline, this year after it (defaultTaxYear).
const who = vi.hoisted(() => ({ id: "", email: "heading-year@example.test" }));
vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});
vi.mock("@/lib/session", () => ({ requireUser: async () => who }));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/components/app-header", () => ({ AppHeader: () => null }));
vi.mock("@/components/page-shell", () => ({
  PageShell: ({ children }: { children: ReactNode }) => children,
}));

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { stubTestKeys } from "@/lib/__fixtures__/env";
import { createCheckPerson, deleteCheckPerson } from "@/lib/jane-agent/checks/person";

const url = process.env.TEST_DATABASE_URL;

// The async server component the page wraps (the page itself is a shell with a Suspense around it).
function content(node: ReactNode): ReactElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = content(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const type = node.type as unknown;
  if (typeof type === "function" && type.constructor.name === "AsyncFunction") return node;
  return content((node.props as { children?: ReactNode }).children);
}

async function taxesHeading(): Promise<string> {
  const { default: Page } = await import("./page");
  const inner = content(Page({ searchParams: Promise.resolve({}) } as never));
  if (!inner) throw new Error("no async content in the page");
  const body = await (inner.type as (p: unknown) => Promise<ReactElement>)(inner.props);
  const markup = renderToStaticMarkup(body);
  return /<h1[^>]*>(.*?)<\/h1>/.exec(markup)?.[1]?.replaceAll("<!-- -->", "") ?? "";
}

describe.runIf(url)("the Taxes heading names the year of its figures", { timeout: 120_000 }, () => {
  let client: PrismaClient;

  beforeAll(async () => {
    stubTestKeys();
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    who.id = await createCheckPerson({
      client,
      now: new Date("2027-04-10T18:00:00Z"),
      person: "freelancer",
    });
  });
  afterAll(async () => {
    vi.useRealTimers();
    if (who.id) await deleteCheckPerson(who.id, { client }).catch(() => {});
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  it.each([
    ["2026-12-31T20:00:00Z", "Taxes: 2026"],
    ["2027-01-15T18:00:00Z", "Taxes: 2026"],
    ["2027-04-30T18:00:00Z", "Taxes: 2026"],
    ["2027-05-02T18:00:00Z", "Taxes: 2027"],
  ])("on %s it says %s", async (clock, heading) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(clock));
    expect(await taxesHeading()).toBe(heading);
  });
});
