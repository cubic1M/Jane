import { afterEach, describe, expect, it, vi } from "vitest";
import { PERSON_IDS } from "@/config/people";
import { runDetectors } from "@/detectors";
import { forRealAccount, forTheBeta } from "@/lib/suggestions";
import { buildProfile, type ProfileInput } from "@/profile/build";
import { inputFor } from "@/profile/sample";
import { MADE_PEOPLE } from "./__fixtures__/detector-traps";
import { shiftMonths } from "./__fixtures__/change";

// Gate 3 for the suggestion cards: the same changes as change.test.ts, on the eight sample people
// and the made-up ones that fire the transaction readers.

const shown = (data: ProfileInput, advice: boolean): string[] =>
  runDetectors({ profile: buildProfile(data), data, advice })
    .filter((s) => advice || (forRealAccount(s) && forTheBeta([s]).length === 1))
    .map((s) => s.id)
    .sort();

afterEach(() => vi.useRealTimers());

const SAMPLE = PERSON_IDS.map((id) => ({ name: `sample person ${id}`, data: () => inputFor(id) }));
const MADE = Object.entries(MADE_PEOPLE).flatMap(([key, p]) =>
  (p.fires ?? []).map((f) => ({ key, ...f })),
);

describe("the same person at 3pm and at 7pm Pacific has the same suggestions", () => {
  const [threePm, sevenPm] = ["2026-11-12T23:00:00Z", "2026-11-13T03:00:00Z"].map(
    (s) => new Date(s),
  );
  for (const p of [...SAMPLE, ...MADE]) {
    for (const advice of [false, true]) {
      it(`${p.name}, advice ${advice}`, () => {
        const data = p.data();
        vi.useFakeTimers({ now: threePm });
        const afternoon = shown(data, advice);
        vi.setSystemTime(sevenPm);
        expect(shown(data, advice)).toEqual(afternoon);
      });
    }
  }
});

// The detectors that read charges and say a charge comes back (the ones with made-up people).
const READERS = new Set(Object.keys(MADE_PEOPLE));
const readersOf = (ids: string[]) => ids.filter((id) => READERS.has(id));

describe("charges at unrelated shops add no card that says a charge comes back", () => {
  const shops = (data: ProfileInput): ProfileInput => ({
    ...data,
    transactions: [
      ...data.transactions,
      ...[
        ["ZZ HARDWARE 0101", 4_317, 9],
        ["ZZ BOOKSHOP 0202", 2_864, 32],
        ["ZZ GARAGE 0303", 7_149, 55],
      ].map(([description, cents, ago]) => ({
        date: new Date(Date.parse(`${data.today}T00:00:00Z`) - Number(ago) * 86_400_000)
          .toISOString()
          .slice(0, 10),
        amountCents: Number(cents),
        description: String(description),
        pfc: null,
        accountId: data.accounts[0]!.id,
        merchantName: null,
      })),
    ],
  });
  for (const p of [...SAMPLE, ...MADE]) {
    it(p.name, () => {
      const data = p.data();
      const before = new Set(readersOf(shown(data, false)));
      expect(readersOf(shown(shops(data), false)).filter((id) => !before.has(id))).toEqual([]);
    });
  }
});

describe("taking away the charges takes away the card they made", () => {
  for (const p of MADE.filter((m) => !m.skips?.includes("remove"))) {
    it(`${p.key}: ${p.name}`, () => {
      const data = p.data();
      expect(shown(data, false)).toContain(p.key);
      expect(shown({ ...data, transactions: [] }, false)).not.toContain(p.key);
    });
  }
});

describe("moving every date by whole months leaves the same suggestions", () => {
  // Cards that follow the calendar (a tax deadline, a filing season) are tried across months in
  // the calendar sweep (src/sweep/calendar.integration.test.ts); these are the ones that must not.
  for (const months of [-12, 12]) {
    for (const p of MADE.filter((m) => !m.skips?.includes("shift"))) {
      it(`${p.key}: ${p.name}, ${months} months`, () => {
        const data = p.data();
        expect(readersOf(shown(shiftMonths(data, months), false))).toEqual(
          readersOf(shown(data, false)),
        );
      });
    }
  }
});
