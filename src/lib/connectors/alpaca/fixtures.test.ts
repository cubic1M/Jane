import { describe, expect, it } from "vitest";
import { ALPACA_FIXTURES, recordedAbout, type FixtureName } from "../contract/alpaca";
import { cleaned, shapeMismatches, type Spec } from "../contract/shape";
import { TEST_KEYS, answer, eventsOf, fixtureFile, fixtureFiles } from "./__fixtures__";
import {
  parseAccount,
  parseOrder,
  parseOwnerName,
  parseRelationship,
  parseSweepStatus,
  parseTiers,
  parseTransfer,
} from "./api";
import { StreamLines } from "./events";

// The fixtures Alpaca's sandbox adapter is tested on (spec step 302): shaped from Alpaca's
// documented examples until a founder's recorded run replaces them. Each says so in its first
// lines (shaped: the page and its date; recorded: the run's day), holds only fields Jane reads,
// and never a key, a tax id, a date of birth or a rate. Nothing here pins a value only Alpaca's
// examples have (a name, a tier, a first status): a recording must pass as it is.

const NAMES = Object.keys(ALPACA_FIXTURES) as FixtureName[];
const DOCS =
  /\(https:\/\/docs\.alpaca\.markets\/us\/(docs|reference)\/[a-z0-9-]+, updated 2026-\d\d-\d\d\)/;
const SHAPED = /^Shaped from Alpaca's documented (example|examples|schema), not recorded: /;
const shaped = (name: FixtureName) => SHAPED.test(fixtureFile(name).about);
// What the contract run writes, for the day it ran.
const recorded = (about: string) => {
  const day = /\d{4}-\d\d-\d\d/.exec(about)?.[0];
  return day !== undefined && about === recordedAbout(day);
};
// The statuses each answer can have, as Alpaca's pages list them (read 2026-12-18).
const ACCOUNT_STATUSES = [
  ...["INACTIVE", "PAPER_ONLY", "ONBOARDING", "SUBMITTED", "SUBMISSION_FAILED"],
  ...["ACTION_REQUIRED", "ACCOUNT_UPDATED", "APPROVAL_PENDING", "APPROVED", "REJECTED"],
  ...["ACTIVE", "ACCOUNT_CLOSED"],
];
const BANK_STATUSES = [
  ...["QUEUED", "CANCEL_REQUESTED", "CANCEL_SENT", "CANCEL_FAILED", "PENDING"],
  ...["SENT_TO_CLEARING", "APPROVED", "CANCELED", "REJECTED"],
];
const TRANSFER_STATUSES = [
  ...["QUEUED", "APPROVAL_PENDING", "PENDING", "SENT_TO_CLEARING", "REJECTED", "CANCELED"],
  ...["APPROVED", "COMPLETE", "RETURNED", "EXPIRED"],
];

