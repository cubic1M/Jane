import { describe, expect, it } from "vitest";
import { GATE_ONE } from "@/config/gate-one";
import { checkOwnAiEntry } from "./gate-one-answers";

// What a founder's #6 entry may be (spec step 299): two whole numbers, yes no more than asked, and a
// real day that isn't in the future. Nothing else is taken: no names.

const NOW = new Date("2026-12-18T15:00:00Z");
const check = (asked: string, saidYes: string, askedOn: string) =>
  checkOwnAiEntry({ asked, saidYes, askedOn }, NOW);

describe("a #6 entry", () => {
  it("takes two whole numbers and a day", () => {
    expect(check("12", "4", "2026-12-01")).toEqual({
      ok: true,
      entry: { asked: 12, saidYes: 4, askedOn: "2026-12-01" },
    });
    expect(check(" 7 ", "7", "2026-12-18")).toEqual({
      ok: true,
      entry: { asked: 7, saidYes: 7, askedOn: "2026-12-18" },
    });
    expect(check("0", "0", "2026-12-18")).toMatchObject({ ok: true });
  });

  it("refuses anything but whole numbers within the config's most", () => {
    const most = GATE_ONE.ownAiMostAsked;
    for (const asked of ["", "1.5", "-1", "1e3", "ten", "12 people", String(most + 1)]) {
      expect(check(asked, "0", "2026-12-01"), asked).toEqual({
        ok: false,
        message: `People asked must be a whole number from 0 to ${most.toLocaleString("en-US")}.`,
      });
    }
    expect(check(String(most), String(most), "2026-12-01")).toMatchObject({ ok: true });
    expect(check("12", "4.0", "2026-12-01")).toEqual({
      ok: false,
      message: `Said yes must be a whole number from 0 to ${most.toLocaleString("en-US")}.`,
    });
  });

  it("refuses more yeses than people asked", () => {
    expect(check("3", "5", "2026-12-01")).toEqual({
      ok: false,
      message: "Said yes can't be more than people asked.",
    });
  });

  it("refuses a day that isn't real, and a day in the future", () => {
    // Year 0 too: no calendar has it, and Postgres can't store it as a date.
    for (const day of ["", "2026-02-30", "12/01/2026", "2026-12-1", "tomorrow", "0000-01-01"]) {
      expect(check("3", "1", day), day).toEqual({
        ok: false,
        message: "Date asked must be a real day, written YYYY-MM-DD.",
      });
    }
    expect(check("3", "1", "2026-12-19")).toEqual({
      ok: false,
      message: "Date asked can't be in the future.",
    });
  });

  it("takes any real day from 0001-01-01 on, the first Postgres stores", () => {
    expect(check("3", "1", "0001-01-01")).toEqual({
      ok: true,
      entry: { asked: 3, saidYes: 1, askedOn: "0001-01-01" },
    });
    expect(check("3", "1", "0000-12-31")).toMatchObject({ ok: false });
  });
});
