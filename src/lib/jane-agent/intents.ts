import { merchantIn, parseChargeExplain } from "./charge-explain-intent";
import { parseInsurance, type InsuranceIntent } from "./insurance/intents";
import { CHAT_WEEK_DAYS } from "@/config/agent-chat";
import type { LifeEventKind } from "@/config/life-events";
import { CATEGORY_LABELS, UNCATEGORIZED } from "@/insights/labels";
import { matchSubcategory } from "@/insights/subcategories";
import { CREDIT_MONTHLY, parseDebtIntent, type DebtIntent } from "./debt-intents";
import { CUSHION_ASK, EXPLAIN, parseAck, type AckIntent } from "./ack-intents";
import { parseDecision, type DecisionIntent } from "./decision-intents";
import { parseTaxIntent, type TaxIntent } from "./tax-intents";
import type { FlowId } from "./flows/engine";
import type { PreferenceDraft } from "./preferences";
import { parseFact } from "./remember";
import { parseInvestmentIntent, type InvestmentIntent } from "./investments/intents";
import { parseFigureHow, type FigureIntent } from "./figure-intents";
import { parseSectorIntent, type SectorIntent } from "./autopilot-intents";
import { parseAmount } from "./amount";
import { parseLongView, type LongViewIntent } from "./long-view-intents";
import { parseProfile, type ProfileIntent } from "./profile-intents";
import { parseWhatIf, type WhatIfIntent } from "./what-if-intents";
import { parseLearnIntent, type LearnIntent } from "./learn";
import { shiftMonth } from "@/lib/dates";

// What the person typed to Jane, understood by rules (spec step 84). Pure: the text and
// today's date in, one intent out. Works with no Claude key at all; anything it can't
// place is "unknown", which goes to Claude when there's a key.

// cancel: a subscription. lower: a bill, a rate or fees. refund: money back from a charge.
export type ActVerb = "cancel" | "lower" | "refund";

export type ShortPeriod = "today" | "yesterday" | "week" | "last_week";

export type Intent =
  | { kind: "help" }
  // Loans and debt (spec Phase Y, ./debt-intents.ts).
  | DebtIntent
  // Insurance (spec Phase X): ./insurance/intents.ts.
  | InsuranceIntent
  // "hi", "thanks": answered at once, without Claude.
  | { kind: "greeting"; thanks: boolean }
  | { kind: "what_did" }
  // Spec step 97: "what changed?"
  | { kind: "changes" }
  // Spec step 100: "I'm moving", "I got a new job", "we're having a baby".
  | { kind: "life_event"; event: LifeEventKind }
  // Spec step 101: "how was my week?"
  | { kind: "review" }
  // Spec step 139: "how much have you saved me?"
  | { kind: "saved" }
  | { kind: "approve_all" }
  | { kind: "undo"; transfer?: true }
  | { kind: "pause_autopilot" }
  // amountCents is null when no amount was given; month (YYYY-MM) null means now.
  // category: the person's words when they name a spending category ("food"), for the
  // answer to compare with what they usually spend and their budget. period: "this week"
  // or "a month" in the question; recurring: every month, not once.
  | {
      kind: "afford";
      amountCents: number | null;
      what: string | null;
      month: string | null;
      category: string | null;
      period: "week" | "month" | null;
      recurring: boolean;
    }
  | { kind: "safe_to_spend" }
  // category is the person's own words ("food"), matched loosely later; month YYYY-MM.
  // perMonth: "a month", a usual month rather than this one.
  // sinceStart: "how much have I spent at Uber?", no period: everything since the data starts.
  | {
      kind: "spending";
      category: string | null;
      month: string;
      perMonth?: true;
      sinceStart?: true;
      // A short period asked for: today, yesterday, the last seven days ("this week") or the seven
      // days before them ("last week"). Read by day, not by month.
      shortPeriod?: ShortPeriod;
    }
  // days is null for the usual coming-up list; beforePayday: only what's due before the next pay.
  | { kind: "coming_up"; days: number | null; beforePayday?: true }
  // findingId: one finding exactly (a clarifying question's button, spec step 88).
  | { kind: "act"; verb: ActVerb; target: string; findingId?: string }
  // Spec step 88. What one thing costs ("how much is Netflix"); a year's cost when asked.
  // when: asked when it's next paid ("when is rent due?"), not what it costs.
  | { kind: "cost"; target: string; year: boolean; when?: true }
  // What's charged on a schedule: subscriptions, or everything (all: bills too). total:
  // "how much do I spend on subscriptions".
  | { kind: "subscriptions"; total: boolean; all: boolean }
  // The next paycheck.
  // last: "when was my last paycheck?", the one that came, not the next.
  | { kind: "payday"; last?: true }
  | { kind: "charge_story"; target: string }
  | {
      kind: "charge_explain";
      target: string;
      amountCents: number | null;
      day: string | null;
      high: boolean;
      // "Why did it go up?": the price change's answer when no charge goes by that name.
      up?: boolean;
    }
  // who: the person asked about ("mom"), as typed; null for everyone ("from Venmo").
  | { kind: "money_from_people"; who: string | null }
  | { kind: "sent_by_app"; app: string }
  | { kind: "savings_moves" }
  | { kind: "plan_switch"; target: string }
  // "How much do I make a month?", "what's my yearly income?": what comes in, as the profile has it.
  | { kind: "income"; period: "month" | "year" }
  // Fees and charges by amount (./replies-fees.ts): "why did I get charged $34?", "what fees have I
  // paid?", "can I get my bank fee waived?".
  | { kind: "charge_amount"; amountCents: number; day: string | null }
  | { kind: "fees_paid"; late: boolean }
  | { kind: "fee_waiver" }
  // "Did my fee get refunded?": whether a fee was given back, from the lines.
  | { kind: "fee_refunds" }
  // "Why am I paying fees at Bank of America?": the fee explained, the amount when it's named.
  | { kind: "fee_why"; amountCents: number | null; named: string | null }
  // "When did Netflix go up?": its price change, from its charges.
  | { kind: "price_change"; target: string }
  // Spec step 94: how the savings goals are doing.
  | { kind: "goals" }
  // Spec step 95: a guided flow to start, or the one left open to pick up again.
  | { kind: "flow"; flow: FlowId | "resume" }
  // Spec step 96: searching what was said in the chat.
  | { kind: "search"; query: string }
  // A name on its own, or "tell me about …": a subscription or bill, something Jane found,
  // or a spending category, whichever it is (src/lib/jane-agent/answer.ts).
  | { kind: "about"; target: string; findingId?: string }
  // Spec step 91: something the person told Jane about themselves, to remember on a tap.
  | { kind: "remember"; draft: PreferenceDraft }
  // A follow-up: "and Hulu?", "what about last month?" (target or month): resolved against
  // what the conversation was about (./context.ts).
  | { kind: "follow_up"; target: string | null; month: string | null }
  // Taxes (spec steps 118–127): ./tax-intents.ts.
  | DecisionIntent
  // "Why?" / "tell me more": about the last answer, read against it (./context.ts).
  | { kind: "explain" }
  | { kind: "why_finding"; findingId: string }
  | AckIntent
  | TaxIntent
  // Spec step 128 on: what they own, and each later investment question.
  | InvestmentIntent
  // Spec step 142: "what did you check last night?"
  | { kind: "checked" }
  // Spec step 143: "what should I do first?"
  | { kind: "priorities"; explain?: boolean; one?: boolean }
  // Spec step 183: "am I OK?" and "what should I do this month?", across every sector.
  | { kind: "whole_picture"; focus: "now" | "month" }
  // What they own and owe, from the net worth page.
  | { kind: "net_worth" }
  // "Why is my checking going negative": where the balance is heading.
  | { kind: "balance_forecast" }
  // "What if I save $200 more a month".
  | { kind: "save_more"; monthlyCents: number }
  // Spec step 187: everything Jane did, or why it did the last thing.
  | { kind: "timeline"; why: boolean }
  // Spec step 185: money into a goal ("put the savings in my emergency fund"); "savings" is
  // what the steps before it save, a month's worth.
  | { kind: "move_to_goal"; amountCents: number | "savings"; goal: string }
  // Spec step 185: a request that needs several actions, as one plan.
  | { kind: "multi"; parts: Intent[] }
  // Spec step 144: "where did my paycheck go?"
  | { kind: "paycheck" }
  // Spec step 145: "are my bills paid?"
  | { kind: "bills_paid" }
  // Spec step 146: "what's my money health score?"
  | { kind: "health" }
  // Spec step 148: "my monthly report".
  | { kind: "monthly_report" }
  // Spec step 239: "how did you get my safe to spend?"
  | FigureIntent
  // Spec step 238: "are my numbers right?"
  | { kind: "books" }
  // Spec step 244: "is last month closed?"
  | { kind: "month_close" }
  // Spec step 240: "my steady paycheck", "my income is uneven".
  | { kind: "steady_pay" }
  // Spec step 243: "is anything going up?", "when does my intro rate end?"
  | { kind: "price_rises" }
  // Spec step 242: "how should we split the bills?", "our money date".
  | { kind: "money_for_two" }
  // Spec step 241: "which goal first?", "can I do both?"
  | { kind: "goal_tradeoffs" }
  // Spec step 203: "what if I lose my job?"; step 209: "where will I be in 30 years?"
  | WhatIfIntent
  | LongViewIntent
  // Spec step 253: "what do you know about me?"
  | ProfileIntent
  // Spec step 141: one autopilot, every sector.
  | SectorIntent
  // Spec step 136: what a word means.
  | LearnIntent
  | { kind: "unknown" };

