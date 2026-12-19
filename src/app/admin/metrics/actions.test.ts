import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/gate-one-answers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/gate-one-answers")>()),
  saveOwnAiEntry: vi.fn(async () => "entry_1"),
}));

import { revalidatePath } from "next/cache";
import { form } from "@/lib/__fixtures__/form";
import { OWN_AI_NOT_SAVED, OWN_AI_SAVED, saveOwnAiEntry } from "@/lib/gate-one-answers";
import { log } from "@/lib/log";
import { requireAdmin } from "@/lib/session";
import { saveOwnAiAnswers } from "./actions";

// Gate 1's #6 form on /admin/metrics (spec step 299): admin-only, checked, then saved with its
// audit row (src/lib/gate-one-answers.integration.test.ts saves one for real).

const ADMIN = { id: "admin_1", email: "founder@example.com", role: "admin" };

describe("saving a #6 entry", () => {
  beforeEach(() => {
    vi.mocked(requireAdmin)
      .mockReset()
      .mockResolvedValue(ADMIN as never);
    vi.mocked(saveOwnAiEntry).mockClear();
    vi.mocked(revalidatePath).mockClear();
  });

  it("is admin-only: anyone else is refused before anything is checked or saved", async () => {
    vi.mocked(requireAdmin).mockRejectedValue(new Error("NEXT_HTTP_ERROR_FALLBACK;404"));
    await expect(
      saveOwnAiAnswers(null, form({ asked: "12", saidYes: "4", askedOn: "2026-12-01" })),
    ).rejects.toThrow("404");
    // Wrong fields too get the 404, not the form's answer: the fields are never looked at.
    await expect(saveOwnAiAnswers(null, form({}))).rejects.toThrow("404");
    expect(saveOwnAiEntry).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("saves two numbers and the day for the signed-in admin, and refreshes the page", async () => {
    expect(
      await saveOwnAiAnswers(null, form({ asked: "12", saidYes: "4", askedOn: "2026-12-01" })),
    ).toEqual({ ok: true, message: OWN_AI_SAVED });
    expect(saveOwnAiEntry).toHaveBeenCalledWith(
      ADMIN,
      { asked: 12, saidYes: 4, askedOn: "2026-12-01" },
      { now: expect.any(Date) },
    );
    expect(revalidatePath).toHaveBeenCalledWith("/admin/metrics");
  });

  it("keeps nothing else from the form: no names", async () => {
    await saveOwnAiAnswers(
      null,
      form({ asked: "2", saidYes: "1", askedOn: "2026-12-01", name: "Ana Lee", notes: "said yes" }),
    );
    expect(vi.mocked(saveOwnAiEntry).mock.calls[0][1]).toEqual({
      asked: 2,
      saidYes: 1,
      askedOn: "2026-12-01",
    });
  });

  it("answers what's wrong and saves nothing", async () => {
    for (const [fields, message] of [
      [
        { asked: "3", saidYes: "5", askedOn: "2026-12-01" },
        "Said yes can't be more than people asked.",
      ],
      [{ asked: "x", saidYes: "1", askedOn: "2026-12-01" }, "People asked must be a whole number"],
      [{ asked: "3", saidYes: "1", askedOn: "2026-02-30" }, "Date asked must be a real day"],
      [{ asked: "3", saidYes: "1", askedOn: "2999-01-01" }, "Date asked can't be in the future."],
      [{}, "People asked must be a whole number"],
    ] as const) {
      const state = await saveOwnAiAnswers(null, form(fields));
      expect(state?.ok).toBe(false);
      expect(state?.message).toContain(message);
    }
    expect(saveOwnAiEntry).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("says the entry wasn't saved when the save fails, and keeps what was typed", async () => {
    vi.mocked(saveOwnAiEntry).mockRejectedValueOnce(new Error("database unavailable"));
    const logged = vi.spyOn(log, "error").mockImplementation(() => {});
    expect(
      await saveOwnAiAnswers(null, form({ asked: "12", saidYes: "4", askedOn: "2026-12-01" })),
    ).toEqual({
      ok: false,
      message: OWN_AI_NOT_SAVED,
      fields: { asked: "12", saidYes: "4", askedOn: "2026-12-01" },
    });
    expect(logged).toHaveBeenCalledWith("A Gate 1 #6 entry wasn't saved", expect.any(Object));
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("hands a refused entry back as it was typed, and only its three fields", async () => {
    const state = await saveOwnAiAnswers(
      null,
      form({ asked: "3", saidYes: "5", askedOn: "2026-12-01", name: "Ana Lee" }),
    );
    expect(state).toEqual({
      ok: false,
      message: "Said yes can't be more than people asked.",
      fields: { asked: "3", saidYes: "5", askedOn: "2026-12-01" },
    });
  });
});
