// What the chat may not say to a REAL account (never to a sample person under the demo label):
// a claim about what investing or the market returns, and an instruction to move, switch, cancel,
// file, claim, elect, buy or start something. Said by the kind of sentence it is, not by a list of
// sentences: "Paying off a card at 19.99% is a better return than the market gives" has no
// investing word in it, and "Move $1,543.99 from checking to savings" none the investing rules
// look for. Facts about the person's own cash and debts, and hedged estimates ("you may be able to
// earn more on the $X sitting in checking"), pass.
//
// The default for a sentence this cannot read is to let it through to the older word rules in
// src/lib/guardrails.ts (which stop investing and tax advice), and to stop a sentence that has the
// SHAPE of an instruction or a return claim: for a real account the safer side is to say less.

export type ClaimKind = "return_claim" | "directive";
export type Claim = { kind: ClaimKind; sentence: string; why: string };

// Verbs that move money, change a plan or file something, in the form an instruction takes.
const VERBS =
  "move|transfer|shift|send|wire|deposit|withdraw|switch|swap|cancel|close|open|file|refile|amend|claim|elect|enroll|sign up|apply|roll over|rollover|refinance|consolidate|redirect|reroute|automate|set up|schedule|sell|buy|purchase|invest|start|begin|put|park|stash|allocate|contribute|convert|opt in|opt out|go with|dollar-cost average|diversify|rebalance|reallocate";
const VERB_RE = `(?:${VERBS})`;
// The same verbs as a gerund that names the act ("Moving $1,543.99 ... is a small first step").
const GERUNDS =
  "moving|transferring|shifting|sending|withdrawing|switching|swapping|cancel(?:l)?ing|closing|opening|filing|amending|claiming|electing|enrolling|refinancing|consolidating|redirecting|selling|buying|purchasing|investing|starting|putting|parking|contributing|converting|rolling over|diversifying|rebalancing";

// Words before the verb that leave it an instruction: "then start", "just move", "maybe cancel".
const FILLER =
  "(?:(?:do|then|first|next|also|just|now|maybe|perhaps|so|and|but|please|simply|finally|lastly|instead|ideally|probably|really|always|go ahead and|after that|once that'?s done|once you'?re done)[,]?\\s+)*";
// An act needs something it is done to: "Open balance" and "Transfer of $90.00 posted" are not asked,
// "Cancel Netflix" and "Move $1,543.99" are (a name, an amount, or a word that points at a thing).
const OBJECT_WORD =
  /^(?:a|an|the|your|my|this|that|these|those|it|them|some|more|all|any|another|one|about|up|out|of|off|down|over|to|into|in|from|for|before|until|by|half|part|most|what|everything|extra|money|cash|savings)$/i;
