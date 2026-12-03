import { describe, expect, it } from "vitest";
import { SAME_CHARGE_SHARE, STOP_GRACE_DAYS } from "@/config/outcomes";
import { CARD, NETFLIX, input, monthly, plaidStream } from "@/detection/__fixtures__/build";
import { detect } from "@/detection/detect";
import type { Watch } from "@/detectors/contract";
import { cancelLine, sinceRule } from "@/lib/prefill/check-line";
import { tellsThemToAct } from "@/lib/real-account-text";
import {
  chargeFacts,
  verifyWatch,
  watchOfFinding,
  type Coverage,
  type OutcomeTx,
} from "@/planning/outcomes";

// The cancel sheet's done line, from the detector's and the watch's own output: a seeded person with
// a monthly Netflix charge, the finding the detector makes from it, the watch recordFindingDone
// leaves on it, and what that watch says on different days. Nothing here is a hand-written shape.

const charges = monthly(8, 1549, { ...NETFLIX, accountId: CARD.id }).map((t) => ({
  ...t,
  plaidTransactionId: `plaid_${t.id}`,
}));
const person = input({
  transactions: charges,
  recurringStreams: [plaidStream({ transactionIds: charges.map((t) => t.plaidTransactionId!) })],
});
const finding = detect(person).find((c) => c.type === "subscription_review");
const watch = watchOfFinding(finding!.type, finding!.evidence) as Extract<
  Watch,
  { kind: "charge_stops" }
>;
const history: OutcomeTx[] = person.transactions.map((t) => ({
  id: t.id,
  date: t.date,
  amountCents: t.amountCents,
  description: t.description,
  pfc: t.pfcDetailed,
  accountId: t.accountId,
}));
const LAST = history.at(-1)!.date; // the last charge, on the detector's own day
const add = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const DONE = add(LAST, 1);
const DUE = add(LAST, Math.round(365 / watch.payees[0].perYear));
const READY = add(DUE, STOP_GRACE_DAYS + 1);
const covered = (day: string): Coverage => ({ [CARD.id]: day });
const later = (day: string, cents = 1549): OutcomeTx => ({
  id: `after-${day}`,
  date: day,
  amountCents: cents,
  description: history[0].description,
  pfc: null,
  accountId: CARD.id,
});
const line = (
  facts: ReturnType<typeof chargeFacts>,
  over: {
    who?: string | null;
    via?: "apple" | "google" | "direct";
    descriptor?: string | null;
  } = {},
) => cancelLine(facts, { doneOn: DONE, who: "Netflix", via: "direct", ...over });
const about = (asOf: string, coveredThrough: Coverage) => ({
  startedOn: DONE,
  asOf,
  coveredThrough,
});

describe("the watch the detector leaves on a cancelled subscription", () => {
  it("is a charge_stops watch on the stream's own charge", () => {
    expect(watch.kind).toBe("charge_stops");
    expect(watch.payees[0]).toMatchObject({ amountCents: 1549, perYear: 12 });
  });
});