const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
] as const;

const MONTH_NAME =
  "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
// A month name only counts after a word like "in" or "by", so "may I" isn't May.
const NAMED_MONTH = new RegExp(
  `\\b(?:in|by|for|during|this|next|last|until|of)\\s+${MONTH_NAME}\\b(?:\\s+(\\d{4}))?`,
);

// "in March", "next month", "last month", "in 3 months". A month name without a year is
// the next one coming (future) or the last one gone (past), counting this month as both.
export function parseMonth(
  text: string,
  asOf: string,
  direction: "future" | "past",
): string | null {
  const current = asOf.slice(0, 7);
  if (/\bthis month\b/.test(text)) return current;
  if (/\bnext month\b/.test(text)) return shiftMonth(current, 1);
  if (/\blast month\b/.test(text)) return shiftMonth(current, -1);
  const ahead = /\bin (\d{1,2}) months?\b/.exec(text);
  if (ahead && direction === "future") return shiftMonth(current, Number(ahead[1]));
  const named = NAMED_MONTH.exec(text);
  if (!named) return null;
  const index = MONTHS.indexOf(named[1].slice(0, 3) as (typeof MONTHS)[number]);
  const pad = String(index + 1).padStart(2, "0");
  if (named[2]) return `${named[2]}-${pad}`;
  const year = Number(asOf.slice(0, 4));
  const thisYear = `${year}-${pad}`;
  if (direction === "future") return thisYear >= current ? thisYear : `${year + 1}-${pad}`;
  return thisYear <= current ? thisYear : `${year - 1}-${pad}`;
}

