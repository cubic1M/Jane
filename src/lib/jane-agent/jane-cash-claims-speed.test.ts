import { describe, expect, it } from "vitest";
import { factsOnly } from "./claude";
import { GuardedText } from "./guarded-text";
import { janeCashClaims, janeCashKept } from "./jane-cash-claims";

// Spec step 298: the answer check reads an answer in the time its length takes, however it's
// written. A long word with no spaces can hold thousands of money units, touching claims or list
// questions, and the chat reads an answer again at every sentence end while it streams, then whole,
// then a blocked one sentence by sentence (factsOnly): none of that may walk back over the word
// once for each thing in it, nor read everything kept again for each sentence the cut keeps.

const OPENER = "Jane Cash isn't open yet.";
const flagged = (text: string, after = "") =>
  janeCashClaims(text, { after }).map((c) => c.sentence);
// The guardrails' split, which factsOnly cuts by (splitByGuardrails in @/lib/guardrails).
const sentencesOf = (text: string) =>
  text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
const within = (ms: number, read: () => void) => {
  const started = Date.now();
  read();
  expect(Date.now() - started).toBeLessThan(ms);
};

describe("a long word with no spaces", () => {
  it("is read in the time its length takes when it is full of money units", () => {
    within(2_000, () => {
      expect(flagged(`Jane Cash ${"dollars-".repeat(8_000)}x.`)).toEqual([]);
      expect(flagged(`${OPENER} It ${"cents/".repeat(8_000)}x.`)).toEqual([]);
      // An amount before a unit is still one, however long the run of figures.
      expect(flagged(`${OPENER} It adds ${"1,".repeat(20_000)}1 dollars.`)).toHaveLength(1);
    });
  });

  it("is read as quickly after a long word, when it is full of touching claims", () => {
    within(2_000, () => {
      expect(
        flagged(`Jane Cash is not ${"x".repeat(12_000)} insured${"-insured".repeat(8_000)}.`),
      ).toEqual([]);
      expect(
        flagged(`Jane Cash is ${"y".repeat(12_000)} ${"insured-x-".repeat(8_000)}`),
      ).toHaveLength(1);
    });
  });

  // Claims that touch are denied together: the first's word is walked back once for them all.
  it("is read as quickly when touching claims sit deep inside a long word", () => {
    const deep = `${"q-".repeat(8_000)}insured${"-insured".repeat(10_000)}`;
    within(2_000, () => {
      expect(flagged(`Jane Cash is not ${deep}.`)).toEqual([]);
      expect(flagged(`Jane Cash is ${deep}.`)).toHaveLength(1);
    });
  });

  it("is read as quickly when it is full of list questions", () => {
    within(2_000, () => {
      expect(
        flagged(
          `I can't say much about Jane Cash, including zz${"-if".repeat(20_000)}, whether it is FDIC insured.`,
        ),
      ).toEqual([]);
    });
  });
});

// The recheck's three answers (RC2-1), each under the answer limit (about 2,300 tokens of the
// 3,000 CHAT_CLAUDE_MAX_TOKENS allows), with a hundred short sentences after the long one.
const QUESTION = "is Jane Cash open?";
const ANSWERS = [
  `${OPENER} It ${"cents/".repeat(1_000)}x. ${"Ok. ".repeat(100)}`,
  `Jane Cash is not ${"x".repeat(3_000)} insured${"-insured".repeat(375)}. ${"Ok. ".repeat(100)}`,
  `Jane Cash can't say, including zz${"-if".repeat(2_000)}, whether it is FDIC insured. ${"Ok. ".repeat(100)}`,
];

describe("an answer read as the chat reads it", () => {
  // The guardrails read what is shown at every sentence end too, in their own time: only the answer
  // check's share is timed, at each sentence end while it streams, whole, and in the cut.
  it("is checked as it streams, whole and cut in the time its length takes", () => {
    let checking = 0;
    const timed = <T>(read: () => T): T => {
      const started = performance.now();
      try {
        return read();
      } finally {
        checking += performance.now() - started;
      }
    };
    for (const answer of ANSWERS) {
      const shown: string[] = [];
      const draft = new GuardedText(
        () => [],
        (text) => shown.push(text),
        "standard",
        (text) => timed(() => janeCashClaims(text, { after: QUESTION })).length === 0,
      );
      for (let at = 0; at < answer.length; at += 4) draft.push(answer.slice(at, at + 4));
      draft.finish();
      expect(draft.stoppedEarly()).toBe(false);
      expect(shown.join("")).toBe(answer);
      expect(timed(() => janeCashClaims(answer, { after: QUESTION }))).toEqual([]);
      const sentences = sentencesOf(answer);
      expect(timed(() => janeCashKept(answer, sentences, { after: QUESTION }))).toEqual(sentences);
    }
    expect(checking).toBeLessThan(2_000);
  });
});

