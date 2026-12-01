import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireUser: vi.fn(async () => ({ id: "u1" })) }));
vi.mock("@/lib/log", () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/rate-limit", () => ({ hit: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/concierge-mode", () => ({ onSampleDataOnly: vi.fn(async () => false) }));
vi.mock("@/lib/record/forget", () => ({ forgetRecordFacts: vi.fn(async () => 1) }));
vi.mock("@/lib/record/list", () => ({
  findRecordFactRow: vi.fn(async () => ({
    key: "contact.email",
    subjectKind: "self",
    subjectKey: "",
  })),
}));
vi.mock("@/lib/record/store", async (original) => ({
  ...(await original<typeof import("@/lib/record/store")>()),
  writeRecordFact: vi.fn(async () => ({ ok: true, outcome: "created" })),
}));

import { form } from "@/lib/__fixtures__/form";
import { onSampleDataOnly } from "@/lib/concierge-mode";
import { stillThereSentence } from "@/lib/memory/remaining";
import { hit } from "@/lib/rate-limit";
import { forgetRecordFacts } from "@/lib/record/forget";
import { forgetRecordFactAction, saveContactFact } from "./record-actions";

// The two record actions with the database mocked: a failure in any step, the guards included, is
// said in a plain sentence and never reaches the page as a thrown error or a false "done".

describe("the record actions on What Jane knows, when something fails", () => {
  beforeEach(() => vi.clearAllMocks());

  it("a failing rate-limit check is said in a sentence, for a save and for a forget", async () => {
    vi.mocked(hit).mockRejectedValue(new Error("down"));
    expect(await saveContactFact(null, form({ fact: "name", value: "Priya Raman" }))).toEqual({
      ok: false,
      message: "That wasn't saved. Try again.",
      fact: "name",
    });
    expect(await forgetRecordFactAction(null, form({ factId: "f1" }))).toEqual({
      ok: false,
      message: "That wasn't forgotten. Try again.",
    });
    vi.mocked(hit).mockResolvedValue({ ok: true, remaining: 1, retryAfterSeconds: 1 });
  });

  it("a failing sample check is said in a sentence too", async () => {
    vi.mocked(onSampleDataOnly).mockRejectedValueOnce(new Error("down"));
    expect((await forgetRecordFactAction(null, form({ factId: "f1" }))).message).toBe(
      "That wasn't forgotten. Try again.",
    );
  });

  it("a forget that removes nothing (the fact moved) is not 'Forgotten'", async () => {
    vi.mocked(forgetRecordFacts).mockResolvedValueOnce(0);
    expect(await forgetRecordFactAction(null, form({ factId: "f1" }))).toEqual({
      ok: false,
      message: "That wasn't forgotten. Try again.",
    });
    expect(await forgetRecordFactAction(null, form({ factId: "f1" }))).toEqual({
      ok: true,
      message: "Forgotten.",
    });
  });
});

describe("what Delete all memory says is left", () => {
  it("never says everything is deleted when it cannot count what is left", () => {
    expect(stillThereSentence({ learned: 0, told: 0, messages: 0, record: 0 })).toBe(
      "The last step didn't finish, so some of it may still be there. Try again.",
    );
    expect(stillThereSentence(null)).toBe("Not everything may have been deleted. Try again.");
  });
});
