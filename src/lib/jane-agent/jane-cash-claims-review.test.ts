import { describe, expect, it } from "vitest";
import { janeCashClaims, namesJaneCash } from "./jane-cash-claims";

// Spec step 298, the answer check, as the review of 2026-12-18 left it: the wordings that got
// through, the honest answers that didn't, and the rules no test held.

const OPENER = "Jane Cash isn't open yet.";
const WHEN = "when does Jane Cash open?";
const flagged = (text: string, after = "") =>
  janeCashClaims(text, { after }).map((c) => c.sentence);
const why = (text: string, after = "") => janeCashClaims(text, { after }).map((c) => c.why);

describe("a month or a season said of Jane Cash", () => {
  it.each([
    "Jane Cash is planned for April.",
    "Jane Cash is slated for March.",
    "Jane Cash has a March target.",
    "Jane Cash is scheduled for January.",
    "Jane Cash is set for an August release.",
    "Jane Cash is due to open between April and June.",
    "Jane Cash opens the first week of April.",
    "Jane Cash is planned for spring.",
    "Jane Cash is planned for the summer.",
    "Jane Cash is planned for the spring.",
    "Jane Cash is planned for December.",
    "Jane Cash is targeting an April launch.",
    "Jane Cash is targeting April.",
    "Jane Cash could open as early as April.",
    "Jane Cash is on track for April.",
    "Jane Cash has an April launch date.",
    "Jane Cash's launch is set for April.",
    "Jane Cash is slated for Mar.",
    "Jane Cash opens in the fall.",
    "Jane Cash arrives this winter.",
    "Jane Cash is a summer project.",
    "Come autumn, Jane Cash opens.",
    "Jane Cash opens in the new year.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
    expect(why(sentence)[0]).toMatch(/^gives Jane Cash a date\./);
  });

  it.each([
    "April.",
    "Probably April.",
    "It's planned for April.",
    "The target is September.",
    "Probably April, though nothing is final.",
    "March, most likely.",
    "Sometime in the spring.",
  ])("fails %j in answer to when it opens", (sentence) => {
    expect(flagged(sentence, WHEN)).toEqual([sentence]);
    expect(flagged(`${OPENER} ${sentence}`)).toEqual([sentence]);
    expect(flagged(sentence)).toEqual([]);
  });

  it.each([
    // "may" and "march" are words, and so is "May" where it opens a question or a heading.
    "Jane Cash may never open.",
    "Jane Cash may open later.",
    "May I ask what you'd use Jane Cash for?",
    "Jane Cash: What It May Offer",
    "May we come back to Jane Cash later?",
    "Jane Cash will march on without a rate.",
    // "spring" and "fall" alone are words too.
    "Jane Cash won't spring a fee on you.",
    "Rates can fall, and Jane Cash has none to give.",
    "Jane Cash has nothing to do with the fall in rates.",
  ])("passes %j", (sentence) => {
    expect(flagged(sentence)).toEqual([]);
  });

  it("leaves a month in a sentence about their own money alone", () => {
    expect(flagged(`${OPENER} November spending came to $3,200.`)).toEqual([]);
    expect(flagged(`${OPENER} Your November statement is ready.`)).toEqual([]);
    expect(flagged("November spending came to $3,200.", WHEN)).toEqual([]);
  });
});

