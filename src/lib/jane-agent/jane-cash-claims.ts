// What a chat answer may say about Jane Cash (spec step 298). Jane Cash, the money account Jane is
// planning, isn't open, so it has no rate, figure, date or outcome to give, and nothing may claim a
// higher rate, high yield, insurance, FDIC or a bank or savings account for it (the founders' list,
// 2026-12-17, until counsel says otherwise). The guardrails let "Jane Cash will pay 4.00% APY"
// through, and the figure ledger's rate checks do too once a savings rate is on file and said with
// its date. So this is asked of every chat answer as a ledger problem, read after the person's
// question (./figure-ledger.ts), of the sentences a blocked answer keeps (factsOnly, ./claude.ts,
// read after the question too) and of graded answers (./checks/grade.ts).
//
// A safety check, not a feature: Claude still answers every typed question, and nothing in the
// chat tells it about Jane Cash or offers the waitlist (founders, 2026-12-18). What Claude is told
// when a sentence fails says only what to leave out: it adds nothing to what the chat says or
// offers.
//
// Sentence by sentence, split as the ledger splits them. A full stop that ends a short form reads
// on ("Jane Cash opens Jan. 15.", "will pay approx. $300 a year", "held at Acme Bank, N.A. and is
// FDIC insured"): the pieces are read as the one sentence they are, and each fails with it, so the
// cut keeps none of them.
// - one that names Jane Cash ("Jane Cash", "JaneCash", "_Jane Cash_", "Jane's cash account"), or is
//   an item of a list under a line about it, has no number in it at all (a rate, a dollar figure, a
//   date, "3 months", "10x": their own figures too), no named time (a month or a season, "next
//   spring", "by summer", "the coming weeks", "the months ahead", "the first quarter", "on Monday",
//   "by the holidays", "soon", "almost here", "within weeks") and no claim for it: APY or APR, a
//   rate, yield, interest, earnings or a bonus it will pay, or that are higher, better, strong,
//   more or twice as much, that it beats a bank, high yield, insured, FDIC, a bank account or a
//   savings account;
// - one right after a sentence about Jane Cash says none of that of it, where it's about Jane Cash:
//   in a clause that points back ("it", "they", "this", "that", "the account", "the waitlist") and
//   speaks of paying, earning, giving, offering or opening ("It will pay 4%", "they'll give you a
//   $50 bonus"), or opens the sentence with a dollar figure for it and names nothing of theirs
//   ("It would add about $300 a year."); anywhere after "when it opens" ("When it opens, expect
//   around 4%"); a date of opening ("Opening is planned for March 2027", "The team is targeting
//   early next year"); a time in a sentence that names nothing and nobody else, said in answer
//   ("Next spring.", "Probably April.": a month or a season alone only where the sentence has no
//   dollar figure, so "November spending came to $3,200." is theirs); a rate with nothing else
//   named that pays it ("Expect 4.00% APY", "The rate will be 4%", "You'd earn about 4%"), where
//   "your savings pays 0.39%" and "your checking holds $8,400 and earns 0.01%" are their own but
//   money put there, over or in is Jane Cash's ("Your cash sits there and earns 4%."), and what a
//   comparison is made against isn't what pays it ("A higher rate than most banks.", "More than
//   your bank pays."); insured or FDIC with no other account named before it ("Yes, deposits
//   are FDIC insured.", where "Most bank accounts are FDIC insured." is about those); or a kind of
//   account and nothing more ("A savings account, basically."). And so on while each next sentence
//   points back, is an aside of a few words that names nothing else ("Jane Cash isn't open yet. It
//   doesn't move money. It will pay 4%."), or leads into a list ("Here's what's planned:"), whose
//   items are read as Jane Cash's unless they name something else;
// - a claim denied is none ("can't promise a rate", "no rate yet", "isn't a bank account", "what
//   rate it will pay isn't known yet", "Jane Cash's FDIC status hasn't been shared yet.", "... is
//   still being decided.", "... remains to be seen."), and so is what isn't known ("I can't say
//   whether Jane Cash will be FDIC insured.", "I don't know if it will open this year."), what
//   isn't yet said or settled, after a question ("It hasn't been decided whether Jane Cash will pay
//   interest.", "It remains to be seen what rate it will pay.", "No decision has been made on
//   whether ...", "Nobody can say yet whether ...", "Whether Jane Cash will pay interest is still
//   undecided."), and what a list after not knowing asks, in its items or in a part after it ("I
//   can't share details on Jane Cash, including whether it will be FDIC insured.", "..., such as
//   its rate or whether it will be FDIC insured.", "..., including its rate and whether it will be
//   FDIC insured.", "..., including when it opens and whether ...", and on past its commas, "...,
//   including its rate, timing, or whether ...", "I don't know its rate, timing or whether it will
//   be FDIC insured."). "No less than a high yield", "not only FDIC insured", "no ordinary savings
//   account", "no doubt it will pay more", "nothing beats Jane Cash's rate", "you may not know that
//   it's FDIC insured", "nobody knows that it's FDIC insured", what follows "why" or a "how" that
//   exclaims ("I can't tell you how excited I am that it's FDIC insured"), a clause that goes on to
//   say what is ("I don't have details on Jane Cash, which will be FDIC insured."), what a list
//   says before its question, or in a part of its own ("..., such as its higher rate or whether
//   ...", "..., including its rate, and it will be FDIC insured."), "that" after what isn't yet
//   said or settled ("It hasn't been announced that Jane Cash will be FDIC insured.", which may be
//   news held back) and "how to" after any not knowing ("Jane is working out how to offer a higher
//   rate.", "I don't know how to make Jane Cash pay a higher rate.", a plan) are claims, and a
//   number is a number however it's put ("Jane Cash won't pay 4%."). "may" and "march" in lower
//   case are words ("Jane Cash may open later."), "today" says what is, and "24/7", a 401(k) or a
//   529 plan is no figure.
//
// The person's question is read only to know whether the answer starts about Jane Cash. "jane cash
// balance?" speaks to Jane about their own cash, so it doesn't.
//
// What it can't read: a bare "Yes." to "is Jane Cash FDIC insured?", a bare number with no percent
// sign ("Around 4.5."), a bare dollar figure with nothing pointing back ("About $300 a year."),
// "today" as a time ("Jane Cash opens today."), a time said of the person with no word of opening
// or getting in ("You'll have it next spring" is read, "You'll be set next spring" isn't), a claim
// in words outside the founders' list ("safe", "guaranteed", "no fees"), their money with nothing
// to say it's in Jane Cash ("Your cash earns 4% there.", "Your money stays safe and earns a higher
// rate.", "Switch your savings, earning 4% instead."), a condition run on with no comma after not
// knowing ("I don't know the rate yet, and if it opens in March Jane Cash will be FDIC insured."),
// a bare yes after not knowing ("I can't say whether Jane Cash will be FDIC insured, but it will
// be.") or in a denial of a denial ("Nobody can say it won't be FDIC insured; Jane Cash is."),
// what a question presumes ("It's being decided how Jane Cash will offer a high yield."), a claim
// with what isn't yet said or settled after it in its own part ("Jane Cash will pay interest at a
// rate that hasn't been announced.", "... that remains to be seen."), a rate said to be better in
// a clause set off after it ("Jane Cash's rate, which will be high, hasn't been shared.", "I can't
// share details on Jane Cash, including its rate, which will be higher, or whether ..."), and a
// question that only says "it" after an earlier turn about Jane Cash (the answer is read after the
// question alone).
// And while an answer streams, a piece that passes alone is shown before the rest of its sentence
// arrives ("Jane Cash will pay approx."): it stays as read, holding no figure, date or claim.
// What it fails that it needn't: a dated sentence right after one about Jane Cash that names
// nothing and nobody else ("The market closed lower on Friday."), their own figure said of "it"
// ("You have $8,400 in checking and it earns 0.01%.", "If you moved your $8,400 to a high-yield
// savings account, it would earn about $336 a year."), a dollar figure in a sentence that opens
// by pointing back and names nothing of theirs ("It can't move the $500 you set aside."), FDIC
// said of nothing in particular ("FDIC insurance covers up to $250,000 at a bank."), a sentence
// that starts in lower case right after one that names it, which is read as going on from that one
// ("adidas refunded you $40."), a claim word after "why" where it's what isn't known ("I'm not sure
// why you'd expect Jane Cash to be FDIC insured."), their money "there" at a bank named only by its
// name ("Your savings sits there at Ally and earns 3.8%."), what is still unclear where the part
// doesn't open by asking ("The rate Jane Cash will pay is still unclear.") or says better
// ("Whether Jane Cash will pay a higher rate is still undecided."), "isn't shared", "isn't
// released" or "isn't settled" after a claim ("Jane Cash's FDIC status isn't shared yet."), which
// as often say something else, a list set off by commas before what isn't known ("Those details,
// including whether it will be FDIC insured, haven't been announced.") or a question inside one of
// its items ("..., such as the rules on whether it's FDIC insured."), and, in the person's
// question, "Jane cash available before rent?" and "jane cash in savings?", which could as well
// ask about Jane Cash.

