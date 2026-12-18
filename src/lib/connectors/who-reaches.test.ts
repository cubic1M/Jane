import { beforeEach, describe, expect, it, vi } from "vitest";

// Who reaches which adapter (spec step 309, item 5), with every lock in code opened here and only
// here, to show what each one guards: whatever the locks say, a trial person gets only a twin that
// calls nobody, sample data never reaches a real adapter, and a real person never reaches a twin or
// a sandbox. The locks are mocked; the code holds every one shut (registry.test.ts,
// src/gates/money-switches.test.ts).

const locks = vi.hoisted(() => ({
  core: { production: false, local: true } as unknown,
  real: [] as string[],
  money: false,
  trading: false,
  review: false,
  actions: false,
}));
vi.mock("@/config/real-money", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/real-money")>()),
  get PERMISSION_CORE() {
    return locks.core;
  },
  get REAL_CONNECTORS() {
    return locks.real;
  },
  get REAL_MONEY_MOVEMENT() {
    return locks.money;
  },
  get REAL_TRADING() {
    return locks.trading;
  },
  get HUMAN_REVIEW_READY() {
    return locks.review;
  },
}));
vi.mock("@/config/concierge", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/config/concierge")>();
  return {
    ...original,
    CONCIERGE_ACTIONS: {
      get realAccounts() {
        return locks.actions;
      },
      demo: true,
    },
  };
});

import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { fakeConnector, fakeSandbox, fakeTwin } from "./__fixtures__/connectors";
import { whyUnavailable, type Unavailable } from "./registry";
import type { Connector } from "./types";

const LOCAL = { NODE_ENV: "test" };
const people = {
  trial: { userId: "trial_abc", sampleData: true },
  // A trial id whose data doesn't read as sample data (a bank row that isn't the demo's): the id
  // alone says "trial_", the data says real, so not even a twin.
  trialOnRealData: { userId: "trial_abc", sampleData: false },
  ownStatement: { userId: "trial_own_abc", sampleData: false },
  sample: { userId: "user_demo", sampleData: true },
  real: { userId: "user_real", sampleData: false },
};
const adapters = {
  twin: fakeTwin().connector,
  sandbox: fakeSandbox().connector,
  real: fakeConnector({ id: "fake_transfers" }).connector,
};

function allOpen() {
  locks.core = { production: false, local: true };
  locks.real = ["fake_transfers", "fake_orders", "fake_advice"];
  locks.money = true;
  locks.trading = true;
  locks.review = true;
  locks.actions = true;
}

beforeEach(() => {
  vi.unstubAllEnvs();
  for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
  allOpen();
});

describe("who reaches which adapter, with every lock open", () => {
  // null: reached. Rows are people, columns adapters.
  const expected: Record<keyof typeof people, Record<keyof typeof adapters, string | null>> = {
    trial: { twin: null, sandbox: "trial", real: "trial" },
    trialOnRealData: { twin: "trial", sandbox: "trial", real: "trial" },
    ownStatement: { twin: "trial", sandbox: "trial", real: "trial" },
    sample: { twin: null, sandbox: null, real: "real_for_real" },
    real: { twin: "sandbox_for_samples", sandbox: "sandbox_for_samples", real: null },
  };
  for (const [who, row] of Object.entries(expected)) {
    for (const [adapter, why] of Object.entries(row)) {
      it(`${who} and the ${adapter} adapter: ${why ?? "reached"}`, () => {
        const person = people[who as keyof typeof people];
        const connector = adapters[adapter as keyof typeof adapters];
        expect(whyUnavailable(connector, person, LOCAL)).toBe(why);
        // An AI proposing it changes nothing about who it reaches.
        if (why !== null) {
          expect(whyUnavailable(connector, { ...person, proposedByAi: true }, LOCAL)).toBe(why);
        }
      });
    }
  }
});