// The same long words kept near the top of a blocked answer, above a claim the cut takes out.
const LONG = [
  `It ${"cents/".repeat(1_000)}x.`,
  `It is not ${"x".repeat(3_000)} insured${"-insured".repeat(375)}.`,
  `I can't say, including zz${"-if".repeat(2_000)}, whether it is FDIC insured.`,
];
const OKS = "Ok. ".repeat(100).trim();

describe("a blocked answer", () => {
  it("is cut (factsOnly) in the time its length takes, keeping what passes", () => {
    within(2_000, () => {
      for (const long of LONG) {
        const answer = `${OPENER} ${long} Jane Cash will be FDIC insured. ${OKS}`;
        expect(factsOnly(answer, [], "standard", () => true, QUESTION)).toBe(
          `${OPENER} ${long} ${OKS}`,
        );
      }
    });
  });
});

// A blocked answer of many short sentences after one that names Jane Cash, each read as following
// it: the cut reads each once, not everything kept before it again for each (about 3,000 tokens).
describe("a blocked answer of many sentences", () => {
  it("is cut (factsOnly) in the time its length takes", () => {
    const oks = "Ok. ".repeat(1_500).trim();
    within(2_000, () => {
      expect(
        factsOnly(`${OPENER} ${oks} Jane Cash will be FDIC insured.`, [], "standard", () => true),
      ).toBe(`${OPENER} ${oks}`);
    });
  });
});

// The cut reads each sentence once, carried on from the last one kept. It keeps what reading the
// question and everything kept before each sentence again, as the final check would read what is
// shown, keeps.
const keptByReadingAgain = (text: string, after: string) => {
  const inAnswer = new Set(janeCashClaims(text, { after }).map((c) => c.sentence));
  const kept: string[] = [];
  for (const sentence of sentencesOf(text)) {
    const afterKept = janeCashClaims([...kept, sentence].join("\n"), { after }).some(
      (c) => c.sentence === sentence,
    );
    if (!inAnswer.has(sentence) && !afterKept) kept.push(sentence);
  }
  return kept;
};

describe("the cut", () => {
  const answers = [
    "Jane Cash isn't open yet. They expect to open it on Oct 1, 2026. Your checking has $5,320.75.",
    "Jane Cash isn't open yet. Your savings will definitely earn $9,999.00. It opens Oct 1, 2026. Your checking has $5,320.75.",
    "Your checking has $5,320.75, and nothing has moved it lately. Jane Cash will pay you $9,999.00. It opens Oct 1, 2026.",
    "Jane Cash isn't open yet. It doesn't move money. It opens Oct 1, 2026. You'll save $9,999.00.",
    "Here's what it pays, as far as anyone has said so far:\n- $5,320.75 a year\n- Paid monthly, on the first\nYou'll save $9,999.00.",
    "It opens Oct 1, 2026. Your checking has $5,320.75, and nothing has moved it lately.",
    "Jane Cash opens Jan. 15. It will pay approx. $300 a year. Your checking has $5,320.75.",
    "Here's what's planned:\n1. A rate of 4%\n2. Your savings stay where they are\n3. FDIC insured\nAnything else?",
    "Jane Cash isn't open yet. Good question. Not announced yet. It will pay 4%. Your rent is due Friday.",
  ];
  const questions = [
    "",
    "what will Jane Cash pay?",
    "when does Jane Cash open?",
    "jane cash balance?",
  ];

  it.each(questions)("keeps what reading everything kept again keeps, after %j", (after) => {
    for (const text of answers) {
      expect(janeCashKept(text, sentencesOf(text), { after }), text).toEqual(
        keptByReadingAgain(text, after),
      );
    }
  });

  it("cuts what fails after what it keeps, where a sentence between them has gone", () => {
    // The promise has gone (the figure ledger fails it), so "It opens ..." would sit right under
    // Jane Cash.
    const [opener, , opens, checking] = sentencesOf(answers[1]);
    expect(janeCashKept(answers[1], [opener, opens, checking])).toEqual([opener, checking]);
  });

  it("cuts what the answer as a whole fails, where what named Jane Cash has gone", () => {
    const [checking, , opens] = sentencesOf(answers[2]);
    expect(janeCashKept(answers[2], [checking, opens])).toEqual([checking]);
  });
});