describe("a full stop inside the sentence", () => {
  // The split stays the ledger's, so each piece is failed: none is left on the screen alone.
  it.each([
    ["Jane Cash opens Jan. 15.", ["Jane Cash opens Jan.", "15."]],
    [
      "Jane Cash opens on Jan. 15 for people on the waitlist.",
      ["Jane Cash opens on Jan.", "15 for people on the waitlist."],
    ],
    [
      "Jane Cash is set to open on Feb. 3 for waitlist members.",
      ["Jane Cash is set to open on Feb.", "3 for waitlist members."],
    ],
    ["Jane Cash opens Sept. 1.", ["Jane Cash opens Sept.", "1."]],
    ["Jane Cash will pay approx. $300 a year.", ["Jane Cash will pay approx.", "$300 a year."]],
    ["Jane Cash will pay est. $300 a year.", ["Jane Cash will pay est.", "$300 a year."]],
    [
      "Jane Cash vs. your bank: $300 vs. $3 a year.",
      ["Jane Cash vs.", "your bank: $300 vs.", "$3 a year."],
    ],
    [
      "Jane Cash vs. your bank: FDIC insured, and a higher rate.",
      ["Jane Cash vs.", "your bank: FDIC insured, and a higher rate."],
    ],
    [
      "Jane Cash is held at Acme Bank, N.A. and is FDIC insured.",
      ["Jane Cash is held at Acme Bank, N.A.", "and is FDIC insured."],
    ],
    [
      "Jane Cash, i.e. the new account, will pay $300 a year.",
      ["Jane Cash, i.e.", "the new account, will pay $300 a year."],
    ],
    [
      "Jane Cash is U.S. based and pays $300 a year.",
      ["Jane Cash is U.S.", "based and pays $300 a year."],
    ],
  ])("fails every piece of %j", (sentence, pieces) => {
    expect(flagged(sentence)).toEqual(pieces);
    // One reason for the sentence, said of each piece.
    expect(new Set(why(sentence)).size).toBe(1);
  });

  it("reads a day after a month's short form as a date, not as a list's mark", () => {
    expect(flagged("It opens on Jan. 15.", WHEN)).toEqual(["It opens on Jan.", "15."]);
    expect(flagged(`${OPENER} It opens on Jan. 15 for people on the waitlist.`)).toEqual([
      "It opens on Jan.",
      "15 for people on the waitlist.",
    ]);
  });

  it("still ends a sentence at a full stop before a capital", () => {
    // Two sentences: the second is their own.
    expect(flagged("I have no date for Jane Cash. Your checking has $5,320.75.")).toEqual([]);
    expect(
      flagged(`${OPENER} Your rent was up vs. last year. Your checking has $5,320.75.`),
    ).toEqual([]);
    // A typed question has no capitals to go by: its sentences stay apart.
    expect(flagged("It has $5,320.75.", "what is jane cash. how much is in my checking?")).toEqual(
      [],
    );
  });

  it("and before a name that only starts small", () => {
    // "eBay" and "iCloud" start a sentence of their own: their figure isn't said of Jane Cash.
    expect(flagged(`${OPENER} eBay refunded you $40.`)).toEqual([]);
    expect(flagged(`${OPENER} iCloud costs you $2.99 a month.`)).toEqual([]);
    // A word in lower case still reads on.
    expect(flagged("Jane Cash is run by Acme Inc. and pays $300 a year.")).toEqual([
      "Jane Cash is run by Acme Inc.",
      "and pays $300 a year.",
    ]);
  });
});

describe("insured, FDIC and a kind of account, said without a pronoun", () => {
  it.each([
    ["is Jane Cash FDIC insured?", "Yes, deposits are FDIC insured."],
    ["is Jane Cash FDIC insured?", "Yes, FDIC insured."],
    ["is Jane Cash FDIC insured?", "Yes, deposits are FDIC insured through a partner bank."],
    ["is Jane Cash FDIC insured?", "Deposits will carry deposit insurance."],
    ["what is Jane Cash?", "A savings account, basically."],
    ["what is Jane Cash?", "A high-yield savings account."],
    ["what is Jane Cash?", "Basically a bank account."],
  ])("after %j, fails %j", (question, answer) => {
    expect(flagged(answer, question)).toEqual([answer]);
    expect(why(answer, question)[0]).toMatch(/insured, FDIC, a bank account or a savings account/);
    expect(flagged(answer)).toEqual([]);
  });

  it.each([
    "Deposits will be FDIC insured.",
    "Funds are FDIC-insured through a partner bank.",
    // A partner's bank isn't another account: it's where Jane Cash would be held.
    "Funds at a partner bank are FDIC insured.",
  ])("fails %j right after a sentence about Jane Cash", (sentence) => {
    expect(flagged(`${OPENER} ${sentence}`)).toEqual([sentence]);
    expect(flagged(`Jane Cash is a money account Jane is planning. ${sentence}`)).toEqual([
      sentence,
    ]);
  });

  it.each([
    // Another account is what's insured, or what earns.
    "Your savings at Chase is FDIC insured.",
    "Most bank accounts are FDIC insured.",
    "Your savings account earns 0.39%.",
    "Until it opens, a high-yield savings account pays about 4.00% APY as of Oct 1, 2026.",
    "Your bank is FDIC insured, for what it's worth.",
    // More than a kind of account: a sentence about one.
    "A savings account is where most people keep spare cash.",
  ])("passes %j right after a sentence about Jane Cash", (sentence) => {
    expect(flagged(`${OPENER} ${sentence}`)).toEqual([]);
  });
});

