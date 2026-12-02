import { describe, expect, it } from "vitest";
import { CANCEL_METHODS } from "@/config/cancel-methods";
import { MERCHANT_SEED } from "@/config/merchant-seed";
import { merchantMatches } from "@/detection/helpers";
import { cancelMethodOf } from "@/lib/prefill/load/merchant";

// What the company's own steps are matched on. Before: a whole-word match of any of its names INSIDE
// the merchant's name, so "YouTube TV" got YouTube Premium's steps and an OpenAI API charge got
// ChatGPT's. Now: the name, without its generic words, is one of the company's names (structure, not a
// list of products to leave out).
const before = (key: string) => CANCEL_METHODS.find((m) => merchantMatches(key, m.aliases)) ?? null;
const now = (key: string) => cancelMethodOf(key)?.merchant ?? null;

describe("cancelMethodOf: the differential against the old matching", () => {
  // Every name Jane has for a company in its own lists (the steps file and the directory seed).
  const names = [
    ...new Set([
      ...CANCEL_METHODS.flatMap((m) => [m.merchant.toLowerCase(), ...m.aliases]),
      ...MERCHANT_SEED.flatMap((m) => [m.key, m.name.toLowerCase(), ...m.aliases]),
    ]),
  ];
  const differences = names
    .flatMap((name) => {
      const was = before(name)?.merchant ?? null;
      const is = now(name);
      return was === is ? [] : [`${name} | ${was} | ${is}`];
    })
    .sort();

  it("every name the steps file gives a company still finds that company", () => {
    for (const m of CANCEL_METHODS) {
      for (const name of [m.merchant, ...m.aliases]) {
        expect(now(name.toLowerCase()), name).toBe(m.merchant);
      }
    }
  });

  it("differs from the old matching on exactly these names, each deliberate", () => {
    expect(differences).toEqual(
      [
        // Gained: the same name spelled another way (spacing, punctuation, a bracket).
        "claude pro (anthropic) | null | Claude Pro (Anthropic)",
        "instacart+ | null | Instacart+",
        "verizon (wireless) | null | Verizon (wireless)",
        "at&t (wireless) | null | AT&T (wireless)",
        "at&t (internet) | null | AT&T (internet)",
        "ring (ring protect) | null | Ring (Ring Protect)",
        "hbomax | null | HBO Max (Max)",
        "youtubepremium | null | YouTube Premium",
        "sirius xm | null | SiriusXM",
        "ny times | null | New York Times (digital)",
        "planetfitness | null | Planet Fitness",
        "peacocktv | null | Peacock",
        // Lost: the name is another product, not the one the company's steps are for (YouTube TV is
        // not YouTube Premium; Prime Video can be a subscription apart from Prime). The usual steps
        // show instead.
        "youtube tv | YouTube Premium | null",
        "amazon prime video | Amazon Prime | null",
      ].sort(),
    );
  });
});

// A self red-team: names that are the company, and names that only contain it, 40 or more each way.
describe("cancelMethodOf: the company, and only the company", () => {
  const SAME: [string, string][] = [
    ["netflix", "netflix"],
    ["netflix inc", "netflix"],
    ["netflix com", "netflix"],
    ["netflix subscription", "netflix"],
    ["netflix llc", "netflix"],
    ["spotify", "spotify"],
    ["openai chatgpt", "chatgpt"],
    ["openai chatgpt subscr", "chatgpt"],
    ["openai chatgpt subscription", "chatgpt"],
    ["peacock tv", "peacock"],
    ["peloton interactive", "peloton"],
    ["adobe systems", "adobe"],
    ["google youtube premium", "youtube"],
    ["duolingo plus", "duolingo"],
    ["spotify usa", "spotify"],
    ["spotify ab", "spotify"],
    ["hulu", "hulu"],
    ["hulu llc", "hulu"],
    ["hulu com", "hulu"],
    ["peacock", "peacock"],
    ["paramount+", "paramount"],
    ["youtube premium", "youtube"],
    ["youtube", "youtube"],
    ["the new york times", "new york"],
    ["nytimes", "new york"],
    ["nyt", "new york"],
    ["wall street journal", "wall street"],
    ["wsj", "wall street"],
    ["equinox", "equinox"],
    ["equinox membership", "equinox"],
    ["planet fitness", "planet fitness"],
    ["planet fitness inc", "planet fitness"],
    ["classpass", "classpass"],
    ["peloton", "peloton"],
    ["peloton membership", "peloton"],
    ["audible", "audible"],
    ["audible inc", "audible"],
    ["adobe", "adobe"],
    ["adobe inc", "adobe"],
    ["dropbox", "dropbox"],
    ["dropbox inc", "dropbox"],
    ["duolingo", "duolingo"],
    ["grammarly", "grammarly"],
    ["canva", "canva"],
    ["notion", "notion"],
    ["costco", "costco"],
    ["costco membership", "costco"],
    ["t mobile", "t-mobile"],
    ["t-mobile", "t-mobile"],
    ["linkedin", "linkedin"],
    ["patreon", "patreon"],
    ["calm", "calm"],
    ["headspace", "headspace"],
    ["noom", "noom"],
    ["tinder", "tinder"],
    ["bumble", "bumble"],
    ["hinge", "hinge"],
    ["chegg", "chegg"],
    ["siriusxm", "siriusxm"],
    ["sirius xm", "siriusxm"],
    ["xfinity", "xfinity"],
    ["comcast", "xfinity"],
    ["spectrum", "spectrum"],
    ["charter", "spectrum"],
    ["icloud", "icloud"],
    ["apple one", "apple one"],
  ];
  const OTHER = [
    "youtube tv",
    "youtube music",
    "youtube kids",
    "openai api",
    "openai api usage",
    "anthropic api",
    "anthropic console",
    "claude api",
    "costco gas",
    "costco wholesale",
    "costco travel",
    "costco photo",
    "adobe stock",
    "adobe fonts",
    "adobe acrobat sign",
    "spotify ads",
    "spotify podcasters",
    "netflix games",
    "netflix gift card",
    "netflix store",
    "hulu live tv",
    "disney cruise",
    "disney world",
    "disney store",
    "amazon fresh",
    "amazon marketplace",
    "amazon web services",
    "apple store",
    "apple card",
    "apple cash",
    "microsoft xbox",
    "microsoft store",
    "google ads",
    "google cloud",
    "calm waters spa",
    "crunch time cafe",
    "crunchbase",
    "hinge health",
    "bumble bee foods",
    "tinder box",
    "verizon visa",
    "verizon media",
    "comcast business",
    "comcast spotlight",
    "spectrum mobile",
    "spectrum brands",
    "charter oak",
    "xfinity mobile",
    "linkedin learning",
    "equinox hotels",
    "nyt cooking",
    "peloton bike repair",
    "dropbox sign",
    "planet fitness gift shop",
    "headspace health",
    "noom med",
    "grammarly business",
    "notion labs",
    "sq gym",
    "",
  ];

  it.each(SAME)("%s is the company's own name", (name, word) => {
    expect(now(name)?.toLowerCase(), name).toContain(word);
  });

  it("is 50 or more names that are the company, and 50 or more that only contain it", () => {
    expect(SAME.length).toBeGreaterThanOrEqual(50);
    expect(OTHER.length).toBeGreaterThanOrEqual(50);
  });

  it.each(OTHER)("%s only contains a company's name, so it gets none of its steps", (name) => {
    expect(now(name), name).toBeNull();
  });
});