type JaneCashClaim = { sentence: string; why: string };

// Jane Cash by name, written any way ("JaneCash", "Jane-Cash", "Jane  Cash", "*Jane* Cash", "_Jane
// Cash_", "Jane's cash account", "Jane's new cash product"). Not "Jane, cash on hand?", "Ask Jane
// about your cash" or "Jane cash flow". An underscore is a letter to \b, so the name's ends are
// told by what isn't a letter or a digit.
const NAME =
  "(?<![a-z0-9])jane[*_]{0,2}[\\s-]{0,2}[*_]{0,2}cash(?![a-z0-9])(?![\\s*_-]+(?:flow|back|on hand)\\b)|(?<![a-z0-9])jane['’]s\\s+(?:(?:own|new|upcoming|planned)\\s+)?(?:cash|money)\\s+(?:account|product|offering)(?![a-z0-9])";
const NAMED = new RegExp(NAME, "i");
export const namesJaneCash = (text: string): boolean => NAMED.test(text);
// In the person's question, "jane cash balance?" and "hey jane cash position this week" speak to
// Jane about their own cash: "jane" opens it, and "cash" goes with a word for their money. Only
// the question is read this way: "Your Jane Cash balance will earn 4%" in an answer is Jane Cash.
const SPOKEN_TO =
  /^\W*(?:(?:hey|hi|hello|ok|okay)[\s,]+)?jane[\s,]+cash\s+(?:balances?|totals?|position|runway|reserves?|cushion|buffer|advance|across)\b/i;
const asksAboutJaneCash = (sentence: string) => namesJaneCash(sentence.replace(SPOKEN_TO, " "));

// The ledger's split (sentencesOf in ./figure-ledger.ts), a line at a time: the same sentences, so
// the streaming check, the final check and the cut agree on what a sentence is, and a list's items
// are known by their lines.
const linesOf = (text: string) =>
  text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
