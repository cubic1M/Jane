import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/checklist", () => ({
  firstWeekChecklist: vi.fn(),
  recordChecklistProgress: vi.fn(async () => undefined),
}));
vi.mock("@/lib/jane-agent/open-run", () => ({ startOpenTurn: vi.fn(async () => "started") }));
vi.mock("@/lib/plan", () => ({ markPlanShown: vi.fn(async () => undefined) }));

import { firstWeekChecklist, recordChecklistProgress } from "@/lib/checklist";
import { startOpenTurn } from "@/lib/jane-agent/open-run";
import { markPlanShown } from "@/lib/plan";
import { pageOpened } from "./page-opened";

describe("what opening a page sets off", () => {
  beforeEach(() => {
    vi.mocked(firstWeekChecklist).mockReset().mockResolvedValue(null);
    vi.mocked(recordChecklistProgress).mockClear();
    vi.mocked(markPlanShown).mockClear();
  });

  it("Chat: Jane's turn when one is owed, and nothing else", async () => {
    await pageOpened("user_1", "chat");
    expect(startOpenTurn).toHaveBeenCalledWith("user_1");
  });

  it("Home: the checklist's progress when something's newly done", async () => {
    await pageOpened("user_1", "home");
    expect(recordChecklistProgress).not.toHaveBeenCalled();

    const checklist = { newlyDone: ["budget"] } as never;
    vi.mocked(firstWeekChecklist).mockResolvedValue(checklist);
    await pageOpened("user_1", "home");
    expect(recordChecklistProgress).toHaveBeenCalledWith("user_1", checklist);
  });

  it("Investments: nothing is set off", async () => {
    await pageOpened("user_1", "investments");
    expect(startOpenTurn).not.toHaveBeenCalled();
    expect(markPlanShown).not.toHaveBeenCalled();
    expect(firstWeekChecklist).not.toHaveBeenCalled();
  });

  it("The plan: marks its cards shown, only then", async () => {
    await pageOpened("user_1", "plan", ["abc"]);
    expect(markPlanShown).toHaveBeenCalledWith("user_1", ["abc"]);
  });
});
