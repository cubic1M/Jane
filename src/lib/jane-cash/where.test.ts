import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { ACCESS_MAP } from "@/config/access-map";

// Where the Jane Cash waitlist is offered (spec step 298), read from the code: an idle-cash card
// (/report/[findingId]), its plan item and /report's box, through its own route. Not on Home, not
// in an email, and nothing in the chat (founders, 2026-12-18): no message, dock card, intent,
// answer, Claude tool or prompt line. The one chat-side part is the answer check, which only takes
// away (a sentence giving Jane Cash a rate, a figure or a date).

const posix = (path: string) => path.split(sep).join("/");

// Every file under a folder that isn't a test, nor the generated client.
const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return path.includes("generated") ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [posix(path)] : [];
  });
const SOURCE = sourceFiles("src");

// What a file imports, by module name.
const importsOf = (file: string): string[] =>
  [...readFileSync(file, "utf8").matchAll(/^import[^;]*?from "([^"]+)";/gm)].map(
    ([, from]) => from,
  );
const importersOf = (module: string) => SOURCE.filter((file) => importsOf(file).includes(module));

// The code without its comments: a comment may say why Jane Cash isn't there.
const code = (file: string) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => !/^\s*(?:\/\/|\/\*|\*|\{\/\*)/.test(line))
    .join("\n");
const JANE_CASH = /jane[ _-]?cash/i;
// The answer check, and the files that ask it (src/lib/jane-agent/jane-cash-claims.ts).
const ANSWER_CHECK = [
  "src/lib/jane-agent/jane-cash-claims.ts",
  "src/lib/jane-agent/figure-ledger.ts",
  "src/lib/jane-agent/claude.ts",
  "src/lib/jane-agent/checks/grade.ts",
  "src/lib/jane-agent/checks/bank.ts",
  "src/lib/jane-agent/checks/bank-jane-cash.ts",
];

describe("where the Jane Cash waitlist is offered", () => {
  it("the join is on the idle-cash card, its plan item and /report's box, and nowhere else", () => {
    expect(importersOf("@/components/jane-cash-join").sort()).toEqual([
      "src/app/plan/plan-item.tsx",
      "src/app/report/[findingId]/page.tsx",
      "src/app/report/page.tsx",
    ]);
  });

  // Where a join came from goes in its audit row and event, so each place says its own.
  it("each says where it is: the card, the plan item or the box", () => {
    const from = (file: string) =>
      code(file)
        .split("<JaneCashJoin ")
        .slice(1)
        .map((rest) => /^[^>]*?\bfrom="([^"]+)"/.exec(rest)?.[1]);
    expect(from("src/app/report/[findingId]/page.tsx")).toEqual(["card"]);
    expect(from("src/app/plan/plan-item.tsx")).toEqual(["plan"]);
    expect(from("src/app/report/page.tsx")).toEqual(["report"]);
  });

  it("its route is declared as for someone signed in", () => {
    expect(ACCESS_MAP["src/app/api/jane-cash/waitlist/route.ts"]).toBe("signed-in");
  });

  it("only those pages read the list, and only its route joins it", () => {
    expect(importersOf("@/lib/jane-cash/waitlist").sort()).toEqual([
      "src/app/api/jane-cash/waitlist/route.ts",
      "src/app/plan/page.tsx",
      "src/app/report/[findingId]/page.tsx",
      "src/app/report/page.tsx",
    ]);
    const joiners = SOURCE.filter((file) => /\bjoinJaneCashWaitlist\(/.test(code(file)));
    expect(joiners.sort()).toEqual([
      "src/app/api/jane-cash/waitlist/route.ts",
      "src/lib/jane-cash/waitlist.ts",
    ]);
  });

  // Not on Home and not in any email. Home's page draws its content from modules all over src, and
  // mail is sent from many files whose names don't say so, so this lists where Jane Cash may be
  // named, not where it may not: the code of no other file names it. A new file that does is added
  // here by hand, once it's neither Home's nor an email's.
  it("is named in these files' code and no others, so not on Home and not in any email", () => {
    for (const file of ["src/app/home/page.tsx", "src/lib/hub/view.ts", "src/lib/email.ts"]) {
      expect(SOURCE, file).toContain(file);
    }
    const naming = SOURCE.filter((file) => JANE_CASH.test(code(file)));
    expect(naming.sort()).toEqual(
      [
        // The join: its route, its button, its words, its writer and the three pages that show it.
        "src/app/api/jane-cash/waitlist/route.ts",
        "src/app/plan/page.tsx",
        "src/app/plan/plan-item.tsx",
        "src/app/report/[findingId]/page.tsx",
        "src/app/report/page.tsx",
        "src/components/jane-cash-join.tsx",
        "src/config/jane-cash.ts",
        "src/lib/jane-cash/waitlist.ts",
        // The table and the route, where every table and route is listed.
        "src/config/access-map.ts",
        "src/config/lineage.ts",
        "src/config/rate-limits.ts",
        "src/config/retention.ts",
        "src/lib/activity/describe.ts",
        "src/lib/audit.ts",
        "src/lib/db-scoped.ts",
        "src/lib/team-access.ts",
        // Gate 1's scoreboard on /admin/metrics (spec step 299) counts who joined: its rows, its SQL
        // and its words.
        "src/lib/gate-one.ts",
        "src/lib/gate-one-sql.ts",
        "src/lib/gate-one-words.ts",
        // The chat's answer check, which only takes away (below).
        ...ANSWER_CHECK,
      ].sort(),
    );
  });
});

// The chat: everything that draws its messages, dock and pop-ups, or answers in it.
const CHAT = [
  ...SOURCE.filter(
    (file) =>
      file.startsWith("src/app/chat/") ||
      file.startsWith("src/lib/jane-agent/") ||
      file.startsWith("src/lib/live/"),
  ),
  "src/lib/floating-cards.ts",
  "src/components/floating-cards.tsx",
];
describe("the chat and Jane Cash", () => {
  it("says and offers nothing of it: only the answer check names it", () => {
    for (const file of ANSWER_CHECK) expect(statSync(file).isFile(), file).toBe(true);
    const naming = CHAT.filter((file) => JANE_CASH.test(code(file)));
    expect(naming.sort()).toEqual([...ANSWER_CHECK].sort());
  });

  it("has no join, no words of the waitlist's and no reading of the list", () => {
    for (const file of CHAT) {
      expect(
        importsOf(file).filter((from) =>
          /^@\/(?:config\/jane-cash|lib\/jane-cash\/|components\/jane-cash-join)/.test(from),
        ),
        file,
      ).toEqual([]);
      expect(code(file), file).not.toMatch(/\bjane_cash\.join\b|\bjaneCashJoined\b/);
    }
  });

  // Claude is told nothing of Jane Cash: in the file that writes its prompt, Jane Cash is named
  // only in comments, and the answer check is called to find it (the cut's janeCashKept).
  it("has no prompt line about it", () => {
    const lines = readFileSync("src/lib/jane-agent/claude.ts", "utf8").split("\n");
    const naming = lines.filter((line) => /\bjane cash\b/i.test(line));
    expect(naming.length).toBeGreaterThan(0);
    for (const line of naming) expect(line).toMatch(/^\s*\/\//);
    expect(code("src/lib/jane-agent/claude.ts")).toMatch(/\bjaneCash(?:Claims|Kept)\(/);
  });
});