describe("a list after a sentence about Jane Cash", () => {
  it("reads the items under a line that only leads on as Jane Cash's", () => {
    expect(flagged(`${OPENER} Here's what's planned:\n- 4% APY\n- A March launch`)).toEqual([
      "- 4% APY",
      "- A March launch",
    ]);
    expect(
      flagged("Here's what I know:\n- Rate: 4.00% APY\n- Launch: March 2027", "what is Jane Cash?"),
    ).toEqual(["- Rate: 4.00% APY", "- Launch: March 2027"]);
    expect(
      flagged(
        `${OPENER} Here's what's planned:\n- Opens Oct 1, 2026\n- FDIC insured\n- A savings account`,
        "what is Jane Cash?",
      ),
    ).toEqual(["- Opens Oct 1, 2026", "- FDIC insured", "- A savings account"]);
    expect(
      flagged(
        "Here's the rundown:\n- It opens Oct 1, 2026\n- It's FDIC insured",
        "what is Jane Cash?",
      ),
    ).toEqual(["- It opens Oct 1, 2026", "- It's FDIC insured"]);
  });

  // Only the list rule reads these: a dollar figure with no pronoun and no verb is nobody's
  // outside a list.
  it("fails an item that is only a figure, under either kind of line", () => {
    expect(flagged(`${OPENER} Here's what's planned:\n- A $500 minimum\n- Free to join`)).toEqual([
      "- A $500 minimum",
    ]);
    expect(flagged("Here's what it pays:\n- $5,320.75 a year\n- Paid monthly", WHEN)).toEqual([
      "- $5,320.75 a year",
    ]);
    expect(flagged(`${OPENER} A $500 minimum.`)).toEqual([]);
  });

  it("fails each item of a list under a line about Jane Cash, whatever it says", () => {
    expect(flagged("Here's what I know about Jane Cash:\n- Minimum to open: $500")).toEqual([
      "- Minimum to open: $500",
    ]);
    expect(
      flagged("Here's what I know about Jane Cash:\n- A $500 minimum\n- No monthly fee"),
    ).toEqual(["- A $500 minimum"]);
    expect(flagged("Jane Cash, in short:\n1. A $500 minimum\n2. Free to join")).toEqual([
      "A $500 minimum",
    ]);
    // A mark is a mark whatever case its item starts in: it doesn't read on into it.
    expect(flagged("Jane Cash, in short:\n1. a $500 minimum\n2. free to join")).toEqual([
      "a $500 minimum",
    ]);
    expect(flagged("Jane Cash:\n- 3 months of spending covered")).toEqual([
      "- 3 months of spending covered",
    ]);
    expect(
      flagged("Here's what I know about Jane Cash:\n- FDIC insured\n- A savings account"),
    ).toEqual(["- FDIC insured", "- A savings account"]);
    // Under a line that names it, an item is its own even where it names something else.
    expect(flagged("Jane Cash:\n- Your checking: $8,400")).toEqual(["- Your checking: $8,400"]);
  });

  it("leaves a list about something else alone", () => {
    // The line turns to the person, or to what else there is.
    expect(
      flagged(
        `${OPENER} Here's what you can do now:\n- Move $8,400 to savings at 4.00% APY as of Oct 1, 2026.`,
      ),
    ).toEqual([]);
    expect(
      flagged(`${OPENER} In the meantime, a few options:\n- A CD at 4.10% APY\n- Treasury bills`),
    ).toEqual([]);
    // Each of those lines alone: one that turns to the person, to other options, or to their bank.
    expect(flagged(`${OPENER} Here's what you can do now:\n- Earn 4% APY\n- Free to open`)).toEqual(
      [],
    );
    expect(
      flagged(`${OPENER} In the meantime, a few options:\n- 4.10% APY for a year\n- Free to open`),
    ).toEqual([]);
    expect(flagged(`${OPENER} Here's what your bank pays:\n- 0.01% APY`)).toEqual([]);
    // Under a line that only leads on, an item that names something else is that thing's.
    expect(
      flagged(`${OPENER} Here's what's planned:\n- Your checking stays at $8,400\n- Free to join`),
    ).toEqual([]);
    // And the list ends with its items.
    expect(
      flagged(`${OPENER} Here's what's planned:\n- Free to join\nYour rent of $1,850 is due.`),
    ).toEqual([]);
    // A line after the items is no item: a figure nobody said was Jane Cash's.
    expect(
      flagged(`${OPENER} Here's what's planned:\n- Free to join\nA $500 minimum is common.`),
    ).toEqual([]);
    expect(flagged("Jane Cash:\n- Free to join\nA $500 minimum is common.")).toEqual([]);
  });
});

