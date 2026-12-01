import type { ReactNode } from "react";
import { isValidElement } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/components/app-header", () => ({ AppHeader: () => null }));
vi.mock("@/lib/session", () => ({
  requireUser: vi.fn(async () => ({ id: "u1", name: "Priya", email: "p@example.com" })),
}));
vi.mock("@/lib/memory/facts", () => ({ listFacts: vi.fn(async () => []) }));
vi.mock("@/lib/today", () => ({
  timezoneOf: vi.fn(async () => "UTC"),
  todayOf: vi.fn(async () => "2026-12-01"),
}));
vi.mock("@/lib/concierge-mode", () => ({ onSampleDataOnly: vi.fn(async () => false) }));
vi.mock("@/lib/log", () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/record/list", () => ({
  listRecordFacts: vi.fn(async () => {
    throw new Error("the database is down");
  }),
}));

import { MemoryContent } from "./memory-content";
import { DeleteAllMemory } from "./record-forms";
import { LOAD_FAILED } from "./record-section";

// Walks a server component's output the way the server would, running the async components (the
// page's own content and its sections), and leaves client components as they are.
async function walk(node: ReactNode, seen: { texts: string[]; types: unknown[] }): Promise<void> {
  if (node === null || node === undefined || typeof node === "boolean") return;
  if (typeof node === "string" || typeof node === "number") {
    seen.texts.push(String(node));
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node) await walk(child, seen);
    return;
  }
  if (!isValidElement(node)) return;
  seen.types.push(node.type);
  const props = node.props as { children?: ReactNode };
  if (typeof node.type === "function" && node.type.constructor.name === "AsyncFunction") {
    await walk(await (node.type as (p: unknown) => Promise<ReactNode>)(node.props), seen);
    return;
  }
  await walk(props.children, seen);
}

describe("What Jane knows when the record cannot be read", () => {
  it("still renders the page, says so in one plain sentence, and keeps Delete all memory", async () => {
    const seen = { texts: [] as string[], types: [] as unknown[] };
    await walk(await MemoryContent(), seen);
    expect(seen.texts).toContain(LOAD_FAILED);
    expect(seen.texts).toContain("What Jane knows about you");
    expect(seen.texts.filter((t) => t === "Delete all memory").length).toBeGreaterThan(0);
    expect(seen.types).toContain(DeleteAllMemory);
  });
});