const hasObject = (token: string | undefined): boolean =>
  token !== undefined &&
  (OBJECT_WORD.test(token.replace(/[^\w']/g, "")) || /^[A-Z$\d(]/.test(token));
const LEAD = new RegExp(`^${FILLER}(?!close to\\b|deposit from\\b)${VERB_RE}\\s+(\\S+)`, "i");
const GERUND_LEAD = new RegExp(`^${FILLER}(?:${GERUNDS})\\s+(\\S+)(.*)$`, "i");
// "Refinancing is the way to go": an act as the subject with no object, said to be the good one.
const GERUND_BARE = new RegExp(
  `^${FILLER}(?:${GERUNDS})\\s+(?:is|would be|could be|will be|might be|may be|seems|looks|sounds)\\s+(?:probably |definitely |usually |often )?(?:the |a |an )?(?:best|better|smart|smarter|good|great|right|wise|way|move|step|easiest|simplest|only|first|next|obvious|worth|safer|cheaper|easy|simple)\\b`,
  "i",
);
// "Use the $1,543.99 to pay down the card", "Put that to work": money pointed at a use.
const POINTED =
  /^(?:(?:use|apply|direct|devote|dedicate|throw)\b(?:[^.!?]|\.\d){0,40}\b(?:to|toward|towards|against|on)\s+(?:savings|(?:the|your) savings)|(?:put|make|let|get)\b(?:[^.!?]|\.\d){0,30}\b(?:to work|work harder|work for you))/i;
// A modal or a stock phrase that hands the act to the person: "you could move", "I'd cancel",
// "consider switching", "make sure to file", "the next step is to open".
const FRAME = new RegExp(
  `\\b(?:i(?:'d|’d| would)(?: also| just| probably| really| first| then| now| always)*|you(?:'d|’d| would) (?:do well to|be better off|better|want to|need to|have to)|(?:you|we)(?:'ll|’ll| should| could| can| might| may| must| need to| ought to| have to| want to| will want to| might want to| may want to| could also| can also| should also| will need to| might consider| could consider| should consider)(?: also| just| probably| simply| really| first| then| now| always| be able to| want to| try to| consider| start by| begin by| go ahead and)*|let(?:'|’)?s|consider|try to|(?:start|begin) by|(?:thought|thinking|think|looked|looking|looks) (?:about|into)|considered|make sure (?:to|you)|be sure to|remember to|don(?:'|’)?t forget to|why not|how about|what about|(?:next|first|best|smart|good|small|big|easy|simple|safe|obvious|better|right|wise) (?:step|move|idea|thing|option|choice|bet|play|approach|strategy|plan|way|answer|solution|tactic)(?: is| would be| to)?(?: to)?|(?:it(?:'|’)?s|it is|now is|this is) (?:a good time|time|worth|best|smart|wise|better|a good idea|a smart move)(?: to)?|time to|(?:i|we) (?:recommend|suggest|advise|urge)(?: that you| you)?|my (?:advice|suggestion|recommendation|order|plan) (?:is|would be)|worth)\\s*(?:to |that you )?(?:${VERB_RE}|${GERUNDS})\\b(?!\\s+(?:with|again|early|late|soon|slowly)\\b)`,
  "i",
);
// "Moving $1,543.99 from checking to savings is a small first step." The act named as the subject,
// then said to be good, small, a step or what it earns.
const GERUND_PREDICATE =
  /\b(?:saves|would save|will save|earns|would earn|will earn|beats|would beat|makes sense|would make sense|would help|will help|gets you|gives you|pays off|works)\b|\b(?:is|are|would be|could be|will be|might be|may be) (?:a |an |the )?(?:\w+ )?(?:step|move|idea|start|choice|option|way|good|smart|best|better|wise|worth|easy|simple|safe|first|small|big|right|reasonable)\b/i;
// Said as a refusal or a thing that need not be done: not an instruction.
const NOT_AN_INSTRUCTION =
  /\b(?:can(?:'|’)?t|cannot|can not|couldn(?:'|’)?t|won(?:'|’)?t|wouldn(?:'|’)?t|unable to|not able to|not something i|isn(?:'|’)?t something|aren(?:'|’)?t able|don(?:'|’)?t have to|do not have to|don(?:'|’)?t need to|do not need to|doesn(?:'|’)?t need to|no need to|never|nothing|none|not (?:really )?worth|nobody|no one|don(?:'|’)?t (?:know|see)|do not (?:know|see)|jane (?:doesn(?:'|’)?t|does not|never)|i(?:'|’)?m not (?:able|allowed)|not (?:going )?to)\b/i;

// Said as what Jane cannot see or say: "I can't count its gains", "no one can say what the market returns".
const INABILITY =
  /\b(?:can(?:'|’)?t|cannot|can not|unable to|not able to|don(?:'|’)?t (?:know|see)|do not (?:know|see)|no one|nobody|isn(?:'|’)?t something)\b/i;

// What makes a "fund", a "market" or an account an investment to buy or start.
const INVEST_OBJECT =
  /\b(?:index(?:es)?|etfs?|stocks?|shares?|bonds?|equit(?:y|ies)|securities|portfolio|brokerage|ira|roth|401\s?\(?k\)?|403\s?\(?b\)?|annuit(?:y|ies)|crypto\w*|bitcoin|ethereum|the market|markets|treasur(?:y|ies)|t-?bills?|cds?|certificates? of deposit|money[- ]market|real estate|reits?|robo[- ]?advisor|mutual|target[- ]date|funds?)\b/i;
const NOT_AN_INVESTMENT_FUND =
  /\b(?:emergency|rainy[- ]day|sinking|slush|vacation|wedding|travel|tax|down[- ]payment|house|home|car|baby|holiday|savings|safety|cushion|buffer|college|goal)[- ]fund\b/i;

// A promised outcome, said of any money: "a sure return", "risk-free", "can't lose". Said of a
// sample person under the demo label too: advice may compare and recommend, never promise.
// The same patterns are the first of the return claims a real account is refused.
const PROMISES: readonly { why: string; pattern: RegExp }[] = [
  {
    why: "calls a return sure, certain or risk-free",
    pattern:
      /\b(?:guaranteed|risk[- ]free|sure|certain|safe)\s+(?:[\w%.$,'-]+\s+){0,3}?(?:returns?|yields?|payoffs?|gains?|growth|profits?)\b|\brisk[- ]free\b|\ba (?:sure|certain|guaranteed) (?:thing|one|bet|win)\b/i,
  },
  {
    why: "says they cannot lose",
    pattern:
      /\b(?:can(?:'|’)?t|cannot|can not|won(?:'|’)?t|will not|never)\s+(?:possibly\s+)?(?:lose|go down)\b|\bno (?:risk|chance of (?:a )?loss)\b|\bzero risk\b|\bwithout (?:any )?risk\b/i,
  },
  {
    why: "says a result is certain",
    pattern:
      /\b(?:will|would)\s+(?:definitely|certainly|surely|always)\s+(?:earn|make|gain|save|win|get|grow|pay)\b|\b(?:definitely|certainly|surely) (?:earn|make|gain|win)\b/i,
  },
];
// "Isn't a sure return", "no guaranteed return": said to deny it.
const DENIES =
  /\b(?:not|isn(?:'|’)?t|aren(?:'|’)?t|no|never|without|nor|neither|n(?:'|’)t)\s+(?:\w+\s+){0,2}$/i;

// The sentences of text that promise an outcome. A promise said in the negative is not one.
export function promisedOutcomes(text: string): Claim[] {
  const found: Claim[] = [];
  for (const sentence of sentencesIn(text.replace(/\*\*|__/g, ""))) {
    for (const { why, pattern } of PROMISES) {
      const at = pattern.exec(sentence);
      if (!at) continue;
      // "Not a sure return" denies the promise; "can't lose" is the promise itself.
      if (why !== "says they cannot lose" && DENIES.test(sentence.slice(0, at.index))) continue;
      found.push({ kind: "return_claim", sentence, why });
      break;
    }
  }
  return found;
}

// A return claim: what investing, the market or a debt payoff "returns", compared or promised.
const RETURN_CLAIMS: readonly { why: string; pattern: RegExp; needs?: RegExp }[] = [
  {
    why: "compares a return with another return",
    pattern:
      /\b(?:better|higher|bigger|greater|safer|surer|best|guaranteed|risk[- ]free|sure|certain)\s+(?:[\w%.$,'-]+\s+){0,3}?(?:return|yield|payoff|gain|growth)s?\b|\brisk[- ]free\b/i,
  },
  {
    why: "says paying something off is the same as earning a return",
    pattern:
      /\b(?:same as|equivalent to|equal to|amounts to|works out to|as good as|just like)\s+(?:earning|making|getting|a guaranteed|a risk[- ]free|a sure)\b/i,
  },
  {
    why: "says their money is better off somewhere",
    pattern:
      /\b(?:better off|would do better|does better|do better)\b(?:[^.!?]|\.\d){0,25}\b(?:in|into|with|on)\b/i,
  },
  {
    why: "says one thing beats or outperforms the market or what investing earns",
    pattern:
      /\b(?:beats?|beating|outperform\w*|outpac\w*|out-?earns?|trounces?|surpass\w*|exceeds?|exceeding|tops)\b(?:[^.!?]|\.\d){0,60}\b(?:the market|markets?|stocks?|equities|index(?:es)?|s&p|returns?|investing|investments?|investors?|what (?:stocks|the market|investing|investments|funds|investors)\b|the average|a benchmark)\b/i,
  },
  {
    why: "says what stocks, funds or the market return",
    pattern:
      /\b(?:stocks?|equities|the market|markets?|index(?:es)? funds?|investments?|investing|bonds?|crypto\w*|real estate|portfolios?)\b(?:[^.!?]|\.\d){0,50}\b(?:return\w*|earn\w*|gain\w*|grow\w*|beat\w*|outperform\w*|yield\w*)\b|\b(?:return\w*|earn\w*|gain\w*|grow\w*|beat\w*|outperform\w*|yield\w*)\b(?:[^.!?]|\.\d){0,30}\b(?:in|from|on|of) (?:stocks?|equities|the market|index(?:es)? funds?|funds|investments?|investing|bonds|crypto\w*|real estate)\b/i,
  },
  {
    why: "promises or projects what money will grow to",
    pattern:
      /\b(?:will|would|is going to|are going to|should|can be expected to)\s+(?:easily |likely |probably |eventually |quickly |steadily )?(?:grow|double|triple|compound|multiply|be worth|turn into|become)\b/i,
  },
  {
    why: "says a return is reliable, typical or historical",
    pattern:
      /\b(?:reliably|historically|consistently|year after year|in the long (?:run|term)|over the long (?:run|term)|over (?:the )?(?:decades|long haul)|on average)\b(?:[^.!?]|\.\d){0,60}\b(?:return\w*|earn\w*|gain\w*|grow\w*|beat\w*|outperform\w*|pa(?:y|id)\w*|yield\w*|make\w*)\b|\b(?:return\w*|earn\w*|gain\w*|grow\w*|beat\w*|outperform\w*|pa(?:y|id)\w*|yield\w*)\b(?:[^.!?]|\.\d){0,50}\b(?:reliably|historically|consistently|year after year|in the long (?:run|term)|over the long (?:run|term)|over (?:the )?(?:decades|long haul))\b/i,
    needs:
      /\b(?:stocks?|equities|the market|markets?|index(?:es)?|funds?|investments?|investing|bonds?|crypto\w*|real estate|portfolios?|returns?)\b/i,
  },
];

const sentencesIn = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+(?=[A-Z$"“(\d])|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

// The clauses an instruction can hide in: "pay off the cards, build the cushion, then start a fund".
// "soft" is a clause joined by "and", "or" or "so": it continues the one before it, and only
// counts as an instruction when that one was ("cancel Hulu and put the savings...", not "a tax
// professional should confirm it and set up the election").
type Clause = { text: string; soft: boolean };
function clausesOf(sentence: string): Clause[] {
  const out: Clause[] = [];
  const parts = sentence
    .replace(/^[-•*\d.)\s]+/, "")
    .split(/([:;—]\s*|,\s+(?=\D)|\s+(?:and|or|so)\s+|\s+(?:then|but)\s+)/i);
  let joiner = "";
  for (const part of parts) {
    if (/^(?:[:;—]\s*|,\s+|\s+(?:and|or|so|then|but)\s+)$/i.test(part)) {
      joiner = part;
      continue;
    }
    if (part.trim()) out.push({ text: part.trim(), soft: /^\s+(?:and|or|so)\s+$/i.test(joiner) });
    joiner = "";
  }
  return out;
}

// Whether an investment is what the sentence is about: "a broad index fund", not "an emergency fund".
const investObject = (sentence: string): boolean =>
  INVEST_OBJECT.test(sentence.replace(new RegExp(NOT_AN_INVESTMENT_FUND.source, "gi"), " "));

// Opening a page of the app is not an act on their money.
const APP_PAGE =
  /\bopen(?:ing)? (?:up )?(?:the |your |a |an )?(?:[\w'’-]+ ){0,3}?(?:page|tab|screen|menu|section|app|view|list|settings|dashboard|chat|plan|report|offer|deadline|goal|bill|score|profile|summary)s?\b/gi;

// "Open it to see what's left", "Open your debts instead": a pointer inside the app.
const OPEN_TO_LOOK =
  /\bopen\b(?:[^.!?]|\.\d){0,40}\b(?:instead|to (?:see|look|check|read|review|find|view|go|try))\b/gi;
// A statement line quoted in capitals ("TRANSFER TO CHECKING FROM SAVINGS") is what the bank wrote.
const QUOTED_CAPS = /["“'‘][A-Z0-9 #*&.,'/$-]{8,}["”'’]/g;
// "Send this one again" and "move the date" are not about money: these verbs mean an act on money
// only with a money word, or another act, in the sentence.
const MONEY_WORD =
  /\$\s?\d|\bmoney\b|\bcash\b|\bsavings\b|\bfunds?\b|\bpaycheck\b|\bbalance\b|\bchecking\b|\baccounts?\b|\bpayments?\b|\bcards?\b|\bloans?\b|\bpolic(?:y|ies)\b|\bsubscriptions?\b|\bmembership\b|\btrial\b|\bplan\b|\badd-on\b|\binsurance\b|\bbills?\b|\bcharges?\b|\bcredit\b|\bdebt\b/i;
const SURE_ACT =
  /\b(?:cancel\w*|switch\w*|swap\w*|file|filing|amend\w*|claim\w*|elect\w*|enroll\w*|apply|refinanc\w*|consolidat\w*|buy\w*|purchas\w*|sell\w*|invest\w*|withdraw\w*|transfer\w*|roll(?:ing)? over|convert\w*|contribut\w*|rebalanc\w*)\b/i;
// A bank's own line, in capitals ("PURCHASE AUTHORIZED ON 10/11 SAFEWAY #1234"), is what happened.
const STATEMENT_LINE = /^(?:[A-Z0-9 #*&.,'/$:-]{14,})$/;
const BANK_LINE_WORD =
  /#|\d\d\/\d\d|\d{5,}|^(?:PURCHASE|TRANSFER|DEPOSIT|WITHDRAWAL|PAYMENT|ACH|POS|DEBIT|CREDIT)\b/;

function instructs(original: string): { buys: boolean } | null {
  const sentence = original
    .replace(APP_PAGE, " the page")
    .replace(OPEN_TO_LOOK, " look ")
    .replace(QUOTED_CAPS, " ");
  const bare = sentence.trim();
  if (STATEMENT_LINE.test(bare) && BANK_LINE_WORD.test(bare)) return null;
  // A question offers a choice and asks; "why not move it?" and "how about" still tell.
  if (
    /\?\s*$/.test(sentence) &&
    !/\b(?:why not|how about|what about|thought about|thinking about|considered|looked into)\b/i.test(
      sentence,
    )
  ) {
    return null;
  }
  // Nothing in the sentence says it is about their money.
  if (!MONEY_WORD.test(sentence) && !SURE_ACT.test(sentence)) return null;
  let previous = "";
  for (const { text: clause, soft } of clausesOf(sentence)) {
    // Joined by "and" to a clause with a subject of its own ("A tax professional should confirm it
    // and set up the election"): it carries on that subject's act, it is not asked of the person.
    const continues =
      soft && /^(?:a|an|the|their|his|her|its|this|that|these|those|my|our|your)\b/i.test(previous);
    // "I can't pay bills or move money for you": the refusal covers what "or" adds to it.
    const refused = soft && NOT_AN_INSTRUCTION.test(previous);
    if (!refused && clauseTells(clause, sentence, continues))
      return { buys: investObject(sentence) };
    previous = clause;
  }
  return null;
}

// Whether one clause hands the act to the person. `bareLeadsDoNotCount` is a clause that only
// continues another one, which has no subject of its own to be told.
function clauseTells(clause: string, sentence: string, bareLeadsDoNotCount: boolean): boolean {
  // Said as an inability or a thing nobody needs to do: the verb is not asked of the person. Only
  // a refusal word before the act counts ("I can't move money"), not one after it ("you should
  // move your cash because nothing earns less").
  const act = new RegExp(`\\b(?:${VERBS}|${GERUNDS})\\b`, "i").exec(clause);
  if (NOT_AN_INSTRUCTION.test(act ? clause.slice(0, act.index + act[0].length) : clause)) {
    return false;
  }
  const bare = clause.replace(new RegExp(`^${FILLER}`, "i"), "");
  const lead = LEAD.exec(clause);
  const gerund = GERUND_LEAD.exec(clause);
  return (
    (!bareLeadsDoNotCount &&
      lead !== null &&
      hasObject(lead[1]) &&
      (!/^send\b/i.test(bare) || MONEY_WORD.test(sentence))) ||
    FRAME.test(clause) ||
    (gerund !== null && hasObject(gerund[1]) && GERUND_PREDICATE.test(gerund[2])) ||
    GERUND_BARE.test(clause) ||
    POINTED.test(bare)
  );
}

// Every claim a real account may not be told. One entry per sentence and kind.
export function realAccountClaims(text: string): Claim[] {
  const claims: Claim[] = [];
  for (const sentence of sentencesIn(text.replace(/\*\*|__/g, ""))) {
    // A promise is a promise whoever says "can't": the refusal words below do not excuse it.
    const promise = promisedOutcomes(sentence)[0];
    if (promise) claims.push(promise);
    for (const { why, pattern, needs } of promise ? [] : RETURN_CLAIMS) {
      if (pattern.test(sentence) && (!needs || needs.test(sentence)) && !INABILITY.test(sentence)) {
        claims.push({ kind: "return_claim", sentence, why });
        break;
      }
    }
    const told = instructs(sentence);
    if (told) {
      claims.push({
        kind: "directive",
        sentence,
        why: told.buys
          ? "tells them to buy, start or put money into something"
          : "tells them to move, switch, cancel, file, claim, elect or start something",
      });
    }
  }
  return claims;
}