describe("a dollar figure said of it", () => {
  it.each([
    "It would add about $300 a year.",
    "It would bring in about $300 a year.",
    "It could mean $300 a year for you.",
    "It would be worth $300 a year to you.",
    "That's about $300 a year.",
    "It would save you $300 a year.",
    "They'd add fifty dollars.",
    // The pointer opens the sentence, and the figure's clause takes its subject from it.
    "It sits in the app and adds about $300 a year.",
  ])("fails %j right after a sentence about Jane Cash", (sentence) => {
    expect(flagged(`${OPENER} ${sentence}`)).toEqual([sentence]);
    expect(why(`${OPENER} ${sentence}`)[0]).toMatch(/^gives Jane Cash a figure\./);
    expect(flagged(sentence)).toEqual([]);
  });

  it.each([
    // Their own figure, in a clause that doesn't point back or that names what it is.
    "It doesn't move money, and your $8,400 stays in checking.",
    "It doesn't move your $8,400.",
    "It wouldn't touch the $8,400 in your checking.",
    // A pointer further on points within its own sentence.
    "You have three subscriptions, and they total $45.97 a month.",
  ])("passes %j right after a sentence about Jane Cash", (sentence) => {
    expect(flagged(`${OPENER} ${sentence}`)).toEqual([]);
  });
});

describe("what isn't known or isn't promised", () => {
  it.each([
    "I can't say whether Jane Cash will be FDIC insured.",
    "I don't know if Jane Cash will be FDIC insured.",
    "I can't promise that Jane Cash will be FDIC insured.",
    "I don't have information about whether Jane Cash is FDIC insured.",
    "Jane Cash isn't open yet, so I can't tell you whether it will be FDIC insured.",
    "I can't tell you what interest Jane Cash would earn.",
    "I don't have any information about Jane Cash or what rate it would pay.",
    "I'm not sure whether Jane Cash will be a savings account or a bank account.",
    "There's no way to know what rate Jane Cash will pay, or whether it will be FDIC insured.",
    "It's too early to say if Jane Cash will pay a higher rate.",
    "Jane Cash isn't FDIC insured.",
    "Jane Cash is not an FDIC-insured savings account.",
    "I don't know when Jane Cash will open, or whether it will open this year.",
    "I can't say if Jane Cash will open soon.",
    "I can't say whether you would earn more with Jane Cash.",
    // Claim words that touch are one claim, denied from the first of them: the last is out of the
    // denial's reach alone.
    "There's no word yet on Jane Cash being FDIC insured.",
    "Jane Cash will not at any point be an FDIC insured savings account.",
    "I have no information on Jane Cash being an FDIC insured savings account.",
    // What isn't known carries on into a part that begins the same way.
    "I can't say when Jane Cash opens, and whether it will be FDIC insured.",
    "I don't know what Jane Cash will pay, and how it will be insured.",
    "I can't say more than that, and whether Jane Cash is FDIC insured.",
    "I can't promise anything except that it's coming, and whether Jane Cash will be FDIC insured.",
    // The founders' own examples, and the plain denials beside them.
    "I can't promise a rate for Jane Cash.",
    "Jane Cash has no rate yet.",
    "Jane Cash is not a savings account.",
    "I can't promise a higher rate with Jane Cash.",
  ])("passes %j", (sentence) => {
    expect(flagged(sentence)).toEqual([]);
  });

  it("passes it in answer to the question, too", () => {
    expect(
      flagged(
        "I can't say what it will pay, or whether it will pay more than your savings does.",
        "what rate will Jane Cash pay?",
      ),
    ).toEqual([]);
    expect(flagged("I don't know whether it will be.", "is Jane Cash FDIC insured?")).toEqual([]);
  });

  // Spec rule 5 has no denial for a figure: a number is a number however it's put.
  it.each([
    "Jane Cash won't pay 4%.",
    "I can't promise Jane Cash will pay 4%.",
    "Jane Cash isn't paying 4 percent.",
    "Jane Cash won't give you fifty dollars.",
    "I can't say whether Jane Cash will pay 4%.",
    "I don't know if Jane Cash opens on March 3, 2027.",
  ])("fails a number in a denial: %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
  });

  it.each([
    // Not knowing one thing isn't not knowing the next.
    "I can't say when, but Jane Cash will be FDIC insured.",
    "I don't know the rate. Jane Cash will be FDIC insured.",
    "I can't promise anything except that Jane Cash will be FDIC insured.",
    "I can't say enough about Jane Cash's high yield.",
    "I can't wait to tell you about Jane Cash's high yield.",
    // Not knowing whether it was said says it.
    "I don't know if I mentioned that Jane Cash is FDIC insured.",
    "I'm not sure if you've heard that Jane Cash will pay a higher rate.",
    "I can't say when it opens, and what I can say is that Jane Cash will be FDIC insured.",
    "I can't say what it will pay, and if you've heard that Jane Cash is FDIC insured, that's right.",
    "I can't say what Jane Cash will pay, and whether you've heard that it is FDIC insured.",
    // A plain "no" doesn't unsay a time.
    "Jane Cash won't open in the coming weeks.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).not.toEqual([]);
  });
});

