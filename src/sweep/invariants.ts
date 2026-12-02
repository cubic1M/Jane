import { matterOf, sameMerchant } from "@/lib/jane-agent/same-matter";
import { PAYOFF_CUSHION_CENTS } from "@/config/bnpl";
import { FUND_NAMES } from "@/config/funds";
import { isHiddenPage } from "@/config/hidden-pages";
import { landing } from "@/lib/area-pages/landing";
import { FEE_LIST_PATH } from "@/detectors/bank-fees-of";
import { formatCents } from "@/lib/money";
import type { Flat } from "./diff";

// The walkers' bug classes as rules over what a person sees (debug 3, 11-19; the classes and the
// PRs behind each are in the manager's notes, debug3-invariants.md). Each rule reads the flat
// snapshot `snapshotAt` takes (./snapshot.ts) and says what breaks it, path by path. Pure: the
// unit tests feed them the cases the walkers found; src/sweep/invariants.integration.test.ts runs
// them over every sweep person.

// The fields a person reads, by the last name in their path. Ids, keys, links, kinds, the
// profile's facts and a finding's evidence (the bank's own lines, which Jane matches on) aren't
// shown as written.
const SHOWN = new Set([
  "body",
  "caption",
  "detail",
  "empty",
  "figure",
  "headline",
  "healthWhy",
  "label",
  "line",
  "merchant",
  "note",
  "short",
  "sub",
  "title",
  "value",
  "why",
]);
const NOT_SHOWN = /(?:^profile\.|\.watch\.|\.evidence\.|\.action\.|\.refs\.)/;

// Every shown text in a snapshot, with its path. A tree's summaries are shown text whatever their
// item is called (trees.<area>.summaries.<item>).
export function shownTexts(flat: Flat): [path: string, text: string][] {
  return Object.entries(flat).flatMap(([path, value]): [string, string][] => {
    if (typeof value !== "string" || NOT_SHOWN.test(path)) return [];
    const last = path.slice(path.lastIndexOf(".") + 1);
    const summary = /^trees\.[^.]+\.summaries\./.test(path);
    return summary || SHOWN.has(last) ? [[path, value]] : [];
  });
}

