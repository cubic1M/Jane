import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireUser: vi.fn(async () => ({ id: "u1" })) }));
vi.mock("@/lib/log", () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/memory/remaining", async (original) => ({
  ...(await original<typeof import("@/lib/memory/remaining")>()),
  stillThere: vi.fn(async () => ({ learned: 0, told: 0, messages: 0, record: 0 })),
}));
vi.mock("@/lib/memory/facts", async (original) => ({
  ...(await original<typeof import("@/lib/memory/facts")>()),
  correctFact: vi.fn(async () => {}),
  forgetFact: vi.fn(async () => true),
  forgetEverything: vi.fn(async () => ({
    facts: 0,
    preferences: 0,
    messages: 0,
    conversations: 0,
  })),
}));

import { revalidatePath } from "next/cache";
import { correctFact, forgetEverything, forgetFact, MemoryError } from "@/lib/memory/facts";
import { correctMemoryFact, forgetAllMemory, forgetMemoryFact } from "./actions";
import { form } from "@/lib/__fixtures__/form";
import { log } from "@/lib/log";
import { stillThere } from "@/lib/memory/remaining";

// /settings/memory: correcting and forgetting what Jane knows, only ever the signed-in
// person's own.

describe("what Jane knows, in Settings", () => {
  beforeEach(() => vi.clearAllMocks());

  it("corrects a fact for the signed-in person", async () => {
    expect(await correctMemoryFact(null, form({ factId: "f1", answer: "own" }))).toEqual({
      id: "f1",
      message: "Thanks, I've got that.",
      ok: true,
    });
    expect(correctFact).toHaveBeenCalledWith("u1", "f1", "own");
    expect(revalidatePath).toHaveBeenCalledWith("/settings/memory");
  });

  it("says plainly why a correction wasn't taken", async () => {
    vi.mocked(correctFact).mockRejectedValueOnce(new MemoryError("Answer yes or no."));
    expect(await correctMemoryFact(null, form({ factId: "f1", answer: "maybe" }))).toEqual({
      id: "f1",
      message: "Answer yes or no.",
      ok: false,
    });
  });

  it("forgets one fact", async () => {
    await forgetMemoryFact(form({ factId: "f2" }));
    expect(forgetFact).toHaveBeenCalledWith("u1", "f2");
  });

  it("deletes all memory only with the box ticked", async () => {
    expect(await forgetAllMemory(null, form({}))).toEqual({
      ok: false,
      message: "Tick the box first.",
    });
    expect(forgetEverything).not.toHaveBeenCalled();
    expect(await forgetAllMemory(null, form({ confirm: "yes" }))).toEqual({
      ok: true,
      message: "All of it is deleted.",
    });
    expect(forgetEverything).toHaveBeenCalledWith("u1");
    expect(revalidatePath).toHaveBeenCalledWith("/chat");
  });

  it("when deleting all memory fails part-way, says what is still there and never says done", async () => {
    vi.mocked(forgetEverything).mockRejectedValueOnce(new Error("boom: priya@example.com"));
    vi.mocked(stillThere).mockResolvedValueOnce({ learned: 2, told: 0, messages: 1, record: 3 });
    const state = await forgetAllMemory(null, form({ confirm: "yes" }));
    expect(state).toEqual({
      ok: false,
      message:
        "Not everything was deleted. Still there: 2 things Jane learned, 1 chat message, 3 names and emails kept for filling in. Try again.",
    });
    // The error text (it can hold a value) is never logged: a code only.
    expect(JSON.stringify(vi.mocked(log.error).mock.calls)).not.toContain("priya");
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("when even the count fails, still does not say done", async () => {
    vi.mocked(forgetEverything).mockRejectedValueOnce(new Error("down"));
    vi.mocked(stillThere).mockRejectedValueOnce(new Error("down"));
    const state = await forgetAllMemory(null, form({ confirm: "yes" }));
    expect(state?.ok).toBe(false);
    expect(state?.message).toBe("Not everything may have been deleted. Try again.");
  });
});