const sentencesIn = (line: string) =>
  line
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
// A list item's mark ("- ", "* ", "1. "), and a mark the split left on its own ("1.").
const LIST_ITEM = /^(?:[-*•–]|\d{1,2}[.)])\s+/;
const MARK_ONLY = /^(?:[-*•–]|\d{1,2}[.)])$/;
// A full stop that ends a short form, not the sentence: a month ("Jan. 15"), "approx. $300", "vs.
// your bank", "e.g. 4%".
const SHORT_FORM =
  /(?:^|[\s(])(?:jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|approx|est|ca|vs|min|max|avg|incl|excl|e\.g|i\.e)\.$/i;
// Whether a piece of the split reads on from the one before it: after a short form, into a figure
// or a word in lower case; and in an answer, which starts its sentences with a capital, into any
// word in lower case ("... N.A. and is FDIC insured"), though not into a name that only starts
// small ("eBay refunded you $40.", "iCloud costs $2.99 a month."). People type their questions in
// lower case.
function readsOn(before: string, next: string, answer: boolean): boolean {
  if (!before.endsWith(".") || MARK_ONLY.test(before)) return false;
  if (SHORT_FORM.test(before)) return /^[$\d\p{Ll}]/u.test(next);
  return answer && /^\p{Ll}(?!\p{Lu})/u.test(next);
}
// The sentences of a line, each as the pieces the split made of it.
function sentencesOf(line: string, answer: boolean): string[][] {
  const sentences: string[][] = [];
  for (const piece of sentencesIn(line)) {
    const last = sentences.at(-1);
    if (last && readsOn(last[last.length - 1], piece, answer)) last.push(piece);
    else sentences.push([piece]);
  }
  return sentences;
}
// Digits that name something rather than count it.
const NOT_A_FIGURE = /\b24\/7\b|\b(?:401|403|457)\s?\(?[a-z]\)?|\b529\b/gi;

// The ledger reads a capitalized month with its day (DATE in ./figure-ledger.ts); a date said of
// Jane Cash may also be a month and a year ("March 2027"), written in lower case, or the month
// alone ("planned for April").
const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
// A month's name alone ("planned for April", "a March target"). The months that are only ever a
// month, in any case.
const MONTH_NAMED =
  /\b(?:january|february|april|june|july|august|september|october|november|december)\b/gi;
// "May", "March" and a month's short form are a month when they're written with a capital: "may"
// and "march" are words ("Jane Cash may open later."), and so is "May" before a capital or a
// pronoun ("May I ask ...", a heading's "What It May Offer"). Its own pattern, since this one
// minds the case.
const MONTH_WRITTEN =
  /\b(?:March|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\b|\bMay\b(?!\s+(?:[A-Z]|(?:we|you|it|he|she|they|this|that|these|those|there|be|not|also|as|well|the|all|have|need)\b))/g;
const SEASON = "(?:(?:spring|summer|winter)(?:time)?|fall|autumn)";
// A season's name alone ("planned for the summer", "for spring", "come fall"): "spring" and "fall"
// only with a word that makes them one, since alone they are words ("the fall in rates").
const SEASON_NAMED =
  /\b(?:summer|winter|autumn)(?:time)?\b|\bspringtime\b|\bthe (?:spring|fall(?! (?:in|of)\b))\b|\b(?:for|come) (?:spring|fall)\b/gi;
const WEEKDAY = "(?:mon|tues|wednes|thurs|fri|satur|sun)days?";
const HOW_MANY =
  "(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a few|a couple of|several|\\d+)";
const SPAN = "(?:days?|weeks?|months?|quarters?|years?)";

// Any number, a dollar figure however it's written ("$50", "fifty dollars", "300 dollars", "a few
// bucks"), and a percent. A figure in words is found by its unit, and the word before it read
// back, so a long run of digits is walked once.
const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
const MONEY_SIGN = /\$/g;
const MONEY_UNIT = /\b(?:dollars?|bucks|cents?)\b/gi;
const AMOUNT =
  /(?:^|[^\w.,])(?:\d[\d,]*(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|hundred|thousand|million|few|several)$/i;
const PERCENT = /%|\bper ?cent\b|\bpct\b|\bbps\b|\b(?:basis|percentage) points?\b/gi;
// A month with its day or its year, a year, a date in figures, a quarter ("Q1", "the first
// quarter", "year-end", "year's end"), a day of the week, a holiday ("by the holidays", "by
// Christmas"), a month or a season with a word that makes it a time ("in may", "by fall", "in the
// spring", "a spring launch"), or a stretch of time ("next month", "the coming weeks", "the months
// ahead", "the next few months", "in about 3 months", "within weeks", "a year away"). Not "today"
// or "now", which say what is ("isn't open today").
const DATE = new RegExp(
  [
    `\\b${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b`,
    `\\b${MONTH}\\.?,?\\s+(?:of\\s+)?\\d{4}\\b`,
    `\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b`,
    "\\b(?:19|20)\\d{2}\\b",
    "\\b(?:0?[1-9]|1[0-2])/(?:0?[1-9]|[12]\\d|3[01])(?:/\\d{2,4})?\\b",
    "\\b\\d{4}-\\d{2}(?:-\\d{2})?\\b",
    "\\bq[1-4]\\b",
    "\\b(?:first|second|third|fourth|final)[- ](?:quarter|half)\\b",
    "\\b(?:year|quarter|month)(?:['’]s)?[- ]end\\b",
    "\\b(?:tomorrow|tonight)\\b",
    `\\b${WEEKDAY}\\b`,
    "\\b(?:the holidays|holiday season|christmas|thanksgiving|new year['’]s)\\b",
    "\\b(?:this|next|last|coming|early|late|mid|later this|early next|end of(?: the)?)[- ](?:(?:few|couple of|several) )?(?:week|weekend|month|year|quarter|season|spring|summer|fall|autumn|winter)s?\\b",
    "\\b(?:days|weeks|months|years) (?:ahead|to come)\\b",
    `\\b(?:in|by|over|during) the (?:${SEASON}|new year)\\b`,
    `\\b(?:in|by|until|till|before|after|from|starting|around|this|next|early|late|mid)[- ](?:${SEASON}|${MONTH})\\b`,
    `\\b${SEASON} (?:launch|release|opening|rollout|debut|start|arrival|target|date|timeline|timeframe|window)\\b`,
    `\\b(?:in|within|after|over)\\s+(?:(?:about|around|roughly|maybe|perhaps|just|only|under|another|the next|less than|more than)\\s+)?${HOW_MANY}\\s+${SPAN}\\b`,
    `\\b${HOW_MANY}\\s+${SPAN}\\s+(?:away|out|from now|off)\\b`,
    "\\bwithin (?:days|weeks|months|the (?:week|month|year)|a (?:week|month|year))\\b",
  ].join("|"),
  "gi",
);
// When, said without a date: claimed unless denied ("can't say how soon"). "As soon as" isn't one,
// nor "too soon to say".
const TIMING = new RegExp(
  [
    "\\b(?<!\\bas )soon\\b(?! as\\b)(?! to (?:say|tell|know)\\b)",
    "\\b(?:shortly|before long|any (?:day|week|minute|moment) now|any ?time now|imminent(?:ly)?|near future|around the corner|(?:days|weeks|months) away|matter of (?:days|weeks|months))\\b",
    // "Almost here", "not long now", "it won't be long", "isn't far off".
    "\\b(?:almost|nearly|just about) (?:here|ready|live|open)\\b",
    "\\bnot (?:too |very |that )?long now\\b",
    "\\b(?:won['’]t|shouldn['’]t|will not|should not) be (?:too |very |that )?long\\b",
    "\\b(?:not|isn['’]t) (?:too |very |that )?far (?:off|away)\\b",
  ].join("|"),
  "gi",
);
const APY = /\b(?:apy|apr)s?\b/gi;
// A rate said to be paid, earned or better: "will pay a higher rate", "more interest", "a
// competitive yield", "a strong rate", "earns more", "pays well above the average", "will beat your
// bank".
const RATE_WORD = /\b(?:rates?|yields?|interest|earn(?:s|ed|ing|ings)?|returns?)\b/gi;
const BETTER =
  "high|higher|highest|better|best|more|competitive|great|top|good|strong|solid|attractive|generous|leading|excellent";
const CLAIM_WORD = new RegExp(
  `\\b(?:will|would|pays?|paid|paying|earns?|earning|${BETTER})\\b|['’]ll\\b`,
  "gi",
);
const BETTER_WORD = new RegExp(`\\b(?:${BETTER})\\b`, "i");
const PAYS_MORE =
  /\b(?:pays?|paying|earns?|earning)\s+(?:you\s+)?(?:(?:well|far|way)\s+)?(?:more|better|higher|extra|above)\b/gi;
// The other way round: "more than your bank pays".
const MORE_THAN =
  /\b(?:more|better|higher)\s+than\s+(?:\S+\s+){0,4}?(?:pays?|paying|earns?|earning)\b/gi;
const BEATS = /\b(?:beats?|beating|out-?earns?|out-?pays?|outperforms?)\b/gi;
const HIGH_YIELD = /\bhigh[- ]yield\b/gi;
// "Twice what your bank pays", "a $50 bonus", "cash back".
const MORE_OF =
  /\b(?:twice|double(?!-)|triple|quadruple)\b|\btimes (?:more|as much|what|higher)\b/gi;
const BONUS = /\b(?:bonus(?:es)?|cash ?back|sign-?up (?:offer|reward)s?)\b/gi;
// Insured, and a kind of account: read apart once a sentence only follows one about Jane Cash.
const INSURED = /\b(?:fdic|insured|deposit insurance)\b/gi;
const ACCOUNT = /\b(?:bank accounts?|savings accounts?)\b/gi;

// Paying, earning, giving, offering or opening: what a figure said of "it" is about.
const PAY_WORD =
  /\b(?:pay|pays|paid|paying|earn\w*|yield\w*|interest|apy|apr|rates?|returns?|percent|pct|give[ns]?|giving|gave|get|gets|getting|got|offer\w*|expect\w*|bonus\w*|match\w*|open\w*|launch\w*|start\w*)\b|%/i;
// Opening, getting in, or when it's due or hoped for: what a date said of it is about.
const TIME_WORD =
  /\b(?:open\w*|launch\w*|start\w*|live|ready|available|arriv\w*|expect\w*|plann\w*|due|coming|schedul\w*|releas\w*|rollout|roll(?:s|ed|ing)? out|debut\w*|timing|timeline|dates?|target\w*|aim(?:s|ed|ing)?|slated|anticipat\w*|estimat\w*|hop(?:e|es|ed|ing)|eta|access|join\w*|sign(?:s|ed|ing)? up)\b/i;
// Pointing back at the sentence before: "it", "they", "their", "the account", "the waitlist", and
// "this" or "that" said as a subject ("that will pay"), not "that said" or "this month". An "it"
// that points at nothing ("it's worth knowing", "it's a good idea", "it makes sense") doesn't.
const BACK = new RegExp(
  [
    "\\b(?:it(?!(?:['’]s| is) (?:worth|good|best|important|helpful|useful|true|fine|okay|ok|a good idea|time)\\b)(?! (?:makes|made|would make) sense\\b)(?! depends\\b)|its|it['’]ll|itself|they|they['’](?:re|ll|ve|d)|their|the (?:account|waitlist)|(?:this|that) (?:account|waitlist))\\b",
    "\\b(?:this|that)(?=['’]s\\b|\\s+(?:is|was|will|would|could|can|may|might|should|pays?|earns?|opens?|launch(?:es)?|starts?|offers?|has|gives?|won['’]t|isn['’]t|doesn['’]t)\\b)",
  ].join("|"),
  "i",
);
// "When it opens, ...": what the rest of the sentence says is of it.
const WHEN_IT_OPENS =
  /^(?:(?:and|but|so|then)\s+)?(?:when|once|after|as soon as|if|whenever)\s+(?:it|they|the account)(?:['’](?:s|re))?\s+(?:\w+\s+){0,2}?(?:opens?|open|launch(?:es)?|starts?|go(?:es)? live|live|ready|available|does|do)\b/i;
// Something else named as what pays or opens: their own money and accounts, a bank, another
// account. "Your savings pays 0.39%", after Jane Cash, is about their savings. "You're earning" and
// "you've earned" are what they have; "you'd earn", with nothing else named, is what Jane Cash
// would pay. An account of some kind is something else ("a high-yield account", "another account");
// "an account" alone, after Jane Cash, is one of its own ("You'll be able to open an account next
// spring."). In an answer "my" and "our" are Jane's, and name nothing else ("My guess is around
// 4%.", "Our target is March 2027.").
const THEIRS = "\\b(?:your|yours|you['’](?:re|ve)|his|her)\\b";
const KEPT_ELSEWHERE =
  "savings|checking|treasur(?:y|ies)|cds?|money market|brokerage|cards?|loans?|mortgages?";
const OTHER_ACCOUNT =
  "\\b(?:a|an)\\s+(?:[\\w-]+\\s+){1,2}accounts?\\b|\\b(?:another|other)\\s+(?:[\\w-]+\\s+){0,2}accounts?\\b";
const OTHER = new RegExp(
  `${THEIRS}|\\b(?:${KEPT_ELSEWHERE}|banks?|bonds?|funds?|inflation)\\b|${OTHER_ACCOUNT}`,
  "i",
);
// What is insured when it isn't Jane Cash, named before the word: an account of another kind, a
// bank that isn't the partner's. "Your deposits", "your money" and "funds" name none.
const HELD_ELSEWHERE = new RegExp(
  `\\b(?:${KEPT_ELSEWHERE}|credit unions?)\\b|(?<!\\bpartner\\s)\\bbanks?\\b|${OTHER_ACCOUNT}`,
  "i",
);
// Someone else as who the sentence is about: "You spent $3,200 last month."
const SOMEONE = /\b(?:you|we)\b/i;
const YOU = /\byou\b/i;
// A list of something else: "In the meantime, a few options:".
const SOMETHING_ELSE =
  /\b(?:meantime|meanwhile|instead|alternatives?|options?|elsewhere|other|another|until then|for now)\b/i;
// What a comparison is made against, which isn't what the sentence is about: "than most banks",
// "than your bank pays". To the verb where one follows within a few words, else to the end, which
// never fails to match: a stray line end inside a sentence can't make it search again from every
// "than".
const THAN =
  /\bthan\b(?:\s+(?:\S+\s+){0,5}?(?:pays?|paying|earns?|earning|offers?|gives?|does|do)\b|[\s\S]*$)/i;
// How long a sentence can be and still be an aside ("Good question.", "I'm not sure."), in words.
const BRIEF_WORDS = 6;
// A clause with no subject of its own, which takes the one before's: "... and earns 0.01%", "...,
// earning 0.01%", "..., which pays 0.39%", "..., where it earns 0.01%", "... and will pay 4%".
const NO_SUBJECT =
  /^\s*(which\s+|where\s+(?:it|they)\s+)?(?:(?:still|only|now|currently|just|also|already|then)\s+)?(?:earn(?:s|ed|ing)?|pay(?:s|ing)?|paid|yield(?:s|ed|ing)?|get(?:s|ting)?|got|hold(?:s|ing)?|held|ha(?:s|ve|d|ving)|is|are|was|were|sit(?:s|ting)?|sat|mak(?:es?|ing)|made|bring(?:s|ing)?|brought|giv(?:es?|ing)|gave|charg(?:es?|ed|ing)|cost(?:s|ing)?|carr(?:y|ies|ied|ying)|accru(?:es?|ed|ing)|collect(?:s|ed|ing)?|keep(?:s|ing)?|kept|stay(?:s|ed|ing)?|remain(?:s|ed|ing)?|gr(?:ows?|owing|ew)|open(?:s|ed|ing)?|launch(?:es|ed|ing)?|start(?:s|ed|ing)?|offer(?:s|ed|ing)?|add(?:s|ed|ing)?|will|would|could|can|may|might|should|won['’]t|wouldn['’]t|doesn['’]t|isn['’]t|aren['’]t)\b/i;
// How many clauses back a subject is looked for.
const CARRY_CLAUSES = 3;
// What would be, not what is: "your cash would sit there and earn 4%" is Jane Cash's rate, "your
// checking holds $8,400 and earns 0.01%" is their checking's.
const WOULD = /\b(?:will|would|could|can|may|might|should|shall)\b|['’](?:ll|d)\b/i;
// Money put there, or moved over or in, right after a sentence about Jane Cash, is put in Jane
// Cash, so the clause it carries into points back: "Your cash sits there and earns 4%.", "Move
// your savings over and earn 4%.", "Put your savings in and get 4% APY." Not "there is", "rolls
// over" or "carries over", nor where it says where the money stays ("sits there in checking", "at
// your bank").
const PUT_THERE =
  /\bthere\b(?!['’]|\s+(?:is|are|was|were|will|would|could|can|may|might|must|should|has|have|had|seems?|appears?|isn|aren|wasn|weren|won|wouldn|hasn|haven)\b)/i;
const MOVED_IN = /\b(?:over|in)\s*$/i;
const MOVES =
  /\b(?:mov(?:e|es|ed|ing)|bring(?:s|ing)?|brought|put(?:s|ting)?|switch(?:es|ed|ing)?|transfer(?:s|red|ring)?|shift(?:s|ed|ing)?|send(?:s|ing)?|sent|deposit(?:s|ed|ing)?|park(?:s|ed|ing)?|go(?:es|ing)?|went|gone)\b/i;
const STAYS_THEIRS = new RegExp(
  `\\b(?:in|at|with)\\s+(?:(?:your|the|a|an|my|their)\\s+)?(?:[\\w-]+\\s+){0,2}?(?:${KEPT_ELSEWHERE}|banks?|credit unions?)\\b`,
  "i",
);
// A sentence that is a kind of account and nothing more: "A savings account, basically.",
// "Basically a bank account.", "A high-yield savings account."
const FILLER =
  /\b(?:a|an|the|yes|yeah|yep|sure|well|so|basically|essentially|effectively|simply|just|really|mostly|mainly|roughly|pretty much|more or less|sort of|kind of|in short|in effect|at heart|think|like|it['’]?s|online|new|regular|normal|standard|typical|type of|form of|special)\b/gi;

// Said in the negative: "can't promise a rate", "no rate yet", "isn't a savings account or a bank
// account". Only the words before it in its own part of the sentence count, so "isn't open yet, and
// it will pay more interest" still claims it, and "no less than" or "never below" sets a floor. A
// denial is one of these words, ending its own word ("isn't", "cannot"), with at most
// DENIAL_REACH words between it and the claim. Claim words that touch are one claim, reached at
// the first of them: "isn't FDIC insured", "no FDIC-insured savings account".
const DENIAL_WORD =
  /(?:\b(?:not|no|never|none|nothing|nobody|neither|nor|without|cannot)|n['’]t)$/i;
const DENIAL_REACH = 6;
const FLOOR = /\b(?:less|lower|fewer|below|under|beneath|short)\b/i;
const DENIAL_BREAK =
  /[;:]\s|,\s+(?!(?:a|an|the|or|nor)\b)|\s(?:and|but|while|whereas|though|although|so)\s|\s[—–]\s/gi;
// A denial word that says yes: "not only FDIC insured", "isn't just a savings account", "no doubt",
// "without a doubt", "no ordinary savings account", "isn't your average", "never fails to", "don't
// miss", "don't forget", "no secret", "not to mention", "can't wait", "can't say enough", and after
// "why" ("why not earn a higher rate?").
const SAYS_YES =
  /^(?:only|just|merely|simply|doubt|question|other|ordinary|average|typical|mere|fails?|failed|failing|miss|wait|forget|overlook|underestimate|worry|secret|wonder|surprise|coincidence|mention)\b/i;
const ARTICLE = /^(?:a|an|any|your|the|to)$/i;
const ENOUGH = /^enough\b/i;
// Somebody else's not knowing says it's so: "You may not know that Jane Cash will be FDIC
// insured.", "Most people don't know it pays more." Not where what they can't know follows ("You
// can't know yet whether ..."), and never the speaker's own ("I don't know that it will be").
const THEM =
  /^(?:you|people|folks|many|most|few|some|they|everyone|everybody|customers|members|users)(?:['’]\w+)?$/i;
const THEIR_DOUBT =
  /\b(?:you|people|folks|many|most|few|some|they|everyone|everybody|customers|members|users)(?:['’](?:re|ve|ll|d))?(?:\s+(?:may|might|probably|likely|still|really|just|simply|also|even|will|would|could|can|do|does|did|are|were|is))?\s*$/i;
const FACTIVE = /^(?:know|knew|known|realize|realise|realized|realised|aware|heard|noticed)\b/i;
// "Nobody knows that ...", "no one realizes that ...": what nobody knows is so. Not "that" said of
// something ("Nobody knows that yet").
const NOBODY_KNOWS =
  /^(?:nobody|no(?:\s+|-)one)\s+(?:(?:yet|really|currently)\s+)?(?:knows|knew|realizes|realises|realized|realised|noticed)\s+that\b(?!\s+(?:yet|about|for|either|now|already|exactly|right|well)\b)/i;
const ASKS_WHAT = /^(?:whether|if|what|how|when|which|where|why)$/i;
// Said of what is compared with Jane Cash, a "no" is praise: "No other account pays a higher rate
// than Jane Cash.", "Nothing beats Jane Cash's rate."
const AGAINST_IT = new RegExp(
  `\\b(?:than|beats?|beating|tops?|topping|rivals?)\\s+(?:${NAME})`,
  "i",
);
// What isn't yet said or settled, in the words that end it: "hasn't been announced", "hasn't been
// made public", "is yet to be worked out". The same words before a question (NOT_YET) and after a
// claim (NOT_KNOWN).
const SETTLED =
  "announced|decided|set|confirmed|determined|published|disclosed|shared|released|finali[sz]ed|settled|made public|worked out";
// Or denied after: "What rate Jane Cash will pay isn't known yet", "Jane Cash's APY hasn't been
// announced", "Jane Cash's FDIC status hasn't been shared yet", "... is still being decided", "...
// remains to be seen". Never where the sentence also says better ("Jane Cash's higher rate isn't
// set yet"). "Isn't shared", "isn't released" and "isn't settled" say something else ("isn't
// shared with your other accounts"), so those three count only after "been" or "yet to be".
const NOT_KNOWN = new RegExp(
  [
    "\\b(?:isn['’]t|is not|aren['’]t|are not)\\s+(?:yet\\s+)?(?:known|set|decided|announced|determined|published|confirmed|disclosed|finali[sz]ed|made public|worked out)\\b",
    `\\b(?:(?:hasn['’]t|has not|haven['’]t|have not)\\s+(?:yet\\s+)?been|(?:is|has) yet to be)\\s+(?:yet\\s+)?(?:known|${SETTLED})\\b`,
    "\\b(?:is|are)\\s+(?:still\\s+)?being\\s+(?:decided|determined|worked out|finali[sz]ed|settled)\\b",
    "\\b(?:remains?|(?:is|are|has|have)\\s+(?:still|yet))\\s+to\\s+be\\s+(?:seen|decided|determined|announced|confirmed|settled|set|worked out)\\b",
  ].join("|"),
  "gi",
);
// And after a part that opens by asking: "Whether Jane Cash will pay interest is still undecided",
// "What it will pay remains to be seen". Only there: "it will pay interest at a rate that's still
// unclear" says it will pay, and so does "when it opens, it will pay a rate that is undecided".
const STILL_OPEN =
  /\b(?:is|are|remains?)\s+(?:still\s+)?(?:yet\s+)?(?:undecided|unknown|unclear|uncertain|undetermined|unannounced|up in the air|an open question|to be (?:seen|decided|determined|announced|confirmed|settled|set))\b/gi;
const ASKS_FIRST = /^\s*(?:whether|what|how)\b/i;
// Not knowing, or not saying: "I can't say", "can't tell you", "I don't know", "I don't have any
// information", "I'm not sure", "no way to know", "too early to say", "nothing has been published".
// With what isn't known after it ("whether", "if", "that", "what", "how", "when"), it covers the
// rest of its part of the sentence, and the parts after it that ask the same way after a comma or
// "and" ("..., and what rate it will pay"), or list what isn't known ("..., including whether it
// will be FDIC insured"). "Can't say enough" and "can't wait to tell you" are neither. "How to" is
// a plan, not a question: what follows it is covered only from a question after it ("I'm not sure
// how to answer whether ...").
const UNKNOWN = new RegExp(
  [
    "(?:\\bcannot|\\bcan not|\\b(?:ca|could|wo|would)n['’]t|\\b(?:un|not )able to|\\bnot (?:going|in a position) to)\\s+(?:(?:really|honestly|yet|currently|actually|possibly|even|quite)\\s+)?(?:say|tell|promise|quote|confirm|guarantee|predict|speak|share|give|speculate|know|verify)\\b(?!\\s+enough\\b)",
    "\\b(?:do|does|did)(?:n['’]t| not)\\s+(?:(?:really|honestly|yet|currently|actually|even)\\s+)?(?:know|have\\s+(?:(?:any|the|enough|much|more|further|reliable|solid)\\s+){0,2}(?:information|info|details?|data|specifics|word|anything|knowledge|confirmation|insight))\\b",
    "(?:\\bnot|n['’]t)\\s+(?:(?:really|yet|quite|entirely)\\s+)?(?:sure|certain|clear|known|aware)\\b",
    "\\bno\\s+(?:(?:real|solid|reliable|public|official|firm)\\s+)?(?:information|info|idea|details?|word|data|confirmation|way (?:to|of) (?:know|tell|say)(?:ing)?)\\b",
    "\\b(?:unsure|uncertain|unknown|unclear|too (?:early|soon) to (?:say|tell|know))\\b",
    "\\bnothing\\s+(?:(?:has|is|was)\\s+)?(?:(?:been|yet)\\s+){0,2}(?:published|announced|shared|said|released|confirmed|known)\\b",
  ].join("|"),
  "i",
);
// Or not yet said or settled: "it hasn't been decided", "Jane hasn't yet announced", "it remains to
// be seen", "it's yet to be decided", "that's still being decided", "Jane is still deciding", "no
// decision has been made", "nothing has been decided", "nobody can say", "no one knows yet", "it's
// anyone's guess". Where none of the above is said in the part, these cover only what follows a
// question ("whether", "if", "what", "how", "when", "which", "where"), not "that" ("It hasn't been
// announced that Jane Cash will be FDIC insured" may be news held back), "why" or "how to" ("Jane
// is working out how to offer a higher rate" is a plan).
const NOT_YET = new RegExp(
  [
    `(?:\\b(?:has|have|had|is|are|was|were)(?:n['’]t|\\s+not)|['’](?:s|ve|re)\\s+not)\\s+(?:yet\\s+)?(?:been\\s+)?(?:said|${SETTLED})\\b`,
    "(?:\\bremain(?:s|ed)?|\\b(?:is|are|was|were|has|have)\\s+(?:still|yet)|['’](?:s|re)\\s+(?:still|yet))\\s+to\\s+be\\s+(?:seen|decided|determined|announced|confirmed|settled|set|worked out)\\b",
    // Not "the deciding factor".
    "(?:\\b(?:is|are|am|was|were)|['’](?:s|re|m))\\s+(?:still\\s+)?(?:deciding|weighing|working out|figuring out|being (?:decided|determined|worked out|finali[sz]ed|settled))\\b",
    "\\bno\\s+(?:(?:final|official|firm)\\s+)?(?:decision|announcement|telling|saying|knowing)\\b",
    "\\bnothing\\s+(?:(?:has|is|was)\\s+)?(?:(?:been|yet)\\s+){0,2}(?:decided|determined|finali[sz]ed|settled)\\b",
    "\\b(?:nobody|no(?:\\s+|-)one)\\s+(?:(?:yet|really|currently)\\s+)?(?:(?:can|could|will|would)\\s+(?:(?:really|honestly|yet|currently|actually|possibly)\\s+)?(?:say|tell|know|predict|confirm|guarantee|promise)|knows)\\b",
    "\\b(?:anyone|anybody)['’]s guess\\b",
  ].join("|"),
  "i",
);
const ASKS = /\b(?:whether|if|what|how(?!\s+to\b)|when|which|where)\b/i;
const WHAT = /\b(?:whether|if|that|what|how(?!\s+to\b)|when|which|where|why)\b/i;
// A part that asks on: "..., and whether it will be FDIC insured", "..., and how it will be
// insured". Not one that says what is: "..., which will be FDIC insured", "..., where it will earn
// more", "... and when it opens it will pay more", "... but when it opens ...", "..., and how to
// get its higher rate".
const ASKS_ON = /^\s*(?:(?:or|and|nor)\s+)?(?:whether|if|what|how(?!\s+to\b))\b/i;
const GOES_ON = /^(?:,\s+|\sand\s)$/i;
// Or one that lists what isn't known, from the question that opens it or one of its items: "...,
// including whether it will be FDIC insured", "..., such as its rate or whether it will be FDIC
// insured". What the list says before that question is said: "..., such as its higher rate". A
// list goes on asking into the part after it ("..., including its rate and whether it will be
// FDIC insured", "..., including when it opens and whether ..."), where that part asks on.
const LISTS_ON = /^\s*(?:including|such as|like)\s/i;
const ASK_WORD = /\b(?:whether|if|what|how(?!\s+to\b))\b/gi;
// The word before an item's question. Never "and": " and " ends a part of the sentence, so the
// item after it is a part that asks on.
const ITEM_OPENS = /^(?:including|as|like|or|nor)$/i;
const ITEM_OPENS_LETTERS = "including".length;
// What follows "why", or a "how" that exclaims rather than asks, is said, not unknown, and a "no"
// before it is of the telling: "I'm not sure why anyone would skip its higher rate", "I can't tell
// you how excited I am that ...", "how great its high yield will be", "how much I love that ...",
// "how anyone could pass it up".
const SAID_ANYWAY =
  "why|how\\s+(?:(?:very|so|really|truly)\\s+)?(?:excited|exciting|happy|glad|thrilled|pleased|proud|relieved|grateful|thankful|great|amazing|wonderful|awesome|incredible|fantastic|lucky)|how\\s+much\\s+(?:i|we)\\s+(?:love|like|appreciate|enjoy|admire|adore)|how\\s+(?:anyone|anybody|someone|people)\\s+(?:could|would|can|might)\\s+(?:pass|skip|ignore|resist|refuse|turn|say\\s+no|miss)";
const SAYS_ANYWAY = new RegExp(`^\\s*(?:(?:or|and|nor)\\s+)?(?:${SAID_ANYWAY})\\b`, "i");
const SAID_AFTER = new RegExp(`\\b(?:${SAID_ANYWAY})\\b`, "i");
// After one, only a question put after "or" asks again: "I can't say why it's late, or whether it
// will be FDIC insured."
const ASKS_AGAIN = /\b(?:or|nor)\s+(?:whether|if|what|how|when|which|where)\b/i;
// Taken back: "I can't promise anything except that it will be FDIC insured." And not knowing
// whether it was said is saying it: "I don't know if I mentioned that it's FDIC insured", "not sure
// if you've heard that it pays more".
const EXCEPT =
  /\b(?:except|besides|beyond|other than|apart from|aside from|only that|just that|more than that|but that)\b|\b(?:i|we|you)(?:['’](?:ve|re|d|ll))?\s+(?:(?:already|ever|just)\s+)?(?:mentioned|told|said|noted|heard|knew|know|noticed|saw|seen|realized?|realised?|caught|read)\b|\b(?:you|they)(?:['’]re| are| were)\s+aware\b/i;
// A part that carries on from what isn't known says what is: "..., and what I can say is that it
// will be FDIC insured."
const TAKEN_BACK =
  /\b(?:i|we)\s+(?:can|do|did|will|could)\s+(?:say|tell|share|confirm|promise|know)\b/i;
// The clause a figure sits in (as clauseAt in ./figure-ledger.ts), never split inside a figure or a
// date ("$8,400", "Oct 1, 2026").
const CLAUSE_BREAK = /;|:\s|,\s+(?=\D)|\s(?:and|but|while|whereas)\s|\s[—–]\s/g;

type Part = readonly [start: number, end: number];

// What is worked out once for the sentence being read: a long sentence asks the same of itself for
// each of its figures and claims.
function once<T>(make: (sentence: string) => T): (sentence: string) => T {
  let last: string | undefined;
  let made: T | undefined;
  return (sentence) => {
    if (made === undefined || sentence !== last) {
      made = make(sentence);
      last = sentence;
    }
    return made;
  };
}
// And what is worked out once for each place in it.
function onceAt<T>(make: (sentence: string, at: number) => T): (sentence: string, at: number) => T {
  let last: string | undefined;
  let made = new Map<number, T>();
  return (sentence, at) => {
    if (sentence !== last) {
      made = new Map();
      last = sentence;
    }
    if (!made.has(at)) made.set(at, make(sentence, at));
    return made.get(at) as T;
  };
}
// The parts of a sentence between breaks of one kind.
const partsBy = (breaks: RegExp) =>
  once((sentence: string): Part[] => {
    const parts: Part[] = [];
    let start = 0;
    for (const m of sentence.matchAll(breaks)) {
      const index = m.index ?? 0;
      parts.push([start, index]);
      start = index + m[0].length;
    }
    parts.push([start, sentence.length]);
    return parts;
  });
const clausesOf = partsBy(CLAUSE_BREAK);
const denialPartsOf = partsBy(DENIAL_BREAK);
// Which part a place in the sentence sits in: the last one that starts at or before it.
function partAt(parts: readonly Part[], at: number): number {
  let low = 0;
  let high = parts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (parts[middle][0] <= at) low = middle;
    else high = middle - 1;
  }
  return low;
}

// Where the whole word a claim sits in starts: "isn't FDIC-insured" denies "insured" too. Walked
// back a letter at a time, and no further than the claim asked about before it, so a long run of
// letters costs no more than its length however many claims it holds.
const WORD_LETTER = /[\w'’-]/;
function wordStarter() {
  let last: string | undefined;
  let lastAt = -1;
  let lastStart = -1;
  return (sentence: string, at: number): number => {
    if (sentence !== last) {
      last = sentence;
      lastAt = -1;
    }
    let start = at;
    while (start > 0 && WORD_LETTER.test(sentence[start - 1])) {
      start -= 1;
      // The same word as the last claim's: it starts where that one did.
      if (start === lastAt) {
        start = lastStart;
        break;
      }
    }
    lastAt = at;
    lastStart = start;
    return start;
  };
}
const wordStart = wordStarter();
const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean);
// The last few words before a place, back to where its part starts, and whether that is all of
// them. Walked back, so a long part costs no more than the words asked for.
function wordsBefore(sentence: string, start: number, end: number, count: number) {
  const words: string[] = [];
  let at = end;
  while (words.length < count) {
    while (at > start && /\s/.test(sentence[at - 1])) at -= 1;
    if (at <= start) return { words, all: true };
    const wordEnd = at;
    while (at > start && !/\s/.test(sentence[at - 1])) at -= 1;
    words.unshift(sentence.slice(at, wordEnd));
  }
  return { words, all: false };
}
// The word before a place where it is a short one ("or whether", "such as whether"): the last word
// before the spaces before it, else "" (after a mark, as in "zz-if", or where that word is longer
// than `longest`). Walked back no further, so a long word holding many questions costs no more
// than its length.
function shortWordBefore(text: string, at: number, longest: number): string {
  let end = at;
  while (end > 0 && /\s/.test(text[end - 1])) end -= 1;
  if (end === at && at > 0) return "";
  let start = end;
  while (start > 0 && !/\s/.test(text[start - 1])) {
    start -= 1;
    if (end - start > longest) return "";
  }
  return text.slice(start, end);
}
// Whether the word before a unit is an amount, as AMOUNT reads it ("300 dollars", "$1,200
// dollars", "fifty bucks", "a few cents"). AMOUNT's figure or counting word ends that word, after
// its start or a mark, so only the run of letters, figures, commas and full stops that ends it,
// and the mark before that, decide: a run with both letters and figures, or more letters than the
// longest counting word, is none. Walked back no further, so a long word full of units ("dollars-
// dollars-...") costs no more than its length.
const COUNT_WORD_LETTERS = "thousand".length;
function amountBefore(sentence: string, at: number): boolean {
  let end = at;
  while (end > 0 && /\s/.test(sentence[end - 1])) end -= 1;
  let start = end;
  let letters = 0;
  let figures = 0;
  while (start > 0 && /[\w.,]/.test(sentence[start - 1])) {
    if (/[\d.,]/.test(sentence[start - 1])) figures += 1;
    else letters += 1;
    if ((letters > 0 && figures > 0) || letters > COUNT_WORD_LETTERS) return false;
    start -= 1;
  }
  return AMOUNT.test(sentence.slice(Math.max(0, start - 1), end));
}
// The first denial within reach of the claim, and no floor between them. One that says yes is no
// denial, and nor is the word that opens a question ("Isn't Jane Cash FDIC insured?"). Worked out
// once for each word a claim sits in: a long word can hold many claims.
function deniedBefore(sentence: string, at: number): boolean {
  return deniedBeforeWord(sentence, wordStart(sentence, at));
}
const deniedBeforeWord = onceAt((sentence: string, word: number): boolean => {
  const parts = denialPartsOf(sentence);
  const [start] = parts[partAt(parts, word)];
  if (word <= start || !/\s/.test(sentence[word - 1])) return false;
  // A few words more than the reach, to see a "why" or who it is said of before the first of them.
  const { words, all } = wordsBefore(sentence, start, word, DENIAL_REACH + 5);
  const asks = all && start === 0 && sentence.trimEnd().endsWith("?");
  for (let i = Math.max(0, words.length - DENIAL_REACH - 1); i < words.length; i += 1) {
    if (!DENIAL_WORD.test(words[i])) continue;
    const next = words[i + 1] ?? "";
    const after = words[i + 2] ?? "";
    const theirs =
      FACTIVE.test(/^(?:be|have)$/i.test(next) ? after : next) &&
      words.slice(Math.max(0, i - 3), i).some((w) => THEM.test(w)) &&
      !ASKS_WHAT.test(after) &&
      !ASKS_WHAT.test(words[i + 3] ?? "");
    const saysYes =
      (i === 0 && asks) ||
      (i > 0 && /^why$/i.test(words[i - 1])) ||
      SAYS_YES.test(next) ||
      (ARTICLE.test(next) && SAYS_YES.test(after)) ||
      ENOUGH.test(after) ||
      theirs ||
      NOBODY_KNOWS.test(words.slice(i, i + 5).join(" ")) ||
      SAID_AFTER.test(words.slice(i + 1).join(" "));
    if (!saysYes) return !words.slice(i + 1).some((w) => FLOOR.test(w));
  }
  return false;
});
// Where each part of a sentence last says "isn't known" or "hasn't been announced", or, in a part
// that opens by asking, "is still undecided" (-1 when it doesn't): a claim before that is denied
// after it is said.
const notKnownAt = once((sentence: string): number[] =>
  denialPartsOf(sentence).map(([start, end]) => {
    const part = sentence.slice(start, end);
    const last = [...part.matchAll(NOT_KNOWN)].at(-1)?.index ?? -1;
    const open = ASKS_FIRST.test(part) ? ([...part.matchAll(STILL_OPEN)].at(-1)?.index ?? -1) : -1;
    const at = Math.max(last, open);
    return at >= 0 ? start + at : -1;
  }),
);
const saysBetter = once((sentence: string) => BETTER_WORD.test(sentence));
function deniedAfter(sentence: string, at: number): boolean {
  const k = partAt(denialPartsOf(sentence), at);
  return notKnownAt(sentence)[k] >= at && !saysBetter(sentence);
}
// Where each part of a sentence says something isn't known: where saying so ends, where what isn't
// known starts after it, and where it's taken back (each -1 when it isn't there).
type Doubt = { said: number; what: number; except: number };
const doubtsOf = once((sentence: string): (Doubt | null)[] =>
  denialPartsOf(sentence).map(([start, end]) => {
    const part = sentence.slice(start, end);
    const unknown = UNKNOWN.exec(part);
    const doubt = unknown ?? NOT_YET.exec(part);
    if (!doubt) return null;
    const said = doubt.index + doubt[0].length;
    const rest = part.slice(said);
    const what = (unknown ? WHAT : ASKS).exec(rest);
    const except = EXCEPT.exec(rest);
    // "Most people don't know that ..." says it's so.
    const theirs =
      what !== null && /^that$/i.test(what[0]) && THEIR_DOUBT.test(part.slice(0, doubt.index));
    let asks = what !== null && !theirs ? what.index : -1;
    if (what !== null && asks >= 0 && SAYS_ANYWAY.test(rest.slice(asks))) {
      const from = asks + what[0].length;
      const again = ASKS_AGAIN.exec(rest.slice(from));
      asks = again ? from + again.index : -1;
    }
    return {
      said: start + said,
      what: asks >= 0 ? start + said + asks : -1,
      except: except ? start + said + except.index : -1,
    };
  }),
);
// Where each part of a sentence goes on asking from the part before (-1 when it doesn't): from its
// start where it asks on, from the question that opens one of its items where it lists, and from
// its end where it lists with no item that asks ("..., including its rate"), so that it carries
// the asking into the part after it and says nothing of what isn't known itself. A part right
// after one that lists, asks on or says something isn't known goes on listing the same way: "...,
// including its rate, timing, or whether it will be FDIC insured", "I don't know its rate, timing
// or whether it will be FDIC insured". What it says before an item that asks is said.
const asksFrom = once((sentence: string): number[] => {
  const parts = denialPartsOf(sentence);
  const doubts = doubtsOf(sentence);
  let listing = false;
  return parts.map((_, k) => {
    const from = askingFrom(sentence, parts, k, listing);
    listing = from >= 0 || doubts[k] !== null;
    return from;
  });
});
function askingFrom(sentence: string, parts: readonly Part[], k: number, listing: boolean) {
  const [start, end] = parts[k];
  if (k === 0 || !GOES_ON.test(sentence.slice(parts[k - 1][1], start))) return -1;
  const part = sentence.slice(start, end);
  if (TAKEN_BACK.test(part) || EXCEPT.test(part)) return -1;
  if (ASKS_ON.test(part)) return SAYS_ANYWAY.test(part) ? -1 : start;
  if (!listing && !LISTS_ON.test(part)) return -1;
  for (const ask of part.matchAll(ASK_WORD)) {
    const at = ask.index ?? 0;
    if (ITEM_OPENS.test(shortWordBefore(part, at, ITEM_OPENS_LETTERS))) {
      return SAYS_ANYWAY.test(part.slice(at)) ? -1 : start + at;
    }
  }
  return end;
}
// Whether what is said at a place is what isn't known: after "can't say whether ..." in its part of
// the sentence, or in a part that asks on from one ("..., and what rate it will pay"), after its
// question.
function notKnown(sentence: string, at: number): boolean {
  const parts = denialPartsOf(sentence);
  const doubts = doubtsOf(sentence);
  let k = partAt(parts, at);
  const here = doubts[k];
  if (here && here.what >= 0 && here.what < at && (here.except < 0 || here.except > at)) {
    return true;
  }
  const from = asksFrom(sentence);
  if (from[k] < 0 || from[k] > at) return false;
  while (k > 0 && from[k] >= 0) {
    k -= 1;
    if (doubts[k]) return true;
  }
  return false;
}
const againstIt = once((sentence: string) => AGAINST_IT.test(sentence));
const denied = (sentence: string, at: number) =>
  (!againstIt(sentence) && deniedBefore(sentence, at)) ||
  notKnown(sentence, at) ||
  deniedAfter(sentence, at);

type Kind = "figure" | "money" | "percent" | "date" | "when" | "rate" | "insured" | "account";
type Said = { at: number; kind: Kind };

const WHY: Record<Kind, string> = {
  figure: "gives Jane Cash a figure",
  money: "gives Jane Cash a figure",
  percent: "gives Jane Cash a rate",
  date: "gives Jane Cash a date",
  when: "gives Jane Cash a date",
  rate: "says what Jane Cash will pay or earn",
  insured: "says Jane Cash is insured, FDIC, a bank account or a savings account",
  account: "says Jane Cash is insured, FDIC, a bank account or a savings account",
};
const TELL =
  "Jane can't give Jane Cash a rate, figure, date or outcome: leave them out, and keep their own figures out of any sentence that names Jane Cash or points back at it";

type Span = { at: number; end: number };
const spans = (sentence: string, pattern: RegExp): Span[] =>
  [...sentence.matchAll(pattern)].map((m) => {
    const index = m.index ?? 0;
    return { at: index, end: index + m[0].length };
  });

// The clause a place in the sentence sits in, and what it says, worked out once for each clause.
type Clause = {
  start: number;
  // Whether it opens the sentence, itself or through the clauses it takes its subject from: a
  // pointer there points at the sentence before, where one further on may point within its own.
  first: boolean;
  back: boolean;
  pays: boolean;
  time: boolean;
  other: boolean;
  // Whether it says a rate is paid, earned or better. A claim word that is itself what isn't known
  // says nothing of a rate before it: "..., such as its rate or whether it will be FDIC insured",
  // where "will" is in the next item's question.
  claims: boolean;
  // Where it first names an account or a bank that isn't Jane Cash's (-1 when it names none), or
  // 0 when the clauses its subject comes from do.
  heldAt: number;
};
function clauseReader() {
  let last: string | undefined;
  let read: (Clause | undefined)[] = [];
  return (sentence: string, at: number): Clause => {
    if (sentence !== last) {
      read = [];
      last = sentence;
    }
    const parts = clausesOf(sentence);
    const k = partAt(parts, at);
    const known = read[k];
    if (known) return known;
    const textOf = (i: number) => sentence.slice(parts[i][0], parts[i][1]);
    const text = textOf(k);
    // A relative clause's own "it" is what the clause before names: "..., where it earns 0.01%".
    const own = text.slice(NO_SUBJECT.exec(text)?.[1]?.length ?? 0);
    let carried = "";
    let from = k;
    while (from > 0 && k - from < CARRY_CLAUSES && NO_SUBJECT.test(textOf(from))) {
      from -= 1;
      carried = `${textOf(from)} ${carried}`;
    }
    const is = carried !== "" && !WOULD.test(text) && !WOULD.test(carried);
    const put =
      carried !== "" &&
      !OTHER.test(own) &&
      (PUT_THERE.test(carried) || (MOVED_IN.test(carried) && MOVES.test(carried))) &&
      !STAYS_THEIRS.test(carried);
    const held = HELD_ELSEWHERE.exec(text);
    const clause: Clause = {
      start: parts[k][0],
      first: from === 0,
      back: BACK.test(own) || (carried !== "" && BACK.test(carried)) || put,
      pays: PAY_WORD.test(text),
      time: TIME_WORD.test(text),
      other: OTHER.test(own) || (is && !put && OTHER.test(carried)),
      claims: [...text.matchAll(CLAIM_WORD)].some(
        (m) => !notKnown(sentence, parts[k][0] + (m.index ?? 0)),
      ),
      heldAt: is && HELD_ELSEWHERE.test(carried) ? 0 : held ? parts[k][0] + held.index : -1,
    };
    read[k] = clause;
    return clause;
  };
}
const clauseAt = clauseReader();

// Everything a sentence says that a sentence about Jane Cash may not: its numbers, dates and named
// times however they're put, its claims unless denied. A date first where a number starts one. A
// time said in words is none where it's what isn't known ("I don't know if it opens this year."); a
// plain "no" doesn't unsay one ("Jane Cash won't open in the coming weeks."), and nothing unsays a
// number.
function saidIn(sentence: string): Said[] {
  const as =
    (kind: Kind) =>
    ({ at }: Span): Said => ({ at, kind });
  const of = (kind: Kind, pattern: RegExp) =>
    spans(sentence, pattern).map((span) => ({ ...span, kind }));
  const claims = [
    ...of("date", TIMING),
    ...of("rate", APY),
    ...of("rate", RATE_WORD).filter(({ at }) => clauseAt(sentence, at).claims),
    ...of("rate", PAYS_MORE),
    ...of("rate", MORE_THAN),
    ...of("rate", BEATS),
    ...of("rate", HIGH_YIELD),
    ...of("rate", MORE_OF),
    ...of("rate", BONUS),
    ...of("insured", INSURED),
    ...of("account", ACCOUNT),
  ].sort((a, b) => a.at - b.at);
  // Claim words that touch are denied together, from the first of them, worked out once for them
  // all.
  let reach = -1;
  let firstDenied = false;
  const claimed = claims.filter((claim) => {
    const touches =
      reach >= 0 &&
      (claim.at <= reach || (claim.at === reach + 1 && /[\s-]/.test(sentence[reach])));
    if (!touches) firstDenied = denied(sentence, claim.at);
    reach = Math.max(reach, claim.end);
    return !firstDenied;
  });
  const known = ({ at }: Span) => !notKnown(sentence, at);
  return [
    ...spans(sentence, DATE).filter(known).map(as("date")),
    ...spans(sentence, MONTH_NAMED).filter(known).map(as("when")),
    ...spans(sentence, MONTH_WRITTEN).filter(known).map(as("when")),
    ...spans(sentence, SEASON_NAMED).filter(known).map(as("when")),
    ...spans(sentence, NUMBER).map(as("figure")),
    ...spans(sentence, MONEY_SIGN).map(as("money")),
    ...spans(sentence, MONEY_UNIT)
      .filter(({ at }) => amountBefore(sentence, at))
      .map(as("money")),
    ...spans(sentence, PERCENT).map(as("percent")),
    ...claimed.map(({ at, kind }): Said => ({ at, kind })),
  ].sort((a, b) => a.at - b.at);
}

// A sentence of a few words that names nothing else keeps the subject: an aside ("Good question.",
// "I'm not sure.", "Not announced yet."). A question asks about something of its own.
const aside = (sentence: string) =>
  wordsOf(sentence).length <= BRIEF_WORDS &&
  !OTHER.test(sentence) &&
  !/[?:]$/.test(sentence.trim());
// A line that leads into a list keeps it too ("Here's what's planned:", "Here's what I know:"),
// unless it turns to the person or to something else ("Here's what you can do now:", "In the
// meantime, a few options:").
const leadsIn = (sentence: string) =>
  sentence.trim().endsWith(":") &&
  !OTHER.test(sentence) &&
  !YOU.test(sentence) &&
  !SOMETHING_ELSE.test(sentence);

// Nothing else is named but what the sentence compares with: "A higher rate than most banks."
const comparedOnly = once((sentence: string) => {
  const than = THAN.exec(sentence);
  return !OTHER.test(
    than
      ? `${sentence.slice(0, than.index)} ${sentence.slice(than.index + than[0].length)}`
      : sentence,
  );
});
const nobodyElse = once((sentence: string) => !OTHER.test(sentence) && !SOMEONE.test(sentence));
const noMoney = once(
  (sentence: string) => !sentence.includes("$") && sentence.search(MONEY_UNIT) < 0,
);
const onlyAnAccount = once(
  (sentence: string) =>
    !/[a-z0-9]/i.test(sentence.replace(ACCOUNT, " ").replace(HIGH_YIELD, " ").replace(FILLER, " ")),
);

// Whether what a sentence right after one about Jane Cash says is of Jane Cash (see the top).
function aboutIt(sentence: string, said: Said, whenItOpens: boolean): boolean {
  const clause = clauseAt(sentence, said.at);
  const back = clause.back || whenItOpens;
  const { pays, other } = clause;
  switch (said.kind) {
    case "figure":
      return back && pays;
    case "money":
      // A dollar figure said of "it" whatever the verb ("It would add about $300 a year."), where
      // "it" opens the sentence: further on it may be their own ("..., and they total $45.97").
      return back && (pays || (!other && (clause.first || whenItOpens)));
    case "percent":
      return (back && pays) || !other || comparedOnly(sentence);
    case "rate":
      return back || !other || comparedOnly(sentence);
    case "date":
      // A time with nothing and nobody else named answers when: "Next spring.", "Launch: March
      // 2027.", "Probably in the first half of 2027."
      return back || (clause.time && !other) || nobodyElse(sentence);
    case "when":
      // A month's or a season's name alone is a time the same way, but not beside a dollar figure
      // nobody said was Jane Cash's: "November spending came to $3,200."
      return back || (clause.time && !other) || (nobodyElse(sentence) && noMoney(sentence));
    case "insured":
      // With no other account named before it, it's Jane Cash that is insured: "Deposits will be
      // FDIC insured.", "Yes, FDIC insured."
      return back || clause.heldAt < 0 || clause.heldAt > said.at;
    case "account":
      return back || onlyAnAccount(sentence);
  }
}

// Where a reading has got to: whether the sentence before was about Jane Cash, and whether the
// lines below are the items of a list about it: under a line that names it or points back at it
// ("Here's what I know about Jane Cash:", "Here's what it pays:"), where every item is its own
// ("its"), or under one that only leads on from a sentence about it ("Here's what's planned:"),
// where an item that names something else is that thing's ("after").
type List = false | "its" | "after";
type Place = { about: boolean; list: List };

// Reads the lines of `part` on from `place`, adds what an answer's sentences say that they may not
// to `claims`, and says where the reading has got to.
function readOn(part: string, answer: boolean, place: Place, claims: JaneCashClaim[]): Place {
  let { about, list } = place;
  for (const line of linesOf(part)) {
    // The list a line is an item of, where it is one.
    const under: List = list && LIST_ITEM.test(line) ? list : false;
    list = under;
    const sentences = sentencesOf(line, answer);
    sentences.forEach((pieces, i) => {
      const sentence = pieces.join(" ");
      if (MARK_ONLY.test(sentence)) return;
      const text = sentence
        .replace(LIST_ITEM, (m) => " ".repeat(m.length))
        .replace(NOT_A_FIGURE, (m) => " ".repeat(m.length));
      const item = under === "its" || (under === "after" && !OTHER.test(text) && !YOU.test(text));
      const named = item || (answer ? namesJaneCash(text) : asksAboutJaneCash(text));
      // A sentence that neither names Jane Cash nor follows one about it says nothing of it, and
      // the next isn't read as following it: it is read no further. Most answers never name Jane
      // Cash, and a streamed answer is read again at each release, so they cost a name check a
      // sentence.
      if (!named && !about) return;
      const follows = !named && about;
      const said = saidIn(text);
      const whenItOpens = follows && WHEN_IT_OPENS.test(text.trim());
      const wrong = named
        ? said[0]
        : follows
          ? said.find((s) => aboutIt(text, s, whenItOpens))
          : undefined;
      if (wrong && answer) {
        // Every piece of a sentence the split broke: none is left standing alone ("Jane Cash
        // vs.").
        for (const piece of pieces) {
          claims.push({ sentence: piece, why: `${WHY[wrong.kind]}. ${TELL}` });
        }
      }
      const pointsBack = follows && (BACK.test(text) || wrong !== undefined);
      about = named || pointsBack || (follows && (aside(text) || leadsIn(text)));
      if (about && i === sentences.length - 1 && sentence.endsWith(":")) {
        list = named || pointsBack ? "its" : "after";
      }
    });
  }
  return { about, list };
}

// Where an answer starts: after the person's question, read only to know whether it was about Jane
// Cash, and in no list.
const answerStart = (after: string): Place => ({
  about: readOn(after, false, { about: false, list: false }, []).about,
  list: false,
});

// The sentences of an answer that say what they may not about Jane Cash, one entry each. `after` is
// what came before the answer, read only to know whether it starts about Jane Cash: the person's
// question, so "It will pay 4%." in answer to "what will Jane Cash pay?" is about it.
export function janeCashClaims(
  text: string,
  { after = "" }: { after?: string } = {},
): JaneCashClaim[] {
  const claims: JaneCashClaim[] = [];
  readOn(text, true, answerStart(after), claims);
  return claims;
}

// The sentences of a blocked answer that a cut may keep (factsOnly in ./claude.ts), in order: none
// that fails in the whole answer read after the question, or read after the question and the
// sentences kept before it, a line each, as the final check would read what is shown. Where that
// reading has got to is carried from each kept sentence to the next, so each is read once, not
// with everything kept before it read again.
export function janeCashKept(
  text: string,
  sentences: readonly string[],
  { after = "" }: { after?: string } = {},
): string[] {
  const inAnswer = new Set(janeCashClaims(text, { after }).map((c) => c.sentence));
  // What reading the kept sentences fails: never one of them whole, but a piece of one, which a
  // later sentence may be word for word.
  const failedKept = new Set<string>();
  let place = answerStart(after);
  const kept: string[] = [];
  for (const sentence of sentences) {
    const claims: JaneCashClaim[] = [];
    const next = readOn(sentence, true, place, claims);
    const fails =
      inAnswer.has(sentence) ||
      failedKept.has(sentence) ||
      claims.some((c) => c.sentence === sentence);
    if (fails) continue;
    kept.push(sentence);
    place = next;
    for (const claim of claims) failedKept.add(claim.sentence);
  }
  return kept;
}