// Class 1: a name shown is the cleaned name, never the bank's raw line. What gives a raw line
// away, each one a walker found on a card or a page: a store or terminal number ("Target
// 00012345"), a processor's prefix ("SQ *", "PAYPAL *", "AMZN Mktp"), an ACH entry's codes ("PPD
// ID: 1223344556", "DES:", "transaction#"), a bank's transfer wording ("Online Transfer To …
// Ref"), a customer-service number ("800-1234567"), or the line still in capitals ("VERIZON
// WIRELESS PAYMENTS").
const RAW_LINE: [what: string, pattern: RegExp][] = [
  ["a store or terminal number", /(?:#\d{2,}|(?<![$\d,.\-/])\b\d{5,}\b)/],
  ["a processor's prefix", /\b(?:SQ|Sq|TST|Tst|PAYPAL|Paypal|PayPal|AMZN|Amzn|SP|DD) ?\*|Mktp\b/],
  ["an ACH code", /\b(?:PPD|CCD|WEB|TEL) ID\b|\bDES:|\bID: ?\d|transaction#/i],
  ["a bank's transfer wording", /\bOnline Transfer (?:To|From)\b|\bRef ?#|\bConf# ?\d/],
  ["a customer-service number", /\b(?:1-)?8(?:00|33|44|55|66|77|88)-?\d{3}-?\d{4}\b/],
  ["a line in capitals", /\b[A-Z]{2,}(?:[ &/][A-Z]{2,}){2,}\b/],
];

export function rawLineMarks(text: string): string[] {
  return RAW_LINE.flatMap(([what, pattern]) => (pattern.test(text) ? [what] : []));
}

export function rawNames(flat: Flat): string[] {
  return shownTexts(flat).flatMap(([path, text]) =>
    rawLineMarks(text).map((what) => `${path}: ${what} in "${text.slice(0, 120)}"`),
  );
}

// Class 3: an area's counts add up, and its tile says what its page says. A tree's line ("1
// urgent · 6 to look at") is its items' statuses counted, each branch's line and status are its
// own items', and Home's tile takes the tree's status and line (src/lib/hub/area-status.ts).
// Walkers found a branch whose urgent item hid its things to look at (#2101), a tile saying
// "All good" over a page with items (#2113), a count that left one out (#1889).
const COUNT = (line: unknown, word: "urgent" | "to look at") => {
  const m = typeof line === "string" ? new RegExp(`(\\d+) (?:things? )?${word}`).exec(line) : null;
  return m ? Number(m[1]) : 0;
};
const RANK: Record<string, number> = { good: 0, look: 1, act: 2 };
const worstOf = (statuses: unknown[]) =>
  statuses.reduce<string | undefined>(
    (w, s) => (typeof s === "string" && (!w || RANK[s]! > RANK[w]!) ? s : w),
    undefined,
  );
// The names under `prefix.` in a flat snapshot (an array's items, by their names).
const childrenOf = (flat: Flat, prefix: string) => [
  ...new Set(
    Object.keys(flat)
      .filter((k) => k.startsWith(`${prefix}.`) && k !== `${prefix}.length`)
      .map((k) => k.slice(prefix.length + 1).split(".")[0]!),
  ),
];

export function areaCounts(flat: Flat): string[] {
  const found: string[] = [];
  const areas = Object.keys(flat).flatMap((k) => /^trees\.([^.]+)\.tree\.sub$/.exec(k)?.[1] ?? []);
  for (const area of areas) {
    const tree = `trees.${area}.tree`;
    let urgent = 0;
    let look = 0;
    const branchStatuses: unknown[] = [];
    for (const b of childrenOf(flat, `${tree}.branches`)) {
      const branch = `${tree}.branches.${b}`;
      const items = childrenOf(flat, `${branch}.items`).map(
        (i) => flat[`${branch}.items.${i}.status`],
      );
      const u = items.filter((s) => s === "act").length;
      const l = items.filter((s) => s === "look").length;
      urgent += u;
      look += l;
      const line = flat[`${branch}.line`];
      if ((u > 0 || l > 0) && (COUNT(line, "urgent") !== u || COUNT(line, "to look at") !== l)) {
        found.push(`${branch}.line: "${String(line)}", its items: ${u} urgent, ${l} to look at`);
      }
      const status = flat[`${branch}.status`];
      const own = worstOf(items);
      if (own && own !== "good" && status !== own) {
        found.push(`${branch}.status: ${String(status)}, its items' worst: ${own}`);
      }
      branchStatuses.push(status);
    }
    const sub = flat[`${tree}.sub`];
    const counted = urgent > 0 || look > 0;
    if (
      counted
        ? COUNT(sub, "urgent") !== urgent || COUNT(sub, "to look at") !== look
        : COUNT(sub, "urgent") + COUNT(sub, "to look at") > 0
    ) {
      found.push(`${tree}.sub: "${String(sub)}", its items: ${urgent} urgent, ${look} to look at`);
    }
    const health = flat[`tiles.${area}.health`];
    const status = worstOf(branchStatuses) ?? "good";
    if (health !== undefined && health !== null && health !== status) {
      found.push(
        `tiles.${area}.health: ${String(health)} ("${String(flat[`tiles.${area}.healthWhy`])}"), its page: ${status} ("${String(sub)}")`,
      );
    }
  }
  return found;
}

// Class 5: nothing is said about now from statements that ended long ago. When a person's
// statements end too long ago to say what's held or paid now (`statementsEnd`, the report's and
// Home's rule, staleStatementsEnd), a text that speaks of now also says when its figure is from.
// Walkers found "You keep $1,950.16 in cash" (#2095), "$12,511.09 today" (#1938), a month's
// payday and subscriptions said as current (#2047), "how much money do I have?" with no date
// (#2004).
const SAYS_NOW = [
  // Not a cover's monthly benefit ("you have $0/mo" of disability cover), which isn't cash.
  /\b[Yy]ou (?:keep|have|pay) \$[\d,.]+(?!k?\/mo)\b/,
  /\$[\d,]+(?:\.\d{2})? today\b/,
  /\bNothing (?:is )?(?:coming up|due)\b/,
];
const SAYS_WHEN =
  /\b(?:statements?|which) end\b|\bas of\b|\bon (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}\b/;

export function nowFromOldData(flat: Flat, statementsEnd: string | null): string[] {
  if (!statementsEnd) return [];
  return shownTexts(flat).flatMap(([path, text]) =>
    SAYS_NOW.some((p) => p.test(text)) && !SAYS_WHEN.test(text)
      ? [`${path}: says now from statements that end ${statementsEnd}: "${text.slice(0, 120)}"`]
      : [],
  );
}

// Class 9: a link goes where it says, never to a page the beta hides (src/config/hidden-pages.ts:
// "nothing links to it"), wherever it's shown. A suggestion's button and the chat's links are
// drawn through landing() (src/lib/area-pages/landing.ts), which sends a hidden page to its area
// page; every other link is drawn as it is. Walkers found links to hidden pages on cards, trees
// and Home (#1886, #1894, #1909, #2060); debug 3 (11-19) found Home's strip linking every payday
// to /transfers and an open-enrollment deadline to /insurance/benefits. Rendered pages are
// crawled for the same (e2e/crawl.ts, "hidden-link").
const DRAWN_THROUGH_LANDING = /^(?:suggestions|chat)\./;

export function hiddenPageLinks(flat: Flat): string[] {
  return Object.entries(flat).flatMap(([path, href]) => {
    if (!path.endsWith(".href") || typeof href !== "string") return [];
    const drawn = DRAWN_THROUGH_LANDING.test(path) ? landing(href) : href;
    return isHiddenPage(drawn) ? [`${path}: goes to ${drawn}, a page the beta hides`] : [];
  });
}

// Class 6: no "nothing" claim when the history is too short to know. With less history than bills
// show in (CASH_FLOW_MIN_HISTORY_DAYS, the strip's own rule), a text that says nothing is due, or
// that it sees no bills or pay, also says the history is short. Walkers found "Nothing due in the
// next month" over one statement, rent and all (#2007), safe to spend with "no bills" from a
// month's data (#2064), "All good" over two weeks (#2107).
const SAYS_NONE = [
  /\bNothing (?:is )?(?:coming up|due)\b/,
  /\b(?:don't|didn't) see any (?:bills|income|pay|subscriptions)\b/,
  /\bNo (?:bills|income|subscriptions|paydays?)\b(?! to)/,
];
const SAYS_SHORT =
  /\b(?:[Tt]oo little|short|little) history\b|\bonly (?:\d+|a few|one) (?:days?|weeks?|months?|statements?)\b|\bonce (?:about )?(?:two|2) months\b|\bonly (?:one|a) (?:month|statement)\b/;

export function noneFromShortHistory(flat: Flat, short: boolean): string[] {
  if (!short) return [];
  return shownTexts(flat).flatMap(([path, text]) =>
    SAYS_NONE.some((p) => p.test(text)) && !SAYS_SHORT.test(text)
      ? [`${path}: says none from too little history: "${text.slice(0, 140)}"`]
      : [],
  );
}

// Class 2: a count agrees with its noun: "1 month", never "1 months"; "1 late fee". Walkers found
// "1 months of data" (#2019), "1 late fees" (#2064), "1 urgent · 1 things" (#2093). Not a lone 1
// that's part of a figure ("$1", "1.5", "11") or a date ("Nov 1"), and not words that end in s as
// one ("1 bonus").
const ONE_PLURAL =
  /(?<![\d.,$/-]|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* )\b1 ((?:late |new |more |open |unpaid |missed |full )?[a-z]+s(?<!ss|us|is))\b/;

export function onePlurals(flat: Flat): string[] {
  return shownTexts(flat).flatMap(([path, text]) => {
    const m = ONE_PLURAL.exec(text);
    return m ? [`${path}: "1 ${m[1]}" in "${text.slice(0, 120)}"`] : [];
  });
}

// Class 8: only what's owed is added up as owed. Home's loans tile ("$23k", "Owed on 4 accounts")
// is the debts on the Loans page added up, each at most a rounding apart, and counts the accounts
// with a balance (of all of them, "5 of 6", when one isn't known); the chat's "N are coming up,
// $X in all" adds up the rows it lists, never a return window's purchase. Walkers found a return
// window counted as owed (#2043), a liability with no limit read as $0 (#2018), fees counted as
// yearly bills (#1965), a payment that never pays off said as a total (#1942).
const DOLLARS = (text: unknown) => {
  const m = typeof text === "string" ? /\$([\d,]+(?:\.\d+)?)(k|m)?\b/.exec(text) : null;
  if (!m) return null;
  return Number(m[1]!.replace(/,/g, "")) * (m[2] === "k" ? 1e3 : m[2] === "m" ? 1e6 : 1);
};
// A shown figure's rounding: "$4.7k" is within $50, "$13k" within $500, "$312k" within $500.
const SLACK = (text: unknown) => {
  const m = typeof text === "string" ? /\$[\d,]+(\.\d+)?(k|m|M)?/.exec(text) : null;
  if (!m?.[2]) return 0.5;
  const unit = m[2] === "k" ? 1e3 : 1e6;
  return (m[1] ? unit / 10 ** (m[1].length - 1) : unit) / 2;
};

export function owedTotals(flat: Flat): string[] {
  const found: string[] = [];
  const debts = `trees.loans.tree.branches.debts.items`;
  // Each debt (an account or a pay-later plan) says its kind on its line; a row like "Installments
  // coming" doesn't.
  const accounts = childrenOf(flat, debts).filter(
    (i) => typeof flat[`${debts}.${i}.line`] === "string",
  );
  const owed = accounts.map((i) => flat[`${debts}.${i}.figure`]).filter((f) => DOLLARS(f) !== null);
  const value = flat["tiles.loans.value"];
  if (typeof value === "string" && DOLLARS(value) !== null) {
    const sum = owed.reduce<number>((a, f) => a + DOLLARS(f)!, 0);
    const slack = SLACK(value) + owed.reduce<number>((a, f) => a + SLACK(f), 0);
    if (Math.abs(sum - DOLLARS(value)!) > slack) {
      found.push(`tiles.loans.value: ${value}, the Loans page's debts add up to $${sum}`);
    }
  }
  const caption = flat["tiles.loans.caption"];
  const counted =
    typeof caption === "string" ? /^Owed on (\d+)(?: of (\d+))? accounts?$/.exec(caption) : null;
  if (counted) {
    const [n, of] = [Number(counted[1]), counted[2] ? Number(counted[2]) : owed.length];
    if (n !== owed.length || of !== accounts.length) {
      found.push(
        `tiles.loans.caption: "${caption}", the Loans page: ${owed.length} with a balance of ${accounts.length}`,
      );
    }
  }
  const chat = flat["chat.what bills are coming up.body"];
  const total = typeof chat === "string" ? /, (\$[\d,]+\.\d{2}) in all\./.exec(chat) : null;
  if (total) {
    const rows = childrenOf(flat, "home.summary.comingUp").map((r) => `home.summary.comingUp.${r}`);
    // The bills only: a deadline is listed after them and is not in the chat's total.
    const cents = (r: string) => {
      const bill = flat[`${r}.billCents`];
      const amount = flat[`${r}.amountCents`];
      return typeof bill === "number" ? bill : typeof amount === "number" ? amount : 0;
    };
    const sum = rows
      .filter(
        (r) =>
          flat[`${r}.bill`] === true ||
          (flat[`${r}.href`] !== "/deadlines" && flat[`${r}.kind`] !== "return"),
      )
      .reduce((a, r) => a + cents(r), 0);
    if (Math.round(DOLLARS(total[1])! * 100) !== sum) {
      found.push(
        `chat.what bills are coming up.body: ${total[1]} in all, what's owed in its rows: $${(sum / 100).toFixed(2)}`,
      );
    }
  }
  return found;
}

// Class 4: the same figure reads the same everywhere it's shown. Net worth on Home's hero, its
// chart's last point, the chat and both trees; safe to spend on Home, its hero and the chat; what's
// owed in the chat's net worth, the loans tile and Money's "Loans and cards". A short figure
// ("$178k") agrees when it's the exact one rounded. Last month's close, its net worth to the chart's
// on the month's last day. Walkers found net worth one figure on Home and
// another in the chat (#1904, #2011), safe to spend two ways (#1938, #2014), income two ways
// (#2063, #2097).
const CENTS = (text: unknown) => {
  const m = typeof text === "string" ? /([−-])?\$([\d,]+(?:\.\d+)?)(k|M|m)?\b/.exec(text) : null;
  if (!m) return null;
  const unit = m[3] === "k" ? 1e3 : m[3] ? 1e6 : 1;
  return Math.round(Number(m[2]!.replace(/,/g, "")) * unit * 100) * (m[1] ? -1 : 1);
};
// Whether a shown figure is `cents` as written: exactly, or rounded to its own last digit.
const reads = (text: unknown, cents: number) => {
  const shown = CENTS(text);
  if (shown === null) return true;
  // "$4.7k", or whole dollars ("$877" for $877.38, a tree's figure).
  const short = typeof text === "string" && /\$[\d,.]+[kmM]\b|\$[\d,]+(?![\d,]|\.\d)/.test(text);
  return (
    Math.abs(shown - cents) <= (short ? SLACK((text as string).replace(/[−-]/, "")) * 100 : 0.5)
  );
};

export function sameFigures(flat: Flat): string[] {
  const found: string[] = [];
  const check = (what: string, cents: unknown, shown: [path: string, text: unknown][]) => {
    if (typeof cents !== "number") return;
    for (const [path, text] of shown) {
      if (text !== undefined && text !== null && !reads(text, cents)) {
        found.push(`${path}: "${String(text).slice(0, 100)}", ${what} is ${cents / 100}`);
      }
    }
  };
  const last = flat["netWorth.length"];
  const worth = flat["home.hero.netWorth.cents"];
  check("net worth", worth, [
    [
      "netWorth (its last day)",
      typeof last === "number" && typeof flat[`netWorth.${last - 1}.cents`] === "number"
        ? `${(flat[`netWorth.${last - 1}.cents`] as number) < 0 ? "-" : ""}$${Math.abs(flat[`netWorth.${last - 1}.cents`] as number) / 100}`
        : undefined,
    ],
    [
      "chat.what's my net worth.body",
      /net worth is ([−-]?\$[\d,.]+)/.exec(
        String(flat["chat.what's my net worth.body"] ?? ""),
      )?.[1],
    ],
    [
      "trees.ahead…worth:today.figure",
      flat["trees.ahead.tree.branches.worth.items.worth:today.figure"],
    ],
    [
      "trees.money…have:net-worth.figure",
      flat["trees.money.tree.branches.have.items.have:net-worth.figure"],
    ],
  ]);
  // A card says what the page it opens says. The student loan card's "the lowest income-driven plan
  // at about $Y a year of pay would ask about $X a month" is /loans/student's year of pay and its
  // lowest of IBR and RAP (debug 2, sweep 7, 11-18: the card said $139.98, the page RAP $41.36).
  const plans = ["ibr", "rap"]
    .map((p) => flat[`loansStudent.plans.${p}`])
    .filter((c): c is number => typeof c === "number");
  if (plans.length > 0) {
    const cards = shownTexts(flat).flatMap(([path, text]) => {
      const m =
        /lowest income-driven plan at about (\$[\d,]+\.\d{2}) a year of \w+ would ask about (\$[\d,]+\.\d{2}) a month/.exec(
          text,
        );
      return m ? [{ path, year: m[1], month: m[2] }] : [];
    });
    check(
      "/loans/student's year of pay",
      flat["loansStudent.agiCents"],
      cards.map((c): [string, unknown] => [`${c.path} (year)`, c.year]),
    );
    check(
      "/loans/student's lowest income-driven plan a month",
      Math.min(...plans),
      cards.map((c): [string, unknown] => [`${c.path} (a month)`, c.month]),
    );
  }
  // Last month's close says net worth as the chart has it on the month's last day (debug 2, 11-18:
  // "Net worth at the close: $642.18", that day's balance, for an Oct 31 the chart had at $915.16).
  const closeMonth = flat["close.month"];
  const closeWorth = flat["close.netWorthCents"];
  if (
    typeof closeMonth === "string" &&
    typeof closeWorth === "number" &&
    typeof last === "number"
  ) {
    const [y, m] = closeMonth.split("-").map(Number);
    const end = new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
    for (let i = 0; i < last; i += 1)
      if (flat[`netWorth.${i}.date`] === end)
        check(`net worth on the chart on ${end}`, flat[`netWorth.${i}.cents`], [
          [
            "close.netWorthCents",
            `${closeWorth < 0 ? "-" : ""}$${(Math.abs(closeWorth) / 100).toFixed(2)}`,
          ],
        ]);
  }
  check("safe to spend", flat["home.summary.safeToSpend.safeCents"], [
    [
      "home.hero.safe.cents",
      // Short before payday: the hero holds what's short, as a positive amount, with `short`.
      typeof flat["home.hero.safe.cents"] === "number"
        ? `${flat["home.hero.safe.short"] === true ? "-" : ""}$${Math.abs(flat["home.hero.safe.cents"] as number) / 100}`
        : undefined,
    ],
    [
      "chat.what's safe to spend.body",
      /You have ([−-]?\$[\d,.]+) safe to spend/.exec(
        String(flat["chat.what's safe to spend.body"] ?? ""),
      )?.[1],
    ],
  ]);
  const owe = /owe (\$[\d,]+\.\d{2})/.exec(
    String(flat["chat.what's my net worth.body"] ?? ""),
  )?.[1];
  // Checking in the chat's cash answer ("$3,087.33 in Chase Checking", each checking place) is
  // Home's "In checking now", walked forward from a statement as every figure is (#1099). The
  // walk found "$3,022.33" in checking and "Your cash is $3,087.33" in one answer (upload S4).
  const cashBody = String(flat["chat.how much cash do I have.body"] ?? "");
  const checkingNames = Object.keys(flat)
    .filter((k) => /^cash\.places\.\d+\.kind$/.test(k) && flat[k] === "checking")
    .map((k) => flat[k.replace(/kind$/, "name")]);
  const inChecking = checkingNames.map(
    (name) =>
      new RegExp(
        `(\\$[\\d,]+\\.\\d{2}) in ${String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`,
      ).exec(cashBody)?.[1],
  );
  if (inChecking.length > 0 && inChecking.every((f) => f !== undefined)) {
    const sum = inChecking.reduce((s, f) => s + (CENTS(f!) ?? 0), 0);
    check("in checking now", flat["home.summary.safeToSpend.balanceCents"], [
      ["chat.how much cash do I have.body (checking)", `$${(sum / 100).toFixed(2)}`],
    ]);
  }
  check("what's owed", owe === undefined ? undefined : CENTS(owe), [
    ["tiles.loans.value", flat["tiles.loans.value"]],
    [
      "trees.money…have:loans.figure",
      flat["trees.money.tree.branches.have.items.have:loans.figure"],
    ],
  ]);
  // Income a month is the profile's wherever it's said: the chat's answer (explain_figure, behind
  // "how much do I make" and /figures/monthly_income) and "You earn about $X a month" on a card. The
  // chat read the last full months' deposits: "$5,251.69" beside the card's "$5,083.50" (debug 3,
  // 11-19).
  check("the profile's monthly income", flat["income.monthlyCents"], [
    ["income.chatFigure", flat["income.chatFigure"]],
    ["income.chatMonth", flat["income.chatMonth"]],
    ...shownTexts(flat).flatMap(([path, text]) =>
      [...text.matchAll(/\byou earn about (\$[\d,]+\.\d{2}) a month\b/gi)].map(
        (m): [string, unknown] => [path, m[1]],
      ),
    ),
  ]);
  // Income on the tax cards ("income near $X", the Saver's Credit and Match, CARE, the renters
  // credit) is one year (yearIncomeOf), and when that year is only pay it's the profile's month of
  // it (debug 3, upload S5, 11-19: three paychecks every two weeks in a month's file read "$1,860 a
  // month" and "Income near $28,489.50"; the schedule says $1,343 and about $20,956).
  // Each says its year ("2026 income near $X"): a card for last year, after it ends, reads last
  // year's (the Saver's Credit in January).
  const thisYear = Number(String(flat.asOf ?? "").slice(0, 4));
  const near = shownTexts(flat).flatMap(([path, text]) =>
    [...text.matchAll(/\b(?:(\d{4}) )?income near (\$[\d,]+\.\d{2})/gi)].map((m) => ({
      path,
      cents: m[2],
      last: m[1] !== undefined && Number(m[1]) < thisYear,
    })),
  );
  const shownAs = (last: boolean) =>
    near.filter((n) => n.last === last).map((n): [string, unknown] => [n.path, n.cents]);
  const lastYearCents = flat["income.lastYearCents"];
  if (typeof lastYearCents === "number" && lastYearCents > 0)
    check("last year's income", lastYearCents, shownAs(true));
  const yearCents = flat["income.yearCents"];
  if (typeof yearCents === "number" && yearCents > 0) {
    check("the year's income", yearCents, [
      ["income.chatYearGross", flat["income.chatYearGross"]],
      ...shownAs(false),
    ]);
    if (flat["income.payOnly"] === true)
      check("the profile's month of pay, as a year", flat["income.fromMonthCents"], [
        ["income.yearCents", `$${(yearCents / 100).toFixed(2)}`],
      ]);
  }
  // And a month that's only pay is the pay schedule's month: the paycheck Home's payday names
  // times the paychecks a month its schedule brings, whatever paydays the data happens to hold.
  const scheduleMonth = flat["income.scheduleMonthCents"];
  const month = flat["income.monthlyCents"];
  if (
    flat["income.payOnly"] === true &&
    typeof scheduleMonth === "number" &&
    scheduleMonth > 0 &&
    typeof month === "number"
  )
    check("the pay schedule's month", scheduleMonth, [
      ["income.monthlyCents", `$${(month / 100).toFixed(2)}`],
    ]);
  return found;
}

// Class 7: one fact is said once. A sentence never ends on a clause that is only a figure it
// already said ("now costs $120.00 (…): $120.00.", "A benefit of $3,050.10 a month, … until 65:
// $3,050.10 a month short."). Walkers found a figure said twice in one answer (#1897, #1917,
// #1947, #2088) and a list said twice (#1906, #1920).
const RESTATED =
  /(\$[\d,]+\.\d{2})\b.*[:;] (?:about )?\1(?: (?:a|per) (?:month|year))?(?: short)?\.$/;

export function saidTwice(flat: Flat): string[] {
  return shownTexts(flat).flatMap(([path, text]) => {
    const sentence = text.split(/(?<=[.!?])\s+(?=[A-Z$])/).find((s) => RESTATED.test(s.trim()));
    return sentence ? [`${path}: says a figure twice in "${sentence.trim().slice(0, 140)}"`] : [];
  });
}

// And one holding is one card: two suggestions never name the same fund in their short line. The
// fee card and the 401(k) menu card both named the same costly fund for four sample people (debug 3,
// 11-19); one fee and one missing cover were the same (#2090, #2094).
const FUNDS = Object.values(FUND_NAMES);

export function twoCardsOneHolding(flat: Flat): string[] {
  const named = new Map<string, string[]>();
  for (const [path, text] of Object.entries(flat)) {
    const card = /^suggestions\.([^.]+)\.short$/.exec(path)?.[1];
    if (!card || typeof text !== "string") continue;
    for (const fund of FUNDS.filter((f) => text.includes(f))) {
      named.set(fund, [...(named.get(fund) ?? []), card]);
    }
  }
  return [...named]
    .filter(([, cards]) => cards.length > 1)
    .map(([fund, cards]) => `${fund}: one holding, ${cards.length} cards (${cards.join(", ")})`);
}

// And a balance walked forward from a statement is said as an estimate, wherever it's shown. Today's
// checking is a statement's balance with the pay and bills expected since its day added (#1099); a
// text that shows that figure says "estimated" (#2142's "In checking now, estimated · +$1,568 of
// pay and bills expected since your Nov 12 statement") or, as Money and Bills say it after the
// statement's own figure and day, "about $X today". The cash page and the chat's cash answer gave
// it as a plain balance (debug 3, 11-19).
const SAYS_ESTIMATE = /\bestimated\b|\babout \$/i;
const dollars = (cents: number) =>
  `${cents < 0 ? "-" : ""}$${(Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

export function walkedUnlabelled(flat: Flat): string[] {
  const walked = new Set<string>();
  const since = flat["home.summary.safeToSpend.sinceStatement.cents"];
  const home = flat["home.summary.safeToSpend.balanceCents"];
  if (typeof since === "number" && since !== 0 && typeof home === "number")
    walked.add(dollars(home));
  for (const [path, cents] of Object.entries(flat)) {
    if (/^cash\.places\.\d+\.today\.cents$/.test(path) && typeof cents === "number") {
      walked.add(dollars(cents));
    }
  }
  if (walked.size === 0) return [];
  return shownTexts(flat).flatMap(([path, text]) =>
    [...walked].some((w) =>
      new RegExp(`${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\d])`).test(text),
    ) && !SAYS_ESTIMATE.test(text)
      ? [`${path}: a balance walked forward from a statement, unlabelled: "${text.slice(0, 140)}"`]
      : [],
  );
}

// And nothing is decided from an estimate (the manager, 11-19): an offer that needs checking to
// cover it reads checking as the bank or statement shows it, never walked forward with pay Jane
// expects but hasn't seen. The pay-later page offered "checking can cover the payoff" on the
// estimate; the idle-cash card and the cushion read the statement.
export function decidedOnEstimate(flat: Flat): string[] {
  const shown = flat["decides.checkingAsShown"];
  if (typeof shown !== "number") return [];
  return Object.keys(flat)
    .filter((k) => /^decides\.payoffs\.\d+\.canCoverPayoff$/.test(k) && flat[k] === true)
    .flatMap((k) => {
      const at = k.replace(/canCoverPayoff$/, "");
      const owed = flat[`${at}balanceCents`];
      return typeof owed === "number" && shown - owed < PAYOFF_CUSHION_CENTS
        ? [
            `${at}canCoverPayoff: ${String(flat[`${at}name`])} offered with $${(shown / 100).toFixed(2)} in checking as shown, under its $${(owed / 100).toFixed(2)} and cushion`,
          ]
        : [];
    });
}

// Class 7 inside a list (the manager, 11-20): within one column of an area page, no charge,
// merchant or holding is counted in two lines' figures, and a line that adds up others isn't shown
// beside them. Spending's Subscriptions listed one Netflix as "A cheaper plan, same service $78/yr"
// and as "Netflix $186/yr" (#2147), and "Subscriptions to review $169/yr" ("across 3
// subscriptions") above the reviews it adds up (#2160). A named line is one thing (its id carries a
// merchant, account, holding, policy or plan); any other line with a figure is drawn from them:
// - it never names a named line beside it ("A cheaper plan …: Netflix …" beside "Netflix");
// - when it adds up several things ("3 subscriptions", "10 regular charges"), no named line is
//   beside it;
// - two such lines never add up the same kind of thing ("4 bills" this week, "16 bills" this
//   month), unless one says it's what the other leaves ("After this week", "the rest of").
// The branch's own figure, its header, is the column's total and isn't a line.
const MANY =
  /\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten) (subscriptions|regular charges|charges|bills|fees|funds|holdings|cards|loans|debts|accounts|policies|payments|plans)\b/i;
const MONEY = /\$\d/;
const REST = /\b(?:after|rest of|other|besides)\b/i;
const NAMED = /merchant:|account:|bnpl:|:c[a-z0-9]{20,}/;
const nounOf = (noun: string) =>
  ({ "regular charges": "charges", subscriptions: "charges" })[noun.toLowerCase()] ??
  noun.toLowerCase();

export function listDoubles(flat: Flat): string[] {
  const found: string[] = [];
  const areas = Object.keys(flat).flatMap((k) => /^trees\.([^.]+)\.tree\.sub$/.exec(k)?.[1] ?? []);
  for (const area of areas) {
    for (const b of childrenOf(flat, `trees.${area}.tree.branches`)) {
      const branch = `trees.${area}.tree.branches.${b}`;
      const lines = childrenOf(flat, `${branch}.items`)
        .map((id) => {
          const at = `${branch}.items.${id}`;
          const line = String(flat[`${at}.line`] ?? "");
          const summary = String(flat[`trees.${area}.summaries.${id}`] ?? "");
          return {
            at,
            named: NAMED.test(id),
            label: String(flat[`${at}.label`] ?? ""),
            shown: `"${String(flat[`${at}.label`] ?? "")} ${String(flat[`${at}.figure`] ?? "")}"`,
            figure: String(flat[`${at}.figure`] ?? ""),
            words: `${String(flat[`${at}.label`] ?? "")} ${line} ${summary}`,
            many: MANY.exec(`${line} ${summary}`),
          };
        })
        .filter((l) => MONEY.test(l.figure));
      const named = lines.filter((l) => l.named);
      const drawn = lines.filter((l) => !l.named);
      for (const a of drawn) {
        for (const n of named) {
          const name = n.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          if (n.label.length >= 3 && new RegExp(`\\b${name}\\b`, "i").test(a.words))
            found.push(`${a.at}: ${a.shown} counts ${n.label}, which ${n.shown} counts too`);
        }
        if (a.many && named.length > 0)
          found.push(
            `${a.at}: ${a.shown} adds up ${a.many[0]}, beside ${named.length} of them by name`,
          );
      }
      for (const [i, a] of drawn.entries())
        for (const c of drawn.slice(i + 1))
          if (
            a.many &&
            c.many &&
            nounOf(a.many[1]!) === nounOf(c.many[1]!) &&
            !REST.test(a.words) &&
            !REST.test(c.words)
          )
            found.push(
              `${a.at}: ${a.shown} (${a.many[0]}) and ${c.shown} (${c.many[0]}) count the same ${nounOf(a.many[1]!)}`,
            );
    }
  }
  return found;
}

// Class 7 in the dock (debug 2, sweep 8, 11-19; debug 3, 11-21): the dock says one thing once.
// After a refresh it had "Note Netflix's Standard with ads plan" beside "Review your Netflix
// subscription.", posted the moment the sync found it (#2153); on demo's Nov 28, "Drop an
// overlapping subscription", which drops Spotify, beside "Review your Spotify subscription". A card
// Jane posted about a merchant is never beside another, a pick or a post, that asks the same
// matter about that merchant (src/lib/jane-agent/same-matter.ts). Read as drawn (./snapshot.ts):
// one card a headline, so a post repeated word for word shows once; and one card a family of keys,
// so a post with new figures isn't another card (debug 3, 11-22: nine cash plans).
export function dockDoubles(flat: Flat): string[] {
  const cards: { at: string; about: string; headline: string; merchants: string[] }[] = [];
  for (let i = 0; typeof flat[`dock.${i}.headline`] === "string"; i += 1) {
    const merchants: string[] = [];
    for (let k = 0; typeof flat[`dock.${i}.merchants.${k}`] === "string"; k += 1)
      merchants.push(flat[`dock.${i}.merchants.${k}`] as string);
    const about = flat[`dock.${i}.about`];
    if (typeof about === "string")
      cards.push({
        at: `dock.${i}`,
        about,
        headline: flat[`dock.${i}.headline`] as string,
        merchants,
      });
  }
  const matter = (about: string) => matterOf(about.split(":")[1] ?? about);
  const posted = (about: string) => about.startsWith("finding:");
  const sameMatter = cards.flatMap((card, j) =>
    cards.slice(0, j).flatMap((other) => {
      if (!posted(card.about) && !posted(other.about)) return [];
      if (matter(card.about) !== matter(other.about)) return [];
      const shared = card.merchants.find((m) => other.merchants.some((o) => sameMerchant(m, o)));
      return shared
        ? [
            `${card.at}: "${card.headline.slice(0, 80)}" asks what ${other.at} "${other.headline.slice(0, 80)}" asks, about ${shared}`,
          ]
        : [];
    }),
  );
  // One family of keys, two cards: one thing said twice with different figures (./snapshot.ts
  // keyFamily).
  const families: { at: string; family: string; headline: string }[] = [];
  for (let i = 0; typeof flat[`dock.${i}.headline`] === "string"; i += 1) {
    const family = flat[`dock.${i}.family`];
    if (typeof family === "string")
      families.push({ at: `dock.${i}`, family, headline: flat[`dock.${i}.headline`] as string });
  }
  const sameKey = families.flatMap((card, j) => {
    const other = families.slice(0, j).find((o) => o.family === card.family);
    return other
      ? [
          `${card.at}: "${card.headline.slice(0, 80)}" is ${other.at} "${other.headline.slice(0, 80)}" again (${card.family})`,
        ]
      : [];
  });
  return [...sameMatter, ...sameKey];
}

// Class 4 for a fund's yearly cost (debug 3, 11-20): a ratio shown beside a fund's name or ticker
// is the one in Jane's fund table (src/config/funds.ts), to the digit the table holds. Fidelity 500
// Index read "0.01%" in the chat beside the walkers' "0.015%", Fidelity's own figure (walk notes,
// 11-18): two decimals rounded away the half basis point.
export function fundRatios(flat: Flat): string[] {
  const funds = Object.keys(flat)
    .filter((k) => /^funds\.\d+\.ticker$/.test(k))
    .map((k) => {
      const at = k.replace(/ticker$/, "");
      return {
        ticker: String(flat[k]),
        name: String(flat[`${at}name`]),
        ratio: String(flat[`${at}ratio`]),
      };
    });
  const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return shownTexts(flat).flatMap(([path, text]) =>
    funds.flatMap(({ ticker, name, ratio }) =>
      [
        ...text.matchAll(
          new RegExp(
            `(?:${escape(name)}|\\b${escape(ticker)}\\b)(?:(?!\\. )[^%;\\n]){0,60}?(\\d+(?:\\.\\d+)?%)`,
            "gi",
          ),
        ),
      ]
        .filter((m) => m[1] !== ratio)
        .map((m) => `${path}: "${m[0].slice(0, 100)}", ${ticker} costs ${ratio} a year`),
    ),
  );
}

// Class 10 (debug 2, sweep 12; the manager, 11-20): a bill that reads as an insurance premium has a
// policy row: found from the payments, the person's own, or one they said isn't insurance (a removed
// row keeps its merchant). Bills listed "Progressive Insurance $154.99" while Insurance said car
// cover was "Not on file" on 2 of 4 links of one sandbox person. The snapshot's insurance.premiums
// are the insurers the stored rows show (policiesFromStreams), insurance.onFile the rows' merchants.
export function premiumsOnFile(flat: Flat): string[] {
  const listed = (key: string) =>
    Object.entries(flat)
      .filter(([path]) => new RegExp(`^insurance\\.${key}\\.\\d+$`).test(path))
      .map(([, value]) => String(value));
  const onFile = new Set(listed("onFile"));
  return listed("premiums")
    .filter((merchant) => !onFile.has(merchant))
    .map((merchant) => `insurance.premiums: "${merchant}" is paid as insurance with no policy row`);
}

// Class 4 for pay off any schedule (debug 2, sweep 13; the manager, 11-21): Home's "Not counted: your
// pay, which has no set schedule yet, about this a month" is the profile's month, the one the chat and
// the tax cards read. Two paychecks read $1,377 on Home and $1,351.82 on the profile the day after.
// Only where every deposit is pay (income.payOnly): a freelancer's or a shop's uneven income is read
// over Home's 90 days and the profile's year apart, a gap of its own (sweep 13's report).
export function unscheduledMonth(flat: Flat): string[] {
  if (flat["income.payOnly"] !== true) return [];
  const home = flat["home.summary.safeToSpend.unevenPayMonthlyCents"];
  const month = flat["profile.facts.monthly_income.value"];
  if (typeof home !== "number" || typeof month !== "number" || home === month) return [];
  return [`home's uneven pay ${home} a month, the profile's month ${month}`];
}

// Class 11 (debug 2, sweep 16; the manager, 11-22): a card with a figure opens a page that shows
// that figure and how it was worked out. The bank-fees card's "See the fees" opened Where your money
// goes, which lists categories, not the 7 fees ($139.00) it counted. Each suggestion's headline
// figure is held to what the snapshot has of the page its link opens:
// - the fee list (/transactions?fees=1): as many rows as the card counts, adding up to its total;
// - an area page's item (/money, /taxes, /investments, /insurance, /loans with ?focus=<item>): the
//   item's figure, line or detail;
// - Subscriptions: its cheaper plans' sum (cardPages.plansYearlyCents);
// - the cushion's goal page (/goals?draft=emergency_fund): its line's figure (cardPages.cushionShortCents).
// Not checked here, because the snapshot doesn't hold the page: a finding's report (/report/<id>,
// which says the finding's own title), an outside site (a bank's or a program's page), and a page
// with no figure of the card's to look for (an insurance add form, /plan, Settings). The walk's
// dockcheck.js opens every card's links and looks for each figure on the page itself. The set-up
// cards ("I could set a $X monthly budget") aren't suggestions: their form says the card's own words
// (src/lib/jane-agent/sources/setup.ts describe).
const AREA_OF_PATH: Record<string, string> = {
  "/money": "money",
  "/taxes": "taxes",
  "/investments": "investing",
  "/insurance": "insurance",
  "/loans": "loans",
};
// Each dollar figure in a text, with how far off it may be as shown: "$14k" is $13,500 to $14,499,
// "$1.6k" $1,550 to $1,649, "$111" within a dollar of rounding.
const figuresIn = (text: string) =>
  [...text.replace(/,/g, "").matchAll(/\$(\d+(?:\.\d+)?)([km])?/g)].map((m) => {
    const places = m[1]!.split(".")[1]?.length ?? 0;
    const scale = m[2] === "m" ? 1e6 : m[2] === "k" ? 1e3 : 1;
    return { value: Number(m[1]) * scale, off: m[2] ? scale / 10 ** places / 2 : 1 };
  });
const near = (figure: number, shown: readonly { value: number; off: number }[]) =>
  shown.some((f) => Math.abs(f.value - figure) <= f.off);
// Cards found holding a figure their page doesn't show, listed for the manager (debug 2, 11-22),
// each out of this list once its page says it.
// None left (debug 3, 11-22: Giving and Family say the charity receipts' and the childcare FSA's
// cards, figure and working, while they're offered).
const PAGE_GAPS: Record<string, string> = {};

export function cardOpensItsFigure(flat: Flat): string[] {
  return [...suggestionPages(flat), ...policyPages(flat)];
}

// A found policy's card ("I found your car insurance from your payments: GEICO, $112.40 a month")
// opens its item on Insurance (?focus=policies:<id>), which says the same premium (debug 2, 11-22:
// the page said "$1.3k/yr" and not $112.40).
function policyPages(flat: Flat): string[] {
  return Object.entries(flat).flatMap(([path, id]) => {
    const card = /^dock\.(\d+)\.policyId$/.exec(path)?.[1];
    if (!card || typeof id !== "string") return [];
    const said = figuresIn(String(flat[`dock.${card}.headline`] ?? ""));
    const shown = Object.entries(flat)
      .filter(([p]) => p.startsWith("trees.insurance.") && p.includes(`policies:${id}`))
      .flatMap(([, v]) => figuresIn(String(v)));
    return said
      .filter((f) => !near(f.value, shown))
      .map((f) => `dock.${card}: the card says $${f.value}; its Insurance item doesn't`);
  });
}