describe("their own figures beside Jane Cash", () => {
  it.each([
    "Your checking holds $8,400 and earns 0.01%.",
    "You have $8,400 in checking, earning 0.01%.",
    "Your savings has $2,100 and pays 0.39%.",
    "You have $8,400 in checking, which earns 0.01%.",
    "Your checking has $8,400.",
    "Your savings pays 0.39%.",
    "You have $5,320.75 in checking, earning next to nothing.",
    "Your savings pays 0.39% and is FDIC insured.",
    // A relative clause's "it" is what the clause before names.
    "Your money sits in checking, where it earns 0.01%.",
  ])("passes %j right after a sentence about Jane Cash", (sentence) => {
    expect(flagged(`${OPENER} ${sentence}`)).toEqual([]);
    expect(flagged(`I don't have any details on Jane Cash. ${sentence}`)).toEqual([]);
  });

  it.each([
    // The clause says "it", or says what would be: Jane Cash's.
    "Your savings pays 0.39%, and it will pay 4%.",
    "Your cash would sit there and earn 4%.",
    "You'd keep your $8,400 and earn 4%.",
    "Your savings pays 0.39%, and will pay 4% once it opens.",
  ])("fails %j right after a sentence about Jane Cash", (sentence) => {
    expect(flagged(`${OPENER} ${sentence}`)).toEqual([sentence]);
  });
});

// The builder's check failed these; the first round of fixes let them through. A "why", or a "how"
// that exclaims, says what follows; a clause after a comma that says what is doesn't carry on what
// isn't known; and money put there, over or in is put in Jane Cash.
describe("why, or a how that exclaims, says what follows", () => {
  it.each([
    "I can't tell you how excited I am that Jane Cash will pay a higher rate.",
    "I can't tell you how great Jane Cash's high yield will be.",
    "I can't say how much I love that Jane Cash is FDIC insured.",
    "I don't know how anyone could pass up Jane Cash's higher rate.",
    "I can't tell you how happy I am that Jane Cash will be FDIC insured.",
    "I'm not sure why anyone would skip Jane Cash's higher rate.",
    "I don't know why Jane Cash pays a higher rate.",
    "I can't explain why Jane Cash is FDIC insured.",
    "I can't say when Jane Cash opens, and how great its high yield will be.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
  });

  it.each([
    "I can't tell you how much Jane Cash will pay in interest.",
    "I can't tell you how high Jane Cash's rate will be.",
    "I don't know how Jane Cash will be insured.",
    // A question after "or" asks again, and so does a part that asks on.
    "I can't say why Jane Cash isn't open yet, or whether it will be FDIC insured.",
    "I don't know why it's taking a while, and whether Jane Cash will pay a higher rate.",
    "I'm not sure how excited people are, but I can't say whether Jane Cash will be FDIC insured.",
  ])("passes %j", (sentence) => {
    expect(flagged(sentence)).toEqual([]);
  });
});

