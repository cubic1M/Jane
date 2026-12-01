import { describe, expect, it } from "vitest";
import { buildProfile, type ProfileInput } from "@/profile/build";
import { inputFor, SAMPLE_TODAY } from "@/profile/sample";
import { addDays } from "@/lib/dates";
import { cheaperPlansOf } from "./cover-facts";
import { DETECTORS } from "./index";

// Held-deploy 82739de, fault 1: a plan billed under two spellings ("OpenAI" and "ChatGPT") is one row
// on the Subscriptions page, and a card that names the service finds that row whichever spelling the
// newest charge has. Someone who pays only ChatGPT still gets the cheaper-plan card.

type Spelling = { description: string; merchantName: string | null };
const CHATGPT: Spelling = { description: "CHATGPT SUBSCRIPTION", merchantName: "ChatGPT" };
const OPENAI: Spelling = { description: "OPENAI *CHATGPT SUBSCR", merchantName: "OpenAI" };
const NETFLIX: Spelling = { description: "NETFLIX.COM", merchantName: "Netflix" };
const NETFLIX_INC: Spelling = { description: "NETFLIX INC", merchantName: null };

function person(spellings: readonly Spelling[], cents: number, pfc: string): ProfileInput {
  const base = inputFor("renter");
  const accountId = base.accounts.find((a) => a.type === "credit")?.id ?? base.accounts[0]!.id;
  return {
    ...base,
    liabilities: [],
    transactions: spellings.map((s, i) => ({
      date: addDays(SAMPLE_TODAY, -(spellings.length - 1 - i) * 30),
      amountCents: cents,
      description: s.description,
      merchantName: s.merchantName,
      pfc,
      accountId,
    })),
  };
}

const card = (data: ProfileInput) =>
  DETECTORS.find((d) => d.capability === "subscriptions" && d.topic === "cheaper_tier")!.detect({
    profile: buildProfile(data),
    data,
    advice: false,
  });

describe("a cheaper plan is found whichever spelling the charges have", () => {
  const cases: [string, Spelling[], number, string, string][] = [
    [
      "ChatGPT then OpenAI",
      [CHATGPT, CHATGPT, CHATGPT, OPENAI, OPENAI, OPENAI],
      2_000,
      "GENERAL_SERVICES_OTHER_GENERAL_SERVICES",
      "ChatGPT",
    ],
    [
      "mostly ChatGPT, the newest two OpenAI",
      [CHATGPT, CHATGPT, CHATGPT, CHATGPT, OPENAI, OPENAI],
      2_000,
      "GENERAL_SERVICES_OTHER_GENERAL_SERVICES",
      "ChatGPT",
    ],
    [
      "five charges as ChatGPT, the newest one as OpenAI",
      [CHATGPT, CHATGPT, CHATGPT, CHATGPT, CHATGPT, OPENAI],
      2_000,
      "GENERAL_SERVICES_OTHER_GENERAL_SERVICES",
      "ChatGPT",
    ],
    [
      "OpenAI then ChatGPT",
      [OPENAI, OPENAI, OPENAI, CHATGPT, CHATGPT, CHATGPT],
      2_000,
      "GENERAL_SERVICES_OTHER_GENERAL_SERVICES",
      "ChatGPT",
    ],
    [
      "only OpenAI",
      [OPENAI, OPENAI, OPENAI, OPENAI],
      2_000,
      "GENERAL_SERVICES_OTHER_GENERAL_SERVICES",
      "ChatGPT",
    ],
    [
      "only ChatGPT",
      [CHATGPT, CHATGPT, CHATGPT, CHATGPT],
      2_000,
      "GENERAL_SERVICES_OTHER_GENERAL_SERVICES",
      "ChatGPT",
    ],
    [
      "Netflix under two names",
      [NETFLIX, NETFLIX_INC, NETFLIX, NETFLIX_INC],
      1_799,
      "ENTERTAINMENT_TV_AND_MOVIES",
      "Netflix",
    ],
  ];
  for (const [name, spellings, cents, pfc, service] of cases) {
    it(name, () => {
      const data = person(spellings, cents, pfc);
      expect(cheaperPlansOf(data).map((p) => p.service)).toEqual([service]);
      expect(card(data)).not.toBeNull();
    });
  }

  it("does not take an OpenAI API usage row for the ChatGPT plan", () => {
    // $20 a month of API usage (a developer's bill), not the subscription.
    const api: Spelling = { description: "OPENAI API USAGE", merchantName: "OpenAI" };
    const data = person(
      [api, api, api, api, api],
      2_000,
      "GENERAL_SERVICES_OTHER_GENERAL_SERVICES",
    );
    expect(cheaperPlansOf(data)).toEqual([]);
  });

  it("still says nothing for one charge", () => {
    expect(
      cheaperPlansOf(person([OPENAI], 2_000, "GENERAL_SERVICES_OTHER_GENERAL_SERVICES")),
    ).toEqual([]);
  });
});
