import { describe, expect, it } from "vitest";
import { isSampleTrialUser, isStatementTrialUser, isTrialUser } from "@/lib/trial-ids";
import { isPracticeUser, newPracticeId, ownerStamp, ownsPractice } from "./ids";

describe("practice ids", () => {
  const id = newPracticeId("owner_1");

  it("read as sample data everywhere and never as a statement trial", () => {
    expect(isTrialUser(id)).toBe(true);
    expect(isSampleTrialUser(id)).toBe(true);
    expect(isStatementTrialUser(id)).toBe(false);
    expect(isPracticeUser(id)).toBe(true);
  });

  it("are told apart from every other kind of trial person", () => {
    for (const other of ["trial_abc123", "trial_own_abc123", "trial_probe_abc", "user_1", ""]) {
      expect(isPracticeUser(other)).toBe(false);
    }
    expect(isPracticeUser(null)).toBe(false);
    expect(isPracticeUser(undefined)).toBe(false);
    expect(id.startsWith("trial_probe_")).toBe(false);
  });

  it("belong to the owner whose hash they carry, and to nobody else", () => {
    expect(ownsPractice("owner_1", id)).toBe(true);
    expect(ownsPractice("owner_2", id)).toBe(false);
    expect(ownsPractice(null, id)).toBe(false);
    expect(ownsPractice("", id)).toBe(false);
  });

  it("are refused when they are not a practice id of that shape", () => {
    const stamp = ownerStamp("owner_1");
    for (const bad of [
      "trial_0123456789abcdef01234567",
      `${stamp}short`,
      `${stamp}${"A".repeat(24)}`,
      `${stamp}${"a".repeat(24)}x`,
      `${stamp}${"a".repeat(25)}`,
      42,
      null,
      undefined,
    ]) {
      expect(ownsPractice("owner_1", bad)).toBe(false);
    }
    // A made-up id with the right shape and someone else's stamp.
    expect(ownsPractice("owner_1", `${ownerStamp("owner_2")}${"a".repeat(24)}`)).toBe(false);
    // The right shape and the right stamp is accepted: whether it exists is another question.
    expect(ownsPractice("owner_1", `${stamp}${"a".repeat(24)}`)).toBe(true);
  });

  it("are new each time", () => {
    expect(newPracticeId("owner_1")).not.toBe(id);
  });
});