function suggestionPages(flat: Flat): string[] {
  return Object.entries(flat).flatMap(([path, value]) => {
    const id = /^suggestions\.(.+)\.action\.href$/.exec(path)?.[1];
    if (!id) return [];
    const href = String(value);
    const said = /You paid (\$[\d,]+\.\d{2}) in (\d+) bank fees?\b/.exec(
      String(flat[`suggestions.${id}.short`] ?? ""),
    );
    if (said) {
      if (href !== FEE_LIST_PATH)
        return [`${path}: "${href}" doesn't list the fees the card counts`];
      const rows = flat["feeList.rows"];
      const sum = flat["feeList.sumCents"];
      if (!(rows === Number(said[2]) && typeof sum === "number" && formatCents(sum) === said[1]))
        return [
          `${path}: the card says ${said[2]} fees, ${said[1]}; the page lists ${String(rows)}, ${typeof sum === "number" ? formatCents(sum) : "nothing"}`,
        ];
      // And its headline, a year of them: what was paid, or the year the page says beside it.
      const [year] = figuresIn(String(flat[`suggestions.${id}.headline`] ?? ""));
      const yearShown = flat["feeList.yearShownCents"];
      const onPage = [sum, ...(typeof yearShown === "number" ? [yearShown] : [])];
      return !year ||
        near(
          year.value,
          onPage.map((c) => ({ value: c / 100, off: 1 })),
        )
        ? []
        : [
            `${path}: the card's headline says $${year.value}; the page says ${onPage.map((c) => formatCents(c)).join(" and ")}`,
          ];
    }
    const [said1] = figuresIn(String(flat[`suggestions.${id}.headline`] ?? ""));
    if (said1 === undefined || PAGE_GAPS[id]) return [];
    const figure = said1.value;
    const [page, query = ""] = href.split("?");
    const focus = new URLSearchParams(query).get("focus");
    const area = AREA_OF_PATH[page ?? ""];
    let shown: { value: number; off: number }[] | null = null;
    if (area && focus) {
      const item = Object.entries(flat).filter(
        ([p]) =>
          p.startsWith(`trees.${area}.`) &&
          (p.includes(`.items.${focus}.`) || p === `trees.${area}.summaries.${focus}`),
      );
      shown = item.flatMap(([, v]) => figuresIn(String(v)));
    } else if (page === "/subscriptions" && /cheaper_tier$/.test(id)) {
      const cents = flat["cardPages.plansYearlyCents"];
      shown = typeof cents === "number" ? [{ value: cents / 100, off: 1 }] : [];
    } else if (href === "/goals?draft=emergency_fund") {
      const cents = flat["cardPages.cushionShortCents"];
      shown = typeof cents === "number" ? [{ value: cents / 100, off: 1 }] : [];
    }
    if (shown === null || near(figure, shown)) return [];
    return [
      `${path}: the card says $${figure}; "${href}" shows ${shown.length ? shown.map((f) => `$${Math.round(f.value)}`).join(", ") : "no figure"}`,
    ];
  });
}

// The findings gates (gate 2, page agreement): a subscription, price-rise, bill or covered-plan card
// names a row of the Subscriptions and regular bills page, the one source of truth for "this charge
// recurs" (founder 11-28: two coffees a year apart as a trial; 11-30: a MasterClass trial card with
// MasterClass not on the page). The card's key is the page row's key.
export function cardsNamePageRows(flat: Flat): string[] {
  const rows = new Set(
    Object.entries(flat)
      .filter(([k]) => k.startsWith("gates.pageRows.") && !k.endsWith(".length"))
      .map(([, v]) => String(v)),
  );
  return Object.entries(flat)
    .filter(([k]) => k.startsWith("gates.cardRows.") && !k.endsWith(".length"))
    .flatMap(([k, v]) => {
      const [type, row] = String(v).split("|");
      return rows.has(row ?? "")
        ? []
        : [`${k}: a ${type} card names ${row}, which the page does not list`];
    });
}