describe("who reaches which adapter, with every lock shut, as the code stands", () => {
  // Who the person is comes before any switch: the wrong person gets the same answer as with every
  // lock open, and whoever it would be open to is told it's off.
  const expected: Record<keyof typeof people, Record<keyof typeof adapters, string>> = {
    trial: { twin: "off", sandbox: "trial", real: "trial" },
    trialOnRealData: { twin: "trial", sandbox: "trial", real: "trial" },
    ownStatement: { twin: "trial", sandbox: "trial", real: "trial" },
    sample: { twin: "off", sandbox: "off", real: "real_for_real" },
    real: { twin: "sandbox_for_samples", sandbox: "sandbox_for_samples", real: "off" },
  };
  for (const [who, row] of Object.entries(expected)) {
    for (const [adapter, why] of Object.entries(row)) {
      it(`${who} and the ${adapter} adapter: ${why}`, () => {
        locks.core = undefined;
        locks.real = [];
        locks.money = false;
        locks.trading = false;
        locks.review = false;
        locks.actions = false;
        const person = people[who as keyof typeof people];
        const connector = adapters[adapter as keyof typeof adapters];
        expect(whyUnavailable(connector, person, LOCAL)).toBe(why);
        // The kill switch on top changes nothing for the wrong person.
        vi.stubEnv("KILL_CONNECTORS", "1");
        expect(whyUnavailable(connector, person, LOCAL)).toBe(why);
      });
    }
  }
});

describe("a real person and a real adapter: each lock shut on its own", () => {
  const money = adapters.real;
  const orders = fakeConnector({ id: "fake_orders", movesMoney: false, trades: true }).connector;
  const advice = fakeConnector({
    id: "fake_advice",
    movesMoney: false,
    recommends: "investment",
  }).connector;

  // Each lock, the adapter it guards, and what whyUnavailable says once it alone is shut.
  const SHUT: [string, () => void, Connector, Unavailable][] = [
    [
      "the core's switch",
      () => void (locks.core = { production: true, local: false }),
      money,
      "off",
    ],
    ["REAL_CONNECTORS", () => void (locks.real = []), money, "switched_off"],
    [
      "CONCIERGE_ACTIONS.realAccounts",
      () => void (locks.actions = false),
      money,
      "no_real_actions",
    ],
    ["REAL_MONEY_MOVEMENT", () => void (locks.money = false), money, "no_real_money"],
    ["REAL_TRADING", () => void (locks.trading = false), orders, "no_real_trading"],
    ["HUMAN_REVIEW_READY", () => void (locks.review = false), advice, "needs_review"],
    ["KILL_CONNECTORS", () => void vi.stubEnv("KILL_CONNECTORS", "1"), money, "killed"],
  ];

  it.each(SHUT)("%s", (_name, shut, connector, why) => {
    expect(whyUnavailable(connector, people.real, LOCAL)).toBeNull();
    shut();
    expect(whyUnavailable(connector, people.real, LOCAL)).toBe(why);
  });

  it("CONNECTORS_KILLED, by id", () => {
    expect(
      whyUnavailable(money, people.real, { ...LOCAL, CONNECTORS_KILLED: "fake_transfers" }),
    ).toBe("killed");
  });

  it("an AI's proposed buy waits for a qualified reviewer, for a real person only", () => {
    locks.review = false;
    expect(whyUnavailable(orders, { ...people.real, proposedByAi: true }, LOCAL)).toBe(
      "needs_review",
    );
    // The person's own order isn't a recommendation; a transfer an AI proposes isn't a buy.
    expect(whyUnavailable(orders, people.real, LOCAL)).toBeNull();
    expect(whyUnavailable(money, { ...people.real, proposedByAi: true }, LOCAL)).toBeNull();
    // Sample data is nobody's real money: an AI's proposed buy in the sandbox is allowed.
    const sandboxOrders = fakeSandbox({ id: "fake_sandbox_orders", trades: true }).connector;
    expect(whyUnavailable(sandboxOrders, { ...people.sample, proposedByAi: true }, LOCAL)).toBe(
      null,
    );
  });
});
