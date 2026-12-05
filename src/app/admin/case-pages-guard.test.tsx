import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Both pages that show the agent's cases ask who is looking before they read anything: for anyone
// but an admin, requireAdmin answers "not found" and nothing is loaded.

vi.mock("@/lib/session", () => ({
  requireAdmin: vi.fn(async () => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("@/lib/case/admin-view", () => ({ agentCases: vi.fn(), caseTimeline: vi.fn() }));
vi.mock("@/lib/concierge", () => ({
  ACTION_STATUSES: [],
  getActionForAdmin: vi.fn(),
  listQueue: vi.fn(),
  loadWorkload: vi.fn(),
  teamMembers: vi.fn(),
}));

import { agentCases, caseTimeline } from "@/lib/case/admin-view";
import { getActionForAdmin, listQueue } from "@/lib/concierge";
import ActionPage from "./actions/[actionId]/page";
import QueuePage from "./queue/page";

// The page's own component, inside its loading boundary.
async function render(page: ReactElement) {
  const inner = (page.props as { children: { props: { children: ReactElement } } }).children;
  const boundary = inner as unknown as { props: { children: ReactElement } };
  const element = boundary.props.children;
  return (element.type as (props: unknown) => Promise<unknown>)(element.props);
}

describe("the pages that show the agent's cases", () => {
  beforeEach(() => vi.clearAllMocks());

  it("show a non-admin nothing of an action, and read nothing of it", async () => {
    const page = ActionPage({ params: Promise.resolve({ actionId: "a1" }) } as never);
    await expect(render(page)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(getActionForAdmin).not.toHaveBeenCalled();
    expect(caseTimeline).not.toHaveBeenCalled();
  });

  it("show a non-admin nothing of the queue, and read nothing of it", async () => {
    const page = QueuePage({ searchParams: Promise.resolve({}) } as never);
    await expect(render(page)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(listQueue).not.toHaveBeenCalled();
    expect(agentCases).not.toHaveBeenCalled();
  });
});
