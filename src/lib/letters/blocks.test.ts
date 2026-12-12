import { describe, expect, it } from "vitest";
import {
  JANE_DETAILS,
  LETTER_DAYS,
  LETTER_REVIEWED_VERSION,
  LETTER_VERSION,
} from "@/config/letter";
import { lifeOf, verdictOf, type LetterLike } from "./check";

// Two blocks keep a letter from ever counting for a real vendor today, and each is pinned here the way
// REAL_ACCOUNT_ADVICE is: changing one is a deliberate edit of this file, in a PR a person reads. The
// rest of the check is proven with the blocks lifted by hand (the check itself never takes them from
// anywhere but src/config/letter.ts).

const letter: LetterLike = {
  revokedAt: null,
  expiresOn: new Date("2027-03-09T00:00:00Z"),
  templateVersion: LETTER_VERSION,
  agentLegalName: "",
};

describe("the two blocks", () => {
  it("no version of the words has been read by a lawyer", () => {
    expect(LETTER_REVIEWED_VERSION).toBeNull();
  });

  it("Jane has no legal company name, address, phone or email yet", () => {
    expect(JANE_DETAILS).toEqual({ legalName: "", address: "", phone: "", email: "" });
  });

  it("a letter counts for 90 days, the signing day being day 1", () => {
    expect(LETTER_DAYS).toBe(90);
  });

  it("with both blocks in place, no letter on any day is valid", () => {
    for (const today of ["2026-12-10", "2027-01-15", "2027-03-09"]) {
      for (const agentLegalName of ["", "Jane Inc."]) {
        expect(verdictOf({ ...letter, agentLegalName }, today)).not.toBe("valid");
      }
    }
  });

  it("says wording_unreviewed first, then no_legal_name, once the wording is read", () => {
    expect(verdictOf(letter, "2027-01-15")).toBe("wording_unreviewed");
    const gates = { reviewedVersion: LETTER_VERSION, legalName: "" };
    expect(verdictOf(letter, "2027-01-15", gates)).toBe("no_legal_name");
  });

  it("is valid only when the version was read and the letter names the company Jane is now", () => {
    const gates = { reviewedVersion: LETTER_VERSION, legalName: "Jane Inc." };
    const named = { ...letter, agentLegalName: "Jane Inc." };
    expect(verdictOf(named, "2027-01-15", gates)).toBe("valid");
    // Signed when no company was named: the words it was signed under do not name one.
    expect(verdictOf(letter, "2027-01-15", gates)).toBe("no_legal_name");
    // A company renamed since.
    expect(verdictOf({ ...named, agentLegalName: "Old Name" }, "2027-01-15", gates)).toBe(
      "no_legal_name",
    );
    // Another version of the words than the one that was read.
    expect(verdictOf({ ...named, templateVersion: "0" }, "2027-01-15", gates)).toBe(
      "wording_unreviewed",
    );
  });

  it("the last day counts and the day after does not, ended is ended, and a block never hides either", () => {
    const gates = { reviewedVersion: LETTER_VERSION, legalName: "Jane Inc." };
    const named = { ...letter, agentLegalName: "Jane Inc." };
    expect(verdictOf(named, "2027-03-09", gates)).toBe("valid");
    expect(verdictOf(named, "2027-03-10", gates)).toBe("expired");
    expect(verdictOf(named, "2027-03-10")).toBe("expired");
    const ended = { ...named, revokedAt: new Date("2027-01-02T10:00:00Z") };
    expect(verdictOf(ended, "2027-01-03", gates)).toBe("ended");
    expect(verdictOf({ ...ended, expiresOn: new Date("2027-01-01T00:00:00Z") }, "2027-03-01")).toBe(
      "ended",
    );
    expect(lifeOf(letter, "2027-03-09")).toBe("valid");
  });
});