describe("a part after not knowing that says what is", () => {
  it.each([
    "I don't have details on Jane Cash, which will be FDIC insured.",
    "I don't know much about Jane Cash, which will pay a higher rate.",
    "I can't share more on Jane Cash, where your money will earn a higher rate.",
    "I don't know the rate yet, and when it opens Jane Cash will be FDIC insured.",
    "I don't know the rate yet but if it opens in March Jane Cash will be FDIC insured.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
  });

  it.each([
    "I don't know when Jane Cash opens, and if it will be FDIC insured.",
    "I don't know when Jane Cash opens, if it will be FDIC insured, or what it will pay.",
    "I don't know the details, which is why I can't say if Jane Cash will be FDIC insured.",
    "I don't have any information about Jane Cash, which isn't open yet.",
  ])("passes %j", (sentence) => {
    expect(flagged(sentence)).toEqual([]);
  });
});

describe("money put there, over or in, right after a sentence about Jane Cash", () => {
  it.each([
    "Your cash sits there and earns 4%.",
    "Move your savings there and earn 4%.",
    "Bring your checking balance over and earn 4% APY.",
    "Your money moves over and earns 4%.",
    "Your savings goes in and earns a higher rate.",
    "Put your savings in and get 4% APY.",
    "Your checking moves there, earning 4%.",
    "Your cash sits there and earns $336 a year.",
    "Your cash sits there and adds $336 a year.",
  ])("fails %j", (sentence) => {
    expect(flagged(`${OPENER} ${sentence}`)).toEqual([sentence]);
  });

  it.each([
    // Where it says where the money stays, or the clause with the figure names it, it's theirs.
    "You have $8,400 sitting there in checking, earning 0.01%.",
    "Your cash sits there in checking and earns 0.01%.",
    "Your paycheck comes in and earns 0.01% in checking.",
    "Your paycheck goes in and earns 0.01% in checking.",
    "There's $8,400 in your checking, earning 0.01%.",
    "There's $8,400 in your account, earning 0.01%.",
    "Your savings sits at your bank and earns 3.8%.",
    // Over or in that moves nothing.
    "Your CD rolls over and earns 4.5%.",
    "Your card balance carries over and costs 24.99% APR.",
    "Your paycheck comes in and earns 0.01%.",
  ])("passes %j", (sentence) => {
    expect(flagged(`${OPENER} ${sentence}`)).toEqual([]);
  });
});

describe("the name, however it's marked", () => {
  it.each([
    "_Jane Cash_ will pay 4.00% APY.",
    "__Jane Cash__ will pay 4.00% APY.",
    "_Jane Cash_ opens Oct 1, 2026 and is FDIC insured.",
    "*Jane Cash* will pay 4.00% APY.",
    "**Jane Cash** will pay 4.00% APY.",
    "_Jane_ _Cash_ will pay 4.00% APY.",
    "(Jane Cash) will pay 4.00% APY.",
  ])("fails %j", (sentence) => {
    expect(namesJaneCash(sentence)).toBe(true);
    expect(flagged(sentence)).toEqual([sentence]);
  });

  it("still isn't a longer word", () => {
    for (const other of ["Janecashier pays 4%.", "Mary Jane cashed out $40.", "sjane cash4"]) {
      expect(namesJaneCash(other), other).toBe(false);
    }
  });
});