describe("Alpaca's fixtures", () => {
  it("are exactly the answers the contract run records, one file each", () => {
    expect(fixtureFiles().sort()).toEqual(NAMES.map((name) => `${name}.json`).sort());
  });

  it("each say first what they are: shaped from a named, dated doc page and replaced by a founder's run, or recorded by that run", () => {
    for (const name of NAMES) {
      const file = fixtureFile(name);
      expect(Object.keys(file)[0], name).toBe("about");
      if (!shaped(name)) {
        expect(recorded(file.about), name).toBe(true);
        continue;
      }
      expect(file.about, name).toMatch(DOCS);
      expect(file.about, name).toContain("read 2026-12-18");
      expect(file.about, name).toContain(
        "Replaced by a founder's recorded run (CONNECTOR_RECORD=1 npm run connectors:contract).",
      );
    }
  });

  it("would take the contract run's recording as it writes it, and nothing else unnamed", () => {
    expect(recorded(recordedAbout("2027-01-05"))).toBe(true);
    expect(recordedAbout("2027-01-05")).not.toMatch(SHAPED);
    expect(recorded(`${recordedAbout("2027-01-05")} And more.`)).toBe(false);
    expect(recorded("Made up by hand on 2027-01-05.")).toBe(false);
  });

  it("are honest where the docs show no example, while they are shaped from the docs", () => {
    const notes: [FixtureName, string][] = [
      ["order-accepted", "The docs show no example of a buy by dollar amount (notional)"],
      ["apr-tiers", "The page says the answer may be none and shows no example of none."],
      ["account-action-required", "no documented example shows that status"],
      [
        "account-sweep-pending",
        "no documented example shows Update an Account's answer to an enrollment",
      ],
    ];
    for (const [name, note] of notes) {
      if (shaped(name)) expect(fixtureFile(name).about, name).toContain(note);
    }
  });

  it("hold only fields Jane reads, in the shape it reads them", () => {
    for (const name of NAMES) {
      const fixture: { spec: Spec; list?: true; events?: true } = ALPACA_FIXTURES[name];
      const file = fixtureFile(name);
      const items = fixture.events
        ? file.events!
        : fixture.list
          ? (file.response as unknown[])
          : null;
      if (items) {
        expect(items.length, name).toBeGreaterThan(0);
        for (const item of items) {
          expect(shapeMismatches(item, fixture.spec), name).toEqual([]);
          expect(cleaned(item, fixture.spec), name).toEqual(item);
        }
      } else {
        expect(shapeMismatches(file.response, fixture.spec), name).toEqual([]);
        expect(cleaned(file.response, fixture.spec), name).toEqual(file.response);
      }
    }
  });

  it("hold no key, tax id, date of birth, rate, coverage figure or address", () => {
    for (const name of NAMES) {
      const { about: _about, ...data } = fixtureFile(name);
      const text = JSON.stringify(data);
      for (const key of Object.values(TEST_KEYS)) expect(text, name).not.toContain(key);
      expect(text, name).not.toMatch(
        /key|secret|token|authorization|tax_id|date_of_birth|\d{3}-\d\d-\d{4}|rate|apr"|bps|250,?000|@|street|postal|reason/i,
      );
    }
  });

  it("are read by the adapter's own parsers, into what each file itself holds", () => {
    // Statuses from the lists Alpaca documents, never one example's first status.
    expect(ACCOUNT_STATUSES).toContain(parseAccount(answer("account-created")).status);
    // The contract run keeps this one only when Alpaca answered with it.
    expect(parseAccount(answer("account-action-required")).status).toBe("ACTION_REQUIRED");
    expect(ACCOUNT_STATUSES).toContain(parseAccount(answer("account-extended")).status);
    const { identity } = answer<{ identity: { given_name: string; family_name: string } }>(
      "account-extended",
    );
    expect(parseOwnerName(answer("account-extended"))).toBe(
      `${identity.given_name} ${identity.family_name}`,
    );
    expect(BANK_STATUSES).toContain(parseRelationship(answer("ach-relationship")).status);
    expect(TRANSFER_STATUSES).toContain(parseTransfer(answer("transfer-queued")).status);
    const listed = answer<{ id: string; status: string }[]>("transfers-list");
    expect(listed.map(parseTransfer)).toEqual(
      listed.map(({ id, status }) => ({ id, status: status.toUpperCase() })),
    );
    expect(parseOrder(answer("order-accepted")).status).toMatch(/^[a-z_]+$/);
    const { filled_qty: filled } = answer<{ filled_qty?: unknown }>("order-accepted");
    expect(parseOrder(answer("order-accepted")).filledQty).toBe(
      typeof filled === "string" ? Number(filled) : null,
    );
    const { apr_tiers: tiers } = answer<{ apr_tiers: { name: string; is_default?: boolean }[] }>(
      "apr-tiers",
    );
    expect(parseTiers(answer("apr-tiers"))).toEqual(
      tiers.map((tier) => ({ name: tier.name, isDefault: tier.is_default === true })),
    );
    expect(parseSweepStatus(answer("account-sweep-pending"))).toBe(
      answer<{ cash_interest: { USD: { status: string } } }>(
        "account-sweep-pending",
      ).cash_interest.USD.status.toUpperCase(),
    );
  });

  it("make streams the adapter reads, each event with a ULID", () => {
    const ids = {
      "events-accounts": "event_ulid",
      "events-funding": "event_id",
      "events-trades": "event_id",
    };
    for (const [name, field] of Object.entries(ids) as [FixtureName, string][]) {
      const events = eventsOf(name);
      const lines = new StreamLines();
      const items = lines.push(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""));
      expect(
        items.map((item) => item.kind),
        name,
      ).toEqual(events.map(() => "event"));
      for (const event of events) expect(event[field], name).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    }
  });
});