describe("what the done line says, day by day", () => {
  it("while the statements stop before the next charge was due: too early, and says what can show it", () => {
    const facts = chargeFacts(watch, about(add(DUE, 2), covered(add(DUE, 2))), history);
    expect(facts[0].state).toBe("too_early");
    const said = line(facts);
    expect(said).toMatch(/^Too early to tell\./);
    expect(said).toContain("Netflix");
    expect(said).not.toMatch(/worked|confirmed|cancelled|no charge/i);
  });

  it("says how far the statements reach when they stop short of the day it can be checked", () => {
    const facts = chargeFacts(watch, about(READY, covered(add(DUE, 1))), history);
    expect(line(facts)).toMatch(/Your statements reach/);
  });

  it("with a statement past the due day plus the grace days and no charge: none since", () => {
    const asOf = add(READY, 1);
    const facts = chargeFacts(watch, about(asOf, covered(asOf)), history);
    expect(facts[0].state).toBe("none_since");
    expect(line(facts)).toMatch(/^No charge from Netflix since [A-Z][a-z]{2} \d{1,2}, \d{4}\.$/);
  });

  it("a charge dated after the done day is the only thing that says it did not work", () => {
    const asOf = add(READY, 5);
    const facts = chargeFacts(watch, about(asOf, covered(asOf)), [...history, later(DUE)]);
    expect(facts[0].state).toBe("charged");
    expect(line(facts)).toMatch(
      /^Netflix charged \$15\.49 again on [A-Z][a-z]{2} \d{1,2}, \d{4}\.$/,
    );
  });

  it("a charge on the done day itself is not after it", () => {
    const asOf = add(READY, 5);
    const facts = chargeFacts(watch, about(asOf, covered(asOf)), [...history, later(DONE)]);
    expect(facts[0].state).toBe("none_since");
  });

  it("a much smaller charge from the same payee is not the charge coming back", () => {
    const asOf = add(READY, 5);
    const small = later(DUE, Math.floor(1549 * SAME_CHARGE_SHARE) - 1);
    expect(chargeFacts(watch, about(asOf, covered(asOf)), [...history, small])[0].state).toBe(
      "none_since",
    );
  });

  it("a yearly plan says there is nothing to compare for months, not 'too early to tell'", () => {
    const yearly = { ...watch, payees: [{ ...watch.payees[0], perYear: 1 }] };
    const facts = chargeFacts(yearly, about(add(DONE, 3), covered(add(DONE, 3))), history);
    expect(line(facts)).toMatch(/bills about once a year; the next charge is due about/);
  });

  it("billed through an app store: the facts are for ONE line, named as the statement shows it, hedged", () => {
    const asOf = add(READY, 5);
    const facts = chargeFacts(watch, about(asOf, covered(asOf)), [...history, later(DUE)]);
    const said = line(facts, { via: "apple", descriptor: "APPLE.COM/BILL" });
    expect(said).toMatch(
      /^A charge of \$15\.49 came on [A-Z][a-z]{2} \d{1,2}, \d{4} on the line your statement shows as “APPLE\.COM\/BILL”\./,
    );
    expect(said).toContain("That line bills several things, so it may not be this subscription.");
    // Never "Apple" as a whole.
    expect(said).not.toMatch(/Apple charged|from Apple/);
    const none = chargeFacts(watch, about(add(READY, 1), covered(add(READY, 1))), history);
    expect(line(none, { via: "google", descriptor: "GOOGLE *Peacock" })).toMatch(
      /^No charge since [A-Z][a-z]{2} \d{1,2}, \d{4} on the line your statement shows as “GOOGLE \*Peacock”\. That line bills several things/,
    );
    const early = chargeFacts(watch, about(add(DUE, 2), covered(add(DUE, 2))), history);
    expect(line(early, { via: "apple", descriptor: "ITUNES.COM/BILL" })).toMatch(
      /^Too early to tell\. The next charge on the line your statement shows as “ITUNES\.COM\/BILL” was due about/,
    );
  });

  it("a charge under the 50% rule is said to be there, not hidden: 'well under the usual'", () => {
    const asOf = add(READY, 5);
    const small = later(add(DONE, 3), 200);
    const none = chargeFacts(watch, about(asOf, covered(asOf)), [...history, small]);
    expect(none[0].state).toBe("none_since");
    expect(line(none)).toMatch(
      /^No charge of the usual size from Netflix since [A-Z][a-z]{2} \d{1,2}, \d{4}\. Netflix charged \$2\.00 on [A-Z][a-z]{2} \d{1,2}, \d{4}, well under the usual \$15\.49\.$/,
    );
    // On an app-store line the same: never "No charge since" followed by a charge.
    const store = line(none, { via: "apple", descriptor: "APPLE.COM/BILL" });
    expect(store).toMatch(/^No charge of the usual size since /);
    expect(store).toContain("well under the usual $15.49.");
    // Too early, with the small charge in: said too.
    const early = chargeFacts(watch, about(add(DUE, 2), covered(add(DUE, 2))), [...history, small]);
    expect(line(early)).toContain("well under the usual $15.49.");
  });

  it("a line with no small charge keeps the plain words", () => {
    const asOf = add(READY, 5);
    expect(line(chargeFacts(watch, about(asOf, covered(asOf)), history))).toMatch(
      /^No charge from Netflix since/,
    );
  });

  it("with nothing before the done day to count from, it says it cannot compare", () => {
    const facts = chargeFacts(watch, about(add(READY, 1), covered(add(READY, 1))), []);
    expect(facts[0].state).toBe("no_history");
    expect(line(facts)).toMatch(/no earlier charge to compare/);
  });
});

describe("the facts agree with the nightly check on every day of the watch", () => {
  const ending = (facts: ReturnType<typeof chargeFacts>) => facts[0].state;
  const scenarios: [string, OutcomeTx[]][] = [
    ["no later charge", history],
    ["it came back on the due day", [...history, later(DUE)]],
    ["it came back a week late", [...history, later(add(DUE, 7))]],
  ];
  for (const [name, txs] of scenarios) {
    it(`${name}: confirmed is none_since, not_seen is charged, waiting is too_early`, () => {
      for (let day = 0; day < 110; day++) {
        const asOf = add(DONE, day);
        const cover = covered(asOf);
        const check = verifyWatch(
          watch,
          { startedOn: DONE, asOf, expectedCents: 18_588, coveredThrough: cover },
          txs.filter((t) => t.date <= asOf),
        );
        const state = ending(
          chargeFacts(
            watch,
            about(asOf, cover),
            txs.filter((t) => t.date <= asOf),
          ),
        );
        if (check.status === "confirmed" || check.status === "partial") {
          expect(state, `${asOf}`).toBe("none_since");
        } else if (check.status === "not_seen" && check.evidence.length > 0) {
          expect(state, `${asOf}`).toBe("charged");
        } else if (check.status === "waiting") {
          expect(state, `${asOf}`).toBe("too_early");
        }
      }
    });
  }
});

describe("the words", () => {
  it("name the rule that decides 'since' from config, and the sentence reads as a fact", () => {
    const rule = sinceRule(DONE);
    expect(rule).toContain(`${Math.round(SAME_CHARGE_SHARE * 100)}%`);
    expect(rule).toContain(`${STOP_GRACE_DAYS} days`);
    expect(rule).toMatch(/dated after/);
  });

  it("never promise, never say it worked, never tell the person to act", () => {
    const asOf = add(READY, 5);
    const states = [
      chargeFacts(watch, about(add(DUE, 2), covered(add(DUE, 2))), history),
      chargeFacts(watch, about(asOf, covered(asOf)), history),
      chargeFacts(watch, about(asOf, covered(asOf)), [...history, later(DUE)]),
      chargeFacts(watch, about(asOf, covered(asOf)), []),
    ];
    for (const facts of states) {
      for (const text of [line(facts), line(facts, { via: "apple" }), sinceRule(DONE)]) {
        expect(text).not.toMatch(
          /\b(?:Jane will|we will|we'll|we'll check|worked|confirmed|success)/i,
        );
        expect(tellsThemToAct(text), text).toBe(false);
      }
    }
  });

  it("is a transaction line only: no description from the bank appears in it", () => {
    const asOf = add(READY, 5);
    const said = line(chargeFacts(watch, about(asOf, covered(asOf)), [...history, later(DUE)]));
    expect(said).not.toContain("NETFLIX.COM");
  });
});