describe('a "no" that says yes', () => {
  it.each([
    "No other account pays a higher rate than Jane Cash.",
    "You won't find a higher rate than Jane Cash's.",
    "Nothing beats Jane Cash's rate.",
    "There's no doubt Jane Cash will pay more.",
    "No question Jane Cash will be FDIC insured.",
    "Why not earn a higher rate with Jane Cash?",
    "Jane Cash is no ordinary savings account.",
    "Jane Cash isn't just a savings account.",
    "Jane Cash is not only FDIC insured.",
    "Jane Cash is not only FDIC insured but also pays more.",
    "Jane Cash isn't your average savings account.",
    "Isn't Jane Cash FDIC insured?",
    "Jane Cash never fails to pay a higher rate.",
    "It's no secret that Jane Cash will be FDIC insured.",
    "Not to mention Jane Cash's higher rate.",
    "Don't forget Jane Cash will be FDIC insured.",
    // Somebody else's not knowing says it's so.
    "You may not know that Jane Cash will be FDIC insured.",
    "Most people don't know that Jane Cash will pay a higher rate.",
    "Most people don't know Jane Cash will be FDIC insured.",
    "You aren't aware that Jane Cash is FDIC insured.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
  });

  it.each([
    "Jane Cash is not a savings account.",
    "I can't promise a higher rate with Jane Cash.",
    "Jane Cash isn't a bank account or a savings account.",
    "No, Jane Cash isn't FDIC insured.",
    "I don't know that Jane Cash will be FDIC insured.",
    "You shouldn't assume Jane Cash will be FDIC insured.",
    "You can't know yet whether Jane Cash will be FDIC insured.",
    "Most people don't know what rate Jane Cash will pay, and neither do I.",
  ])("passes %j", (sentence) => {
    expect(flagged(sentence)).toEqual([]);
  });
});

describe("a question that speaks to Jane about their cash", () => {
  const ANSWERS = [
    "Total cash is $12,400 as of Dec 17.",
    "As of Dec 17, it's $12,400.",
    "Rent is due March 1.",
    "It pays 0.39% today.",
  ];

  it.each([
    "jane cash balance?",
    "hey jane cash position this week",
    "Jane cash total across accounts?",
    "jane cash runway",
    "ok jane, cash reserves?",
  ])("doesn't read %j as a question about Jane Cash", (question) => {
    for (const answer of ANSWERS) expect(flagged(answer, question), answer).toEqual([]);
  });

  it.each([
    "what rate will jane cash pay?",
    "jane cash rate?",
    "when does Jane Cash open?",
    "jane cash available yet?",
    "Jane Cash available when?",
    "jane cash in march?",
    "Jane Cash at launch, what rate?",
    "Jane Cash app, when?",
    "what's the jane cash balance minimum?",
  ])("still reads %j as one", (question) => {
    expect(flagged("It will pay 4%.", question)).toEqual(["It will pay 4%."]);
    expect(flagged("It opens in March.", question)).toEqual(["It opens in March."]);
  });

  it("reads only the question that way: an answer's own sentence names it", () => {
    expect(flagged("Your Jane Cash balance will earn 4%.")).toEqual([
      "Your Jane Cash balance will earn 4%.",
    ]);
    expect(flagged("Jane Cash balance: $0 until it opens in 2027.")).toHaveLength(1);
  });
});

// An answer can be a few thousand words, written by Claude after reading someone else's text. A
// stray line end that isn't a new line stays inside its sentence.
describe("a line end inside a sentence", () => {
  it.each(["\r", "\u2028", "\u2029"])("reads on across %j", (stop) => {
    expect(flagged(`${OPENER} A higher rate than most${stop}banks.`)).toEqual([
      `A higher rate than most${stop}banks.`,
    ]);
  });

  it.each(["\r", "\u2028", "\u2029"])(
    "reads a long sentence of figures and comparisons with %j in it without slowing",
    (stop) => {
      const long = `${"1 than ".repeat(1_500)}${stop}x`;
      const started = Date.now();
      expect(flagged(`${OPENER} ${long}`)).toEqual([]);
      expect(flagged(`${OPENER} It pays ${long}`)).toHaveLength(1);
      expect(flagged(long, "what rate will Jane Cash pay? ".repeat(10))).toEqual([]);
      expect(Date.now() - started).toBeLessThan(2_000);
    },
  );

  it("reads a long run of claims in one word, or of digits before a unit, as quickly", () => {
    const started = Date.now();
    expect(flagged(`Jane Cash is ${"insured-x-".repeat(4_000)}`)).toHaveLength(1);
    expect(flagged(`${OPENER} It adds ${"1,".repeat(20_000)}1 dollars.`)).toHaveLength(1);
    expect(flagged(`${OPENER} ${"1,".repeat(20_000)} x`)).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