// Lowercase, plain quotes, one space, no polite openers or closing punctuation.
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!?\s]+$/, "")
    .replace(/^(?:hey |hi )?(?:jane[,:!]? )?/, "")
    .replace(
      /^(?:(?:please|pls|can you|could you|would you|i want to|i'd like to|i need to|help me) )+/,
      "",
    )
    .replace(/(?: for me| please)+$/, "")
    .replace(/[.!?\s]+$/, "")
    .trim();
}

// Spec step 88: short forms and common slips, word for word.
const SHORT_FORMS: Readonly<Record<string, string>> = {
  hw: "how",
  wat: "what",
  wht: "what",
  whats: "what's",
  hows: "how's",
  wheres: "where's",
  u: "you",
  ur: "your",
  r: "are",
  wk: "week",
  wks: "weeks",
  mo: "month",
  mth: "month",
  yr: "year",
  subs: "subscriptions",
  sub: "subscription",
  thx: "thanks",
  fod: "food",
  spnd: "spend",
  amt: "amount",
  bc: "because",
  "w/": "with",
};

// Words the rules look for, which a slip of one letter (a missing, extra, swapped or wrong
// letter) still finds. Only words of five letters or more, and none a different word is one
// letter from ("lower" and "power"), so a name or another word is never "corrected".
const VOCABULARY = [
  "afford",
  "spend",
  "spent",
  "spending",
  "cancel",
  "subscription",
  "subscriptions",
  "refund",
  "negotiate",
  "payday",
  "paycheck",
  "budget",
  "groceries",
  "restaurants",
  "upcoming",
  "autopilot",
  "approve",
  "insurance",
] as const;
// Real words one letter from one above, never a typo for it: "send" isn't "spend", "pending"
// isn't "spending" (debugger 11-17: "how much did I send to Fidelity" read as spending).
const REAL_WORDS = new Set(["send", "sends", "sent", "sending", "pending", "lend", "lent"]);

// Damerau–Levenshtein distance of at most one (one letter added, dropped, changed or two
// swapped).
export function oneSlip(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  const rest = (x: string, from: number) => x.slice(from);
  return (
    rest(a, i + 1) === rest(b, i + 1) ||
    rest(a, i + 1) === rest(b, i) ||
    rest(a, i) === rest(b, i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && rest(a, i + 2) === rest(b, i + 2))
  );
}

// "safe 2 spend" → "safe to spend", "cancle hulu" → "cancel hulu", "hw much" → "how much".
export function fixTypos(text: string): string {
  return (
    text
      // "2" as "to" only before a verb, so "I have 2 kids" keeps its number.
      .replace(
        /(?<=[a-z]) 2 (?=(?:spend|pay|save|afford|cancel|get|go|buy|use|do|be|see)\b)/g,
        " to ",
      )
      .split(" ")
      .map((word) => {
        if (Object.hasOwn(SHORT_FORMS, word)) return SHORT_FORMS[word];
        if (word.length < 4 || (VOCABULARY as readonly string[]).includes(word)) return word;
        if (REAL_WORDS.has(word)) return word;
        return VOCABULARY.find((v) => oneSlip(word, v)) ?? word;
      })
      .join(" ")
  );
}

// What to look for in the findings: no "my", no "subscription" or "bill" on the end.
function cleanTarget(text: string): string {
  return (
    text
      // "how much do I pay in fees": the fees, not "in fees" (night QA 10-30).
      .replace(/^(?:(?:in|on|for|my|the|our|a|an|that|this) )+/, "")
      // "how much is netflix now": netflix, not "netflix now" (debugger 11-17).
      .replace(/ (?:right now|now|currently|these days|nowadays)$/, "")
      .replace(
        /(?:^| )(?:subscriptions?|membership|bill|plan|account|charges?|service|payments?|thing)$/,
        "",
      )
      .trim()
  );
}

// "a trip", "the new couch", "food": what the money is for, without the amount or the
// month. "for …" or "on …".
function purchaseOf(text: string): string | null {
  // "a $300 flight home for thanksgiving": the flight, not what it's for (debugger 11-17).
  const after =
    /\bafford (?:(a|an|the|some) )?\$?\d[\d,.]*k? (?!(?:for|on|in|by|at|a|an|per|each|every|this|next|monthly|weekly|yearly|now|today|right|dollars?|bucks|grand)\b)([a-z][a-z' -]{0,40}?)(?= (?:for|in|by|next|this|on|during|until|at)\b|$)/.exec(
      text,
    );
  if (after) {
    return `${after[1] ? `${after[1]} ` : ""}${after[2].trim()}`;
  }
  const match =
    /\b(?:for|on) ((?:a |an |the |my |our |some )?[a-z][a-z' -]{0,40}?)(?= (?:in|by|next|this|on|during|until|at|a|per|each|every|monthly|weekly)\b|$)/.exec(
      text,
    );
  // Or "can I afford a vacation".
  const named =
    match ??
    /\bafford ((?:a|an|the|some) [a-z][a-z' -]{0,40}?)(?= (?:in|by|next|this|on|during|until|at)\b|$)/.exec(
      text,
    );
  if (!named) return null;
  const what = named[1].trim();
  return /\d/.test(what) ? null : what;
}

const GREETING =
  /^(?:(?:hi|hello|hey|hiya|howdy|yo|sup|morning|good (?:morning|afternoon|evening))(?: there)?(?: jane)?|jane)$/;
const THANKS =
  /^(?:thanks|thank you|thx|ty|cheers|ok thanks|okay thanks|great thanks|got it thanks)(?: so much| a lot)?(?: jane)?$/;
const HELP =
  /^(?:help|\?|commands|menu|what can (?:you|i) (?:do|ask|say|type)(?: here)?|how does this work)$/;
const PAUSE = /\b(?:pause|stop|turn off|switch off|disable) (?:the |my )?autopilot\b/;
const WHAT_DID =
  /\bwhat (?:did|have) you (?:do|done|been (?:doing|up to))\b|\bwhat'?s new\b|\banything new\b|\bwhat happened\b(?! (?:with|at|to|on) )|\bwhat are you (?:doing|working on)\b/;
const CHANGES =
  /\bwhat(?:'s| has| have)? changed\b|\b(?:has|have) (?:anything|something) changed\b|\bany(?:thing)? (?:changes?|different|unusual)\b|\bwhat'?s different\b|\bnoticed anything\b/;
const LIFE: readonly [LifeEventKind, RegExp][] = [
  [
    "moving",
    /\b(?:i'?m|i am|we'?re|we are) (?:moving|relocating)\b|\b(?:i|we) (?:just )?moved\b|\bmoving (?:house|out|home)\b/,
  ],
  [
    "new_job",
    /\b(?:got|started|start|landed|accepted|starting) (?:a |my )?new job\b|\bi'?m changing jobs\b/,
  ],
  [
    "new_baby",
    /\b(?:having|expecting|had) a baby\b|\b(?:i'?m|we'?re|i am|we are) (?:pregnant|expecting)\b|\bnew baby\b/,
  ],
];
const SAVED =
  /\bhow much (?:have you|has jane|did you) saved? me\b|\bwhat (?:have you|did you) save(?:d)? me\b|\bmy savings so far\b|\btotal (?:you'?ve )?saved\b/;
const REVIEW =
  /\b(?:weekly review|week in review|how was my week|how did my week go|recap(?: my| the| of my)? week|my week(?: so far)?)\b/;
const PAYCHECK =
  /\bsplit my (?:paycheck|pay)\b|\bwhere (?:did|does) my (?:paycheck|pay) go\b|\bmy paycheck plan\b|\bwhat did you move\b/;
const BILLS_PAID =
  /\b(?:are|is) my (?:bills?|card|credit card|loan)(?: payments?)? (?:paid|covered|set|on time)\b|(?<!\bdid i )\bpay my (?:bills?|card|credit card)(?: on time)?\b|\bbills? (?:paid )?on time\b|\bbill pay\b/;
const HEALTH =
  /\b(?:health score|money health|financial health|financial wellness)\b|\bhow healthy (?:are|is) my (?:money|finances)\b/;
const MONTHLY_REPORT =
  /\b(?:monthly|money|month'?s) report\b|\bmonth in review\b|\breport (?:for|on) (?:last|this) month\b|\bhow did (?:i|we) do (?:this|last) month\b|\bhow (?:was|did) (?:my|our|last) month\b|\bhow did last month go\b/;
const CLOSE =
  /\bclose (?:the|my|last|this) month\b|\bmonth[- ]end close\b|\bmonthly close\b|\bis (?:last |the )?month (?:closed|done)\b|\b(?:last|this) month'?s close\b|\bclosed (?:last )?month\b/;
const PRICE_RISES =
  /\b(?:intro(?:ductory)?|promo(?:tional)?) (?:rate|price|offer|deal)s?\b|\b(?:any|which) (?:bills?|prices?|subscriptions?) (?:going|go) up\b|\bprices? (?:going|go) up\b|\bwhat(?:'s| is) (?:renewing|going up)\b|\b(?:annual|yearly) (?:renewals?|plans?) (?:coming|due)\b/;
const BOOKS =
  /\b(?:is|are) my (?:data|numbers|figures|balances|books|accounts) (?:all )?(?:right|correct|accurate|up to date|ok|okay)\b|\bdo my (?:books|numbers|balances) (?:balance|add up)\b|\bany (?:problems|issues) with my (?:data|accounts|numbers)\b|\bhow (?:accurate|reliable) (?:is|are) (?:my|the) (?:data|numbers|figures)\b/;
const TWO =
  /\bmoney date\b|\bsplit (?:the |our )?(?:bills|rent|costs|expenses)\b|\bsplit (?:by|according to) income\b|\bhow (?:should|do) we split\b|\bjoint goals?\b|\b(?:my|our) partner'?s? (?:tap|approval|ok)\b|\bmoney (?:as a couple|with my partner|for two)\b/;
const TRADEOFFS =
  /\bwhich goal\b.*\b(?:first|matters most)\b|\bgoals? (?:compete|competing|conflict|clash)\b|\btrade[- ]?offs? (?:between|in|for) (?:my )?goals?\b|\bwhich (?:should|do) i save for first\b|\b(?:can|could) i (?:afford|do|save for) both (?:goals|of them|at once)\b|\bprioriti[sz]e my goals\b|\border (?:of|for) my goals\b/;
const STEADY =
  /\bsteady (?:paycheck|pay|income)\b|\b(?:my|the) (?:income|pay|paychecks?) (?:is|are) (?:uneven|irregular|unpredictable|all over the place)\b|\b(?:uneven|irregular|freelance|variable) income\b|\bpay myself (?:a )?(?:steady|regular)\b/;
const ONE_THING =
  /\b(?:one|1) thing\b.*\b(?:wrong|fix|change|improve|start)|\bbiggest (?:\w+ )?(?:mistake|leak|problem)\b|\bwhat am i (?:doing )?wrong\b/;
const PRIORITIES =
  /\bwhat should i do (?:first|next|now)\b|\bwhat matters (?:most|now)\b|\bwhat'?s (?:most )?important\b|\bwhere (?:do|should) i start\b|\bmy (?:top )?priorities\b|\bnext best thing\b|\b(?:one thing|what(?:'?s| am)?) i'?m doing wrong\b|\bwhat am i (?:doing )?wrong\b|\bbiggest (?:\w+ )?(?:mistake|leak|problem)\b/;
// Spec step 183. "Am I OK to buy …" is a purchase question, and goals have their own answer.
const WHOLE_NOW =
  /\bam i (?:ok|okay|alright|all right|fine|good)\b(?! (?:to|if|for|with|on)\b)|\bhow am i doing\b(?! (?:on|with)\b)|\bhow (?:are|is) (?:my|our) (?:money|finances?)(?: doing| looking)?\b|\bhow'?s (?:my|our) (?:money|finances?)\b|\b(?:the )?(?:big|whole|full) picture\b|\bis (?:my|our) money (?:ok|okay|alright|fine)\b|\bam i on track\b(?! (?:for|with)\b)|\b(?:overall|in general),? how am i\b/;
const WHOLE_MONTH =
  /\bwhat (?:should|do|can) (?:i|we) (?:need to )?(?:do|focus on|work on) this month\b|\bthis month'?s (?:plan|priorities|to ?do)\b|\bwhat matters this month\b|\bplan for this month\b/;
const BALANCE_FORECAST =
  /\b(?:why|will|would|am i going to|is) (?:is |will )?(?:my )?(?:checking|account|balance)\b.{0,30}\b(?:negative|overdr\w+|below zero|under zero|zero|low|short)\b|\b(?:run|running) (?:out of money|short)\b|\b(?:dip|go|fall|drop) (?:below|under) zero\b|\bwhere is my (?:checking|balance) (?:heading|going)\b|\bhow much (?:money )?will (?:i|we) have (?:at|by) the end of (?:the|this) month\b/;
// "set a budget for restaurants": what they spend there, with the button that sets it.
const BUDGET_FOR =
  /^(?:set|make|create|add|start)(?: me)?(?: a| my)? budget (?:for|on) (.+)$|^budget (?:for|on) (.+)$/;
const SAVE_MORE =
  /^(?:what if|what happens if|suppose|say) .*\b(?:save|saving|put away|set aside|stash)\b[^\d]{0,12}(\d[\d,]*(?:\.\d{1,2})?)\b.{0,12}\b(?:more|extra)\b.{0,16}\b(?:a|each|per|every) month\b/;
// "How much money do I have?", "what's my balance": what you have, as net worth says it (debugger
// 11-17: no answer at all). Not "… have left", which is safe to spend.
const NET_WORTH =
  /\bhow much (?:money )?(?:do i have|have i got|is in my (?:checking|savings|bank|accounts?))(?: (?:right now|now|in (?:total|all)|altogether))?$|\bwhat(?:'s| is) my (?:bank |account |checking )?balance$|\bnet ?worth\b|\bhow much (?:am i|are we) worth\b|\bwhat do (?:i|we) own and owe\b|\bassets? (?:and|vs\.?|minus) (?:debts?|liabilities)\b/;
// Spec step 187.
const WHY_DID =
  /\bwhy did you (?:do|did) that\b|\bwhy did you (?:do|move|pay|switch|cancel|change|pick|choose)\b|\bwhy (?:did|was) (?:that|it) done\b/;
const TIMELINE =
  /\b(?:everything|all|list of) (?:you(?:'ve| have)? (?:did|done)|jane (?:did|has done))\b|\bactivity (?:log|timeline|history)\b|\bwhat (?:have )?you (?:done|did) (?:for me )?(?:so far|lately|recently|all)\b|\byour activity\b|\btimeline\b/;
const CHECKED =
  /\bwhat did you check\b|\b(?:checked|check) (?:last night|overnight)\b|\bnightly (?:check|run|log)s?\b/;
const APPROVE_ALL =
  /\b(?:yes to (?:all|everything)|approve (?:them all|all|everything|the safe ones|the safe stuff|safe ones))\b/;
const UNDO = /^(?:undo|undo (?:that|it|the last one)|take (?:that|it) back)$/;
// "undo the transfer", "cancel my last transfer", "undo the $50 transfer", "undo my transfer to
// savings", "can I undo the transfer".
const UNDO_TRANSFER =
  /^(?:(?:can|could|may) i )?(?:undo|cancel|take back|reverse) (?:the|my|that|this|a) (?:last |latest |pending |simulated )?(?:\$?[\d,]+(?:\.\d+)?k? )?(?:transfers?|moves?)(?: (?:to|into|for) [\p{L}\d' -]+)?$/u;
// Asking whether a purchase is OK without the word "afford": "can I spend $500 on food
// this week", "should I buy a $1,200 laptop", "is it ok to spend 300 on clothes", "do I
// have enough for a $900 trip". Only with an amount; without one, "how much can I spend"
// is safe to spend.
const AFFORD_ASK =
  /^(?:so )?(?:can|could|should|may|shall|would) (?:i|we) (?:spend|buy|get|pay|put|book|go|splurge|drop|blow|use)\b|^(?:is it|would it be|will it be|is that) (?:ok|okay|fine|safe|alright|smart|wise|a good idea) (?:to|if i|if we) (?:spend|buy|pay|get|book|use)\b|^(?:do|will|would) (?:i|we) have (?:enough|room|money)\b/;
// Every month, not once: "$500 a month", "monthly". "In a month" is a date, not a pace.
const RECURRING = /(?<!\bin )\b(?:a|per|each|every) month\b|\bmonthly\b/;
const WEEK = /\b(?:this|a|per|each|every|next) week\b|\bweekly\b/;
const CATEGORY_LIST = [...new Set([...Object.values(CATEGORY_LABELS), UNCATEGORIZED])];

// "How much can I safely spend?" too (debugger 11-16: it read as the month's spending).
const SAFE =
  /\bsafe (?:for me )?to spend\b|\bhow much (?:can|could) i (?:still |safely )?spend\b|\bwhat can i (?:still |safely )?spend\b|\bspending money left\b|\bhow much (?:money )?(?:do )?i (?:have|got) (?:left|to spend|left to spend)\b|\bhow much (?:money )?(?:is|do i have) left\b/;
const SPENDING = /\b(?:spent|spend|spending)\b|\bwhere (?:does|did) (?:all )?my money go\b/;
const COMING_UP =
  /\bwhat'?s (?:due|coming(?: up)?|next)\b|\bcoming up\b|\bupcoming\b|\bbills? (?:are |is )?(?:due|coming)\b|\bwhen (?:are|is) (?:my )?(?:bills?|payments?) due\b|\bwhat do i (?:owe|have to pay)\b|\bdue (?:this|next) week\b|\bwhat (?:are|r) (?:my|the) bills\b|\bwhat bills do i (?:have|pay)\b/;
// Spec step 88.
// What they make, not when they're paid: "how much do I make a month", "what's my income", "how much
// do I take home a year" (the walkers' backup chat left these unanswered, 11-18 to 11-20).
const INCOME =
  /\bhow much (?:money )?(?:do|did) (?:i|we) (?:make|earn|bring in|take home)\b|\bwhat(?:'s| is| are) (?:my|our) (?:monthly |yearly |annual )?(?:income|take[- ]home(?: pay)?|earnings)\b|\b(?:my|our) (?:monthly|yearly|annual) (?:income|take[- ]home|earnings)\b|\bhow much (?:money )?comes in (?:a|each|every|per) (?:month|year)\b/;
const YEARLY = /\b(?:a|per|each|every|this) year\b|\byearly\b|\bannual(?:ly)?\b/;
// A charge asked about by its amount: "why was I charged $35 on Oct 28?", "why do I pay $12 every
// month?", "what's this $20 charge?" (the walkers' backup chat said "I can't answer that one yet").
const CHARGED =
  /\bwhy (?:was|were|did|am|do|does|is) (?:i|we|it|there) (?:get |getting |being |a )?(?:charged|billed|pay(?:ing)?|taken)\b[^$]*\$([\d,]+(?:\.\d{1,2})?)|\bwhat(?:'s| is| was) (?:this|that|the) \$([\d,]+(?:\.\d{1,2})?) (?:charge|payment)\b/;
// What was paid, in the past: "how much do I pay in fees" is what one thing costs, and a fund's
// fees are the investing answer's.
const FEES_PAID =
  /\bwhat (?:bank )?fees (?:have|did) (?:i|we) (?:paid|pay|been charged)\b|\bhow much (?:have|did) (?:i|we) (?:paid|pay|spent|spend|been charged) (?:in|on|for) (?:bank |late |overdraft |account )?fees\b|\bhow many (?:bank |late |overdraft )?fees (?:have|did)\b/;
const INVESTING_FEES = /\b(?:401\(?k\)?|ira|funds?|invest\w*|brokerage|portfolio)\b/;
// A fee and getting out of it, however it's put: "can I get my fee waived?", "can my bank fee be
// waived?", "can I avoid the Bank of America fee?" (desktop sweeps 11 to 18, upload S7: only the
// first form reached the waiver card's rule).
const FEE_FACT =
  /^(?:did|was|were|has|have|had|which|what|any)\b(?=[^.?!]*\bfees?\b)(?=[^.?!]*\b(?:refunded|reversed|removed|waived|taken off|given back|credited|refunds?|reversals?)\b)/;
const FEE_WAIVER =
  /\bfees?\b[^.?!]*\b(?:waiv(?:e|ed|ing)|refund(?:ed)?|revers(?:e|ed)|removed|taken off)\b|\b(?:waive|avoid|get rid of|stop paying|not pay|get out of paying|get out of) (?:my |the |this |that |a |these |those )?(?:\w+ ){0,3}fees?\b/;
const MONTH_WORDS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

// "on Oct 28", "on 10/28": the day, in the year before asOf when it would be after it.
export function dayAsked(text: string, asOf: string): string | null {
  const named =
    /\bon (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?\b/i.exec(
      text,
    );
  const slashed = /\bon (\d{1,2})\/(\d{1,2})\b/.exec(text);
  const month = named
    ? MONTH_WORDS.indexOf(named[1]!.toLowerCase()) + 1
    : slashed
      ? Number(slashed[1])
      : 0;
  const date = named ? Number(named[2]) : slashed ? Number(slashed[2]) : 0;
  if (month < 1 || month > 12 || date < 1 || date > 31) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  let year = Number(asOf.slice(0, 4));
  if (`${year}-${pad(month)}-${pad(date)}` > asOf) year -= 1;
  return `${year}-${pad(month)}-${pad(date)}`;
}

// One merchant's charges and money moved by app or to savings (./replies-money-moves.ts): the walkers'
// "what happened with the Amazon charge?", "when did Netflix go up?", "how much does my mom send me?",
// "how much do I send on Venmo?", "how much do I put into savings each month?" (desktop sweeps 7 to 9,
// phone passes 5 to 7), and "should I switch Netflix plans?".
// And "when did ChatGPT charge me?", "when was I last charged by Hulu?": its latest charge, with the
// day (11-23: unanswered).
const CHARGE_STORY =
  /\bwhat (?:happened|is going on|'s going on) (?:with|to) (?:the|my|that|this) (.+?) (?:charge|payment|purchase)\b|\bwhat (?:was|is) (?:the|that|this) (.+?) charge\b|^when (?:did|does) (?:my )?(.+?) (?:last )?charge (?:me|us)\b|^when was i (?:last )?charged (?:by|for) (.+?)$/;
// Money people send: "how much does my mom send me?", "how much money do I get from my mom?",
// "what does my dad send me?", "how much comes in from Venmo?" (desktop sweeps 11 to 18, upload S1:
// only the first wording reached the money that came in by Venmo).
const FAMILY =
  "mom|mum|mother|dad|father|parents?|family|grandma|grandpa|grandparents|sister|brother|aunt|uncle|partner|boyfriend|girlfriend|wife|husband|roommate";
const FROM_PEOPLE = new RegExp(
  [
    "\\bhow much (?:money )?(?:does|do|did|has|have) (?:my )?(\\w+) (?:send|sent|give|given|gave|venmo|zelle|pay|paid) (?:me|us)\\b",
    `\\b(?:how much|what) (?:money )?(?:do|did|have) (?:i|we) (?:get|got|gotten|receive|received) from (?:my )?(${FAMILY})\\b`,
    "\\bwhat (?:does|did) (?:my )?(\\w+) (?:send|give) (?:me|us)\\b",
    "\\bhow much (?:money )?(?:comes|came|do i get|did i get) (?:in )?(?:from|by|through|on) (venmo|zelle|cash ?app|paypal)\\b",
  ].join("|"),
);
const PEOPLE_APPS = /^(?:venmo|zelle|cash ?app|paypal)$/;
const SENT_BY_APP =
  /\bhow much (?:money )?(?:do|did|have) (?:i|we) (?:send|sent|pay|paid|spend|spent) (?:on|by|through|with|via|over|using) (venmo|zelle|cash ?app|paypal)\b/;
const TO_SAVINGS =
  /\bhow much (?:money )?(?:do|did|have) (?:i|we) (?:put|move|moved|transfer|transferred|save|saved|send|sent) (?:in(?:to)?|to) (?:my |our )?savings\b|\bhow much (?:do|did) (?:i|we) save (?:each|a|per|every) month\b/;
const PLAN_SWITCH =
  /\b(?:should|can|could) (?:i|we) (?:switch|change|downgrade|move) (?:my |our |the )?(.+?) plans?\b/;
const PAYDAY = /\b(?:pay ?days?|pay ?checks?|get(?:ting)? paid|salary|wages|next pay)\b/;
// Payday as a deadline ("what bills are due before payday") or their own pay as an owner: not
// when the next paycheck comes (11-03).
const BEFORE_PAYDAY = /\b(?:before|until|till|til|b4) (?:my |the |next )*pay ?(?:day|check)\b/;
// "When was my last paycheck?": the one that came in, not the next.
const LAST_PAY = /\b(?:last|latest|previous|most recent|did i get paid)\b/;
const NOT_WHEN_PAID =
  /\b(?:before|until|till|til|by|after|b4) (?:my |the |next )*pay ?(?:day|check)\b|\bpay(?:ing)? myself\b/;
// "What do I pay for?" is the list; "what do I pay for rent?" is the rent (debugger 11-16).
const SUBSCRIPTIONS =
  /\bsubscriptions\b|\bsubscription list\b|\bwhat (?:am i|do i) pay(?:ing)? for(?: (?:each|every|a) month| monthly)?$|\b(?:recurring|regular|monthly) (?:charges|payments|bills)\b|\bwhat (?:charges|bills) me\b/;
const ALL_RECURRING =
  /\bwhat (?:am i|do i) pay(?:ing)? for(?: (?:each|every|a) month| monthly)?$|\b(?:recurring|regular|monthly) (?:charges|payments|bills)\b|\bwhat (?:charges|bills) me\b/;
// Spec step 95: what starts each guided flow, and picks one up again.
const FLOW_STARTS: readonly [FlowId | "resume", RegExp][] = [
  [
    "budget",
    /^(?:let'?s |help me )?(?:set ?up|make|create|start|add)(?: (?:a|my|some|new))? budgets?$|^budget (?:help|setup|set ?up)$/,
  ],
  [
    "goal",
    /^(?:let'?s |help me )?(?:set(?: ?up)?|make|create|start|add)(?: (?:a|my|new))?(?: savings)? goal$|^(?:new|start a) savings goal$/,
  ],
  [
    "switch",
    /^(?:help me )?switch(?: (?:my|the|a))? (?:providers?|phone(?: plan)?|internet|carrier|plan)$|^(?:find|get) (?:me )?a cheaper (?:phone(?: plan)?|internet|plan|provider)$/,
  ],
  [
    "dispute",
    /^(?:dispute|report|challenge|contest)(?: (?:a|the|this|my))? (?:charge|transaction|payment)$|^i was (?:charged|billed) (?:twice|wrong|wrongly|by mistake|incorrectly)$|^(?:a )?wrong charge$/,
  ],
  [
    "resume",
    /^(?:continue|resume|keep going|go on|carry on|where were we|pick up where (?:we|i) left off)$/,
  ],
];

// Spec step 96: searching the chat.
const SEARCH =
  /^search(?: (?:the|our|my) (?:chat|messages))?(?: for)? (.+)$|^find (.+?) in (?:the|our|my) (?:chat|messages)$|^where did (?:you|we|i) (?:say|talk about|mention) (.+)$/;

// Spec step 94: "how are my goals doing", "goals", "am I on track with my goals".
const GOALS =
  /^(?:how (?:are|is) |show (?:me )?|what are |list )?(?:my |our )?(?:savings )?goals?(?: doing| progress| looking)?$|\bgoals? (?:progress|doing)\b|\bon track (?:for|with) (?:my |our )?goals?\b/;
const COST = [
  /^how much (?:is|are|was|does|do) (?:i pay for |i spend for |i pay )?(.+?)(?: cost(?: me| us)?)?(?: (?:a|per|each|every) (month|year))?$/,
  /^how much (?:am i paying|do i pay|i pay) (?:for )?(.+?)(?: (?:a|per|each|every) (month|year))?$/,
  /^what (?:does|do|is|are) (.+?) cost(?: me| us)?(?: (?:a|per|each|every) (month|year))?$/,
  /^what(?:'s| is) (?:the )?(?:cost|price) (?:of|for) (.+?)(?: (?:a|per|each|every) (month|year))?$/,
  /^what do i pay (?:for )?(.+?)(?: (?:a|per|each|every) (month|year))?$/,
  // "How much do I send Sam Lee?": what goes to them, as "how much do I pay Sam Lee" (11-23).
  /^how much (?:do|did) i (?:send|give) (?!(?:on|by|through|with|via|over|using|to) )(.+?)(?: (?:a|per|each|every) (month|year))?$/,
  // "When is rent due?": what it costs and when it's next charged (debugger 11-17: no answer).
  /^when(?: is|'s) (?:my |the )?(?:next )?(?!(?:bills?|payments?)\b)(.+?) due()$/,
  // "When is my next rent payment?" asks the same (debugger 11-18: no answer).
  /^when(?: is|'s) (?!(?:my |the )?(?:next )?(?:bills?|payments?)\b)(?:my |the )?(?:next )?(.+?) (?:payment|bill)()$/,
  /^when do i pay (?:my |the )?(?!(?:bills?|payments?)\b)(.+?)()$/,
  // "Is my phone bill too high?": what it costs (debugger 11-17: it read as a health plan bill).
  /^(?:is|was) (?:my|the) (.+?) bill (?:too (?:high|much)|a lot|normal)()$/,
];
// "Should I cancel Spotify?" is about Spotify, which its finding answers (debugger 11-17: no answer).
const ABOUT =
  /^(?:should i (?:cancel|keep|drop|stop paying for)|tell me (?:more )?about|what(?:'s| is| was) (?:up with|going on with)|what happened (?:with|at|to|on)|explain|what about|show me|details on|info on) (.+)$/;
// "and Hulu?", "what about last month?", "same for Peacock".
const FOLLOW =
  /^(?:and|what about|how about|same for|same with|also|ok and|and what about|and how about)(?: for| on| at| with)? (.+)$/;
// "last month", "in August", "september 2026": a month and nothing else.
const MONTH_ONLY = new RegExp(
  `^(?:(?:in|for|during) )?(?:(?:this|last|next) month|${MONTH_NAME}(?: \\d{4})?)$`,
);
// Words that point back at what the conversation was about.
export const PRONOUNS: readonly string[] = [
  "it",
  "that",
  "this",
  "that one",
  "this one",
  "them",
  "those",
];
// A name on its own is at most this many words.
const ABOUT_MAX_WORDS = 3;
const WHY_FEE =
  /\bwhy\b.{0,40}\b(?:fees?|overdraft|maintenance|nsf|insufficient funds)\b|\bwhat(?:'s| is) (?:this|that|the) (?:\$[\d.,]+ )?fee\b/;
// "How much did Hulu go up?", "when did Netflix go up?": one merchant's price, which its price-rise
// finding answers. Prices about to go up are PRICE_RISES', earlier.
const WENT_UP =
  /^(?:(?:how much|when|why) (?:did|has|have)|did|has|have) (?:my |the )?([a-z][a-z0-9&+' .-]*?) (?:go|gone|went) up\b/;
const SPARE_CASH =
  /\b(?:extra|idle|spare|leftover|excess) (?:cash|money)\b|\bcash (?:that'?s )?(?:just )?(?:sitting|doing nothing)\b/;

const REFUND =
  /^(?:i )?(?:get|want|need|request|ask for|claim) (?:my |a |the )?(?:money back|refund) (?:from|for|on|at) (.+)$|^refund (?:from |for |my )?(.+)$/;
const CANCEL =
  /^(?:cancel|unsubscribe(?: from)?|stop(?: paying(?: for)?)?|end|get rid of|drop|quit) (.+)$/;
const LOWER = /^(?:lower|reduce|cut|negotiate|bring down|shrink) (.+)$/;

// Spec step 185: "put the savings in my emergency fund", "move $200 to my vacation goal".
const MOVE_TO_GOAL =
  /^(?:put|move|send|add|transfer|save|stash) (?:all of |all )?(?:the |that |those |my )?(savings?|money (?:i|that) save[ds]?|it|that|them|\$?[\d,]+(?:\.\d{1,2})?(?: dollars)?) (?:in|into|to|toward|towards) (?:my |our |the )?(.+?)(?: goal| account)?$/;

function moveToGoal(text: string): Intent | null {
  const m = MOVE_TO_GOAL.exec(text);
  if (!m) return null;
  const amount = /[\d]/.test(m[1])
    ? Math.round(Number(m[1].replace(/[$,]|dollars/g, "").trim()) * 100)
    : ("savings" as const);
  if (amount !== "savings" && !(amount > 0)) return null;
  return { kind: "move_to_goal", amountCents: amount, goal: m[2].trim() };
}

// What a plan can be made of: something Jane does on a tap.
const actionable = (i: Intent) =>
  i.kind === "act" || i.kind === "move_to_goal" || (i.kind === "insurance" && i.ask === "quotes");

const JOINERS = /\s*,?\s+(?:and then|and also|then|and)\s+|\s*;\s*|,\s+/;

// Spec step 185: "switch my car insurance and put the savings in my emergency fund" is
// two actions; "cancel netflix and hulu" carries the verb to Hulu. Null unless every part
// is something Jane does on a tap.
function parseMulti(text: string, asOf: string): Intent | null {
  const pieces = text.split(JOINERS).filter(Boolean);
  if (pieces.length < 2) return null;
  const parts: Intent[] = [];
  for (const piece of pieces) {
    let intent = parseIntent(piece, asOf, { single: true });
    const before = parts.at(-1);
    if (!actionable(intent) && before?.kind === "act")
      intent = parseIntent(`${before.verb} ${piece}`, asOf, { single: true });
    if (!actionable(intent)) return null;
    parts.push(intent);
  }
  return { kind: "multi", parts };
}

export function parseIntent(
  raw: string,
  asOf: string,
  { single = false }: { single?: boolean } = {},
): Intent {
  const text = fixTypos(normalize(raw));
  if (!single) {
    const multi = parseMulti(text, asOf);
    if (multi) return multi;
  }
  const move = moveToGoal(text);
  if (move) return move;
  if (!text || HELP.test(text)) return { kind: "help" };
  if (GREETING.test(text)) return { kind: "greeting", thanks: false };
  if (THANKS.test(text)) return { kind: "greeting", thanks: true };
  const ack = parseAck(text);
  if (ack) return ack;
  // "Why?" and "tell me more" are about the last answer: read against the conversation.
  if (EXPLAIN.test(text)) return { kind: "explain" };
  if (CUSHION_ASK.test(text)) {
    return { kind: "decision", item: "cushion", label: "an emergency fund" };
  }
  // "What happened to my money this month" is the month's spending, not Jane's own log.
  const happened = /^what happened to my (?:money|spending|cash)(?: (this|last) month)?\W*$/.exec(
    text,
  );
  if (happened) {
    const d = new Date(`${asOf}T00:00:00Z`);
    if (happened[1] === "last") d.setUTCMonth(d.getUTCMonth() - 1);
    return { kind: "spending", category: null, month: d.toISOString().slice(0, 7) };
  }
  if (PAUSE.test(text)) return { kind: "pause_autopilot" };
  // "What did you check on my credit this month?" is the credit check-up, not what was checked.
  if (CHECKED.test(text) && !CREDIT_MONTHLY.test(text)) return { kind: "checked" };
  const figureHow = parseFigureHow(text);
  if (figureHow) return figureHow;
  if (BOOKS.test(text)) return { kind: "books" };
  // "Why did I pay $100 to Vercel?": one merchant's charge, with its history, before the charge's
  // own answers, which have no name to go by. The wordings nothing else claimed come near the end.
  const explain = parseChargeExplain(text, "early");
  if (explain) return { kind: "charge_explain", ...explain, day: dayAsked(text, asOf) };
  const story = CHARGE_STORY.exec(text);
  if (story) {
    const target = cleanTarget((story[1] ?? story[2] ?? story[3] ?? story[4])!);
    // "What was the $14 Nelnet charge?": a charge of that amount (upload S3: "a charge at $14
    // nelnet" was looked for by name).
    const dollars = /^\$([\d,]+(?:\.\d{2})?)\b/.exec(target)?.[1];
    if (dollars) {
      return {
        kind: "charge_amount",
        amountCents: Math.round(Number(dollars.replace(/,/g, "")) * 100),
        day: dayAsked(text, asOf),
      };
    }
    return { kind: "charge_story", target };
  }
  const fromPeople = FROM_PEOPLE.exec(text);
  if (fromPeople) {
    const who = (fromPeople[1] ?? fromPeople[2] ?? fromPeople[3] ?? fromPeople[4])!;
    return { kind: "money_from_people", who: PEOPLE_APPS.test(who) ? null : who };
  }
  const byApp = SENT_BY_APP.exec(text);
  if (byApp) return { kind: "sent_by_app", app: byApp[1]! };
  if (TO_SAVINGS.test(text)) return { kind: "savings_moves" };
  const plans = PLAN_SWITCH.exec(text);
  if (plans) return { kind: "plan_switch", target: cleanTarget(plans[1]!) };
  if (INCOME.test(text) && !/\b(?:tax|taxes|after|if|would|could|should)\b/.test(text)) {
    return { kind: "income", period: YEARLY.test(text) ? "year" : "month" };
  }
  const charged = CHARGED.exec(text);
  if (charged) {
    const dollars = Number((charged[1] ?? charged[2])!.replace(/,/g, ""));
    if (dollars > 0) {
      return {
        kind: "charge_amount",
        amountCents: Math.round(dollars * 100),
        day: dayAsked(text, asOf),
      };
    }
  }
  if (FEES_PAID.test(text) && !INVESTING_FEES.test(text))
    return { kind: "fees_paid", late: /\blate fees?\b/.test(text) };
  // Whether it happened, not how to make it happen: "did my fee get refunded?", "which fees were
  // removed?" (manager 11-23). Before the waiver, which takes "can", "could" and "how".
  if (FEE_FACT.test(text) && !INVESTING_FEES.test(text)) return { kind: "fee_refunds" };
  if (FEE_WAIVER.test(text) && !INVESTING_FEES.test(text)) return { kind: "fee_waiver" };
  if (CLOSE.test(text)) return { kind: "month_close" };
  const saveMore = SAVE_MORE.exec(text);
  if (saveMore) {
    const cents = Math.round(Number(saveMore[1].replace(/,/g, "")) * 100);
    if (cents > 0) return { kind: "save_more", monthlyCents: cents };
  }
  // "Should I buy bitcoin?" is about their debts, cushion and goals, not about bitcoin.
  const decision = parseDecision(text);
  if (decision) return decision;
  const whatIf = parseWhatIf(text);
  if (whatIf) return whatIf;
  const longView = parseLongView(text);
  if (longView) return longView;
  const profile = parseProfile(text);
  if (profile) return profile;
  if (STEADY.test(text)) return { kind: "steady_pay" };
  if (PRICE_RISES.test(text)) return { kind: "price_rises" };
  if (TWO.test(text)) return { kind: "money_for_two" };
  if (TRADEOFFS.test(text)) return { kind: "goal_tradeoffs" };
  if (NET_WORTH.test(text)) return { kind: "net_worth" };
  if (BALANCE_FORECAST.test(text)) return { kind: "balance_forecast" };
  const budgetFor = BUDGET_FOR.exec(text);
  if (budgetFor) {
    const category = matchCategory(cleanTarget(budgetFor[1] ?? budgetFor[2]), CATEGORY_LIST);
    if (category) return { kind: "spending", category, month: asOf.slice(0, 7) };
  }
  if (WHY_DID.test(text)) return { kind: "timeline", why: true };
  if (TIMELINE.test(text)) return { kind: "timeline", why: false };
  if (WHOLE_MONTH.test(text)) return { kind: "whole_picture", focus: "month" };
  if (WHOLE_NOW.test(text)) return { kind: "whole_picture", focus: "now" };
  // "What's one thing I'm doing wrong": the top item alone, in a sentence.
  if (ONE_THING.test(text)) return { kind: "priorities", one: true };
  if (PRIORITIES.test(text)) return { kind: "priorities" };
  if (PAYCHECK.test(text)) return { kind: "paycheck" };
  if (HEALTH.test(text)) return { kind: "health" };
  if (MONTHLY_REPORT.test(text)) return { kind: "monthly_report" };
  const sector = parseSectorIntent(text);
  if (sector) return sector;
  if (BILLS_PAID.test(text)) return { kind: "bills_paid" };
  if (SAVED.test(text)) return { kind: "saved" };
  if (REVIEW.test(text)) return { kind: "review" };
  if (CHANGES.test(text)) return { kind: "changes" };
  // Spec step 165: a move that names the states ("I moved from California to New York in
  // June") is for the state taxes; "I just moved" is the moving checklist's.
  const taxMove = parseTaxIntent(text);
  if (taxMove?.ask === "move") return taxMove;
  const life = LIFE.find(([, pattern]) => pattern.test(text));
  if (life) return { kind: "life_event", event: life[0] };
  if (WHAT_DID.test(text)) return { kind: "what_did" };
  if (APPROVE_ALL.test(text)) return { kind: "approve_all" };
  if (UNDO.test(text)) return { kind: "undo" };
  if (UNDO_TRANSFER.test(text)) return { kind: "undo", transfer: true };
  // Spec step 136: "what's a deductible?" is a question about the word, before the sectors.
  const learn = parseLearnIntent(text);
  if (learn) return learn;
  // Loans and debt (spec Phase Y) before taxes: "how much do I owe?" is about debts;
  // anything that mentions taxes is left to the tax questions.
  const debt = parseDebtIntent(text, parseAmount(text), asOf);
  if (debt) return debt;
  const tax = parseTaxIntent(text);
  if (tax) return tax;

  // Spec step 95: a guided flow.
  const flow = FLOW_STARTS.find(([, pattern]) => pattern.test(text));
  if (flow) return { kind: "flow", flow: flow[0] };
  // Spec step 96: "search for Netflix", "where did you say Hulu".
  const search = SEARCH.exec(text);
  if (search) return { kind: "search", query: (search[1] ?? search[2] ?? search[3]).trim() };

  // Spec step 91: something they're telling Jane, not asking.
  // ("keep me covered" is the insurance lane's, spec step 202, not something to keep.)
  const fact = /\bkeep me covered\b/.test(text) ? null : parseFact(text);
  if (fact) return { kind: "remember", draft: fact };

  // Spec step 88: a follow-up to what was just said: another month, or another name.
  const follow = FOLLOW.exec(text);
  if (follow) {
    const words = follow[1];
    if (MONTH_ONLY.test(words)) {
      const month = parseMonth(
        /^(?:in|for|during) /.test(words) ? words : `in ${words}`,
        asOf,
        "past",
      );
      if (month) return { kind: "follow_up", target: null, month };
    }
    // "What about my student loans?" is a question of its own, not a name to look up.
    for (const asked of [`how are ${words}`, words]) {
      const own = parseIntent(asked, asOf, { single: true });
      if (!["unknown", "follow_up", "about", "help", "greeting", "remember"].includes(own.kind)) {
        return own;
      }
    }
    return { kind: "follow_up", target: cleanTarget(words), month: null };
  }

  if (/\bafford\b/.test(text) || (AFFORD_ASK.test(text) && parseAmount(text) !== null)) {
    const what = purchaseOf(text);
    const recurring = RECURRING.test(text);
    return {
      kind: "afford",
      amountCents: parseAmount(text),
      what,
      month: parseMonth(text, asOf, "future"),
      category: what && matchCategory(what, CATEGORY_LIST) ? what : null,
      period: WEEK.test(text) ? "week" : recurring || /\bthis month\b/.test(text) ? "month" : null,
      recurring,
    };
  }
  // "how much is left in my FSA" is the insurance lane's (spec step 200), not spending money.
  if (SAFE.test(text) && !/\b(?:fsa|deductible|out[- ]of[- ]pocket)\b/.test(text)) {
    return { kind: "safe_to_spend" };
  }
  // Spec step 128 on: after affording, so "can I afford … my 401(k)" stays a money question.
  const investments = parseInvestmentIntent(text);
  if (investments) return investments;
  // Spec step 88: paydays, subscriptions and what one thing costs.
  const acting = REFUND.test(text) || CANCEL.test(text) || LOWER.test(text);
  if (!acting && PAYDAY.test(text) && !NOT_WHEN_PAID.test(text)) {
    return LAST_PAY.test(text) ? { kind: "payday", last: true } : { kind: "payday" };
  }
  if (!acting && GOALS.test(text)) return { kind: "goals" };
  if (!acting && SUBSCRIPTIONS.test(text)) {
    return {
      kind: "subscriptions",
      total: /\bhow much\b|\btotal\b|\bin all\b|\badd up\b/.test(text),
      all: ALL_RECURRING.test(text),
    };
  }
  // Insurance questions ("how much is my home insurance") are the insurance lane's own.
  if (!acting && !SPENDING.test(text)) {
    const insurance = parseInsurance(text);
    if (insurance) return insurance;
  }
  for (const pattern of COST) {
    const cost = pattern.exec(text);
    if (!cost) continue;
    const target = cleanTarget(cost[1]);
    // "How much is safe to spend" and "how much do I owe" belong elsewhere.
    // "how much do I (or we) make a month" is about pay, not a thing that costs "i make" (night QA
    // 10-30).
    if (
      target &&
      !SPENDING.test(target) &&
      !/^(?:due|coming up|left|owed?)$/.test(target) &&
      !/^(?:i|we)\b/.test(target)
    ) {
      return {
        kind: "cost",
        target,
        year: cost[2] === "year",
        ...(/^when\b/.test(text) ? { when: true as const } : {}),
      };
    }
  }
  if (SPENDING.test(text)) {
    // The period words end the name ("at safeway yesterday", "on groceries past week").
    const on =
      /\b(?:on|for|at) (.+?)(?= (?:this|last|past|in|during|so far|since|today|yesterday)\b|$)/.exec(
        text,
      );
    // "how much did I spend eating out": a spending word straight after, without "on" (night
    // round 11-06), taken only when it names one, so "spend last month" stays the whole month.
    const after =
      /\bspen(?:d|t|ding) (.+?)(?= (?:this|last|past|in|during|so far|since|today|yesterday)\b|$)/.exec(
        text,
      );
    const named = after && cleanTarget(after[1]);
    const category = on
      ? cleanTarget(on[1])
      : named && (matchSubcategory(named) || matchCategory(named, CATEGORY_LIST))
        ? named
        : "";
    // "On amazon a month": how often, not part of the name; a usual month, when no month is named
    // (debugger 11-17).
    const month = parseMonth(text, asOf, "past");
    // "How much do I spend at Coupa Cafe?" is a usual month too, and "how much have I spent on Uber?"
    // with no period is everything on file: both read as this month so far (walk notes, 11-18 to
    // 11-20: "You spent $14.20 at Uber in November 2026 so far" for $95.80 since Aug 28).
    const habitual = /\bdo (?:i|we) (?:usually |normally |typically )?spend\b/.test(text);
    const perMonth = month === null && (RECURRING.test(text) || habitual);
    // A week or a day asked for is not "everything on file", and not a month either: the answer
    // is the month so far, and says so.
    const shortPeriod: ShortPeriod | null = /\byesterday\b/.test(text)
      ? "yesterday"
      : /\btoday\b/.test(text)
        ? "today"
        : /\blast week\b/.test(text)
          ? "last_week"
          : /\b(?:this|past) week\b|\b(?:last|past) (?:7|seven) days\b/.test(text)
            ? "week"
            : null;
    const sinceStart =
      month === null &&
      !perMonth &&
      !shortPeriod &&
      /\b(?:have (?:i|we) spent|did (?:i|we) spend|(?:i|we)'ve spent)\b/.test(text);
    // "On spotify a year": what it costs a year, the cost answer's own (debugger 11-17).
    const yearly = / (?:(?:a|per|each|every) year|yearly|annually)$/;
    if (month === null && yearly.test(category)) {
      return { kind: "cost", target: category.replace(yearly, ""), year: true };
    }
    const target = category.replace(/ (?:(?:a|per|each|every) month|monthly|on average)$/, "");
    return {
      kind: "spending",
      category: target && !/^(?:month|week|year)$/.test(target) ? target : null,
      month: month ?? asOf.slice(0, 7),
      ...(perMonth && !shortPeriod ? { perMonth: true as const } : {}),
      ...(sinceStart ? { sinceStart: true as const } : {}),
      ...(shortPeriod && month === null ? { shortPeriod } : {}),
    };
  }
  if (COMING_UP.test(text)) {
    const days = /\bthis week\b/.test(text) ? CHAT_WEEK_DAYS : null;
    // "Due before payday" is a deadline, not the whole list (debugger 11-17).
    return BEFORE_PAYDAY.test(text)
      ? { kind: "coming_up", days, beforePayday: true }
      : { kind: "coming_up", days };
  }

  const refund = REFUND.exec(text);
  if (refund) return { kind: "act", verb: "refund", target: cleanTarget(refund[1] ?? refund[2]) };
  const cancel = CANCEL.exec(text);
  if (cancel) return { kind: "act", verb: "cancel", target: cleanTarget(cancel[1]) };
  const lower = LOWER.exec(text.replace(/^(?:how (?:do|can|could) i|how to|can i|help me) /, ""));
  if (lower) return { kind: "act", verb: "lower", target: cleanTarget(lower[1]) };

  const insurance = parseInsurance(text);
  if (insurance) return insurance;

  // "Should I move my extra cash?": about their cash, so the idle cash finding answers when there
  // is one (debugger 11-17: no answer).
  if (SPARE_CASH.test(text)) return { kind: "about", target: "cash" };
  // "Why is there a $6.95 fee?": about their fees, which the bank fee finding answers (debugger
  // 11-17: no answer, three walks running).
  // Explained as a charge of its amount is (the fee, how often, what waives it), not the fee card's
  // summary with its yearly figure (desktop sweeps 7 to 18: "why am I paying fees at Bank of
  // America?" got "$36.00 in fees … Could save about $144.00 a year").
  if (WHY_FEE.test(text)) {
    const dollars = /\$([\d,]+(?:\.\d{2})?)/.exec(text)?.[1];
    return {
      kind: "fee_why",
      amountCents: dollars ? Math.round(Number(dollars.replace(/,/g, "")) * 100) : null,
      // The kind of fee named ("why did I get an overdraft fee?"): the latest of that kind.
      named:
        /\b(overdraft|insufficient funds|nsf|late|atm|foreign|maintenance|monthly)\b/.exec(
          text,
        )?.[1] ?? null,
    };
  }
  // Debugger 11-19: "I can't answer that one yet" beside "Hulu went up from $9.99 to $11.99".
  // From its charges first, which say when (Plaid S6: "when did Netflix go up?" got the card's
  // summary, without Sep 3).
  const wentUp = WENT_UP.exec(text);
  if (wentUp) {
    const target = cleanTarget(wentUp[1]!);
    // "Why did it go up?" is the charge explained, with the day it went up in it; "when" and "how
    // much" stay the price change's own.
    const merchant = /^why\b/.test(text) ? merchantIn(target) : null;
    if (merchant) {
      return {
        kind: "charge_explain",
        target: merchant,
        amountCents: null,
        day: null,
        high: false,
        up: true,
      };
    }
    if (target) return { kind: "price_change", target };
  }
  // "Why was Vercel so high?": nothing else read it.
  const late = parseChargeExplain(text, "late");
  if (late) return { kind: "charge_explain", ...late, day: dayAsked(text, asOf) };
  const about = ABOUT.exec(text);
  if (about) return { kind: "about", target: cleanTarget(about[1]) };
  // A name on its own ("netflix", "the bank fees").
  if (/^[a-z][a-z0-9&+' -]*$/.test(text) && text.split(" ").length <= ABOUT_MAX_WORDS) {
    const target = cleanTarget(text);
    if (target) return { kind: "about", target };
  }
  return { kind: "unknown" };
}

// Everyday words for the spending categories (src/insights/labels.ts), so "food" finds
// "Food and drink" and "gas" finds "Transportation".
const CATEGORY_WORDS: Readonly<Record<string, readonly string[]>> = {
  "Food and drink": [
    "food",
    "eating",
    "eating out",
    "restaurants",
    "restaurant",
    "dining",
    "dining out",
    "groceries",
    "grocery",
    "coffee",
    "takeout",
    "take out",
    "lunch",
    "dinner",
    "drinks",
    "bars",
  ],
  Shopping: ["shopping", "stuff", "clothes", "clothing", "merchandise", "stores"],
  Transportation: [
    "transport",
    "gas",
    "fuel",
    "uber",
    "lyft",
    "taxis",
    "rides",
    "car",
    "parking",
    "commute",
    "transit",
  ],
  Travel: ["trips", "flights", "hotels", "vacation", "vacations"],
  "Rent and utilities": ["rent", "utilities", "electric", "electricity", "water", "bills"],
  Entertainment: ["fun", "movies", "streaming", "games", "concerts"],
  Medical: ["health", "doctor", "doctors", "pharmacy", "dentist", "healthcare"],
  "Personal care": ["haircut", "haircuts", "beauty", "gym", "fitness", "salon"],
  Home: ["house", "home improvement", "furniture", "repairs"],
  "Bank fees and interest": ["fees", "bank fees", "interest"],
  // Childcare is Plaid's GENERAL_SERVICES_CHILDCARE (night QA 10-30: "daycare" found nothing).
  Services: ["service", "daycare", "childcare", "child care", "nanny", "babysitter"],
  "Government and donations": ["donations", "charity", "government"],
  "Loan payments": ["loans", "loan"],
};

// The category label the person meant, or null. Matched loosely: the label itself, a
// word from its list, or a label with a word that starts with what they typed.
export function matchCategory(query: string, labels: readonly string[]): string | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const exact = labels.find((l) => l.toLowerCase() === q);
  if (exact) return exact;
  const byWord = labels.find((l) => CATEGORY_WORDS[l]?.includes(q));
  if (byWord) return byWord;
  if (q.length >= 3) {
    const partial = labels.find((l) =>
      l
        .toLowerCase()
        .split(" ")
        .some((w) => w.length >= 3 && w.startsWith(q)),
    );
    if (partial) return partial;
  }
  return null;
}
