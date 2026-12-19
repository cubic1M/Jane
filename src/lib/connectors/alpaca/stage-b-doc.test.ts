import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALPACA, ALPACA_ADAPTERS } from "@/config/connectors";
import { misstatesDepositInsurance } from "@/lib/guardrails";
import { SWEEP_NAME } from "./sweep";

// docs/stage-b.md matches the code (spec step 302): it keeps the Stage A rule and section 1's
// decisions for the founders and counsel, records beside them the founders' decision of
// 2026-12-18 on opening sandbox accounts for test identities only, names the seams that are on
// main and none that lean cuts 3, 4 and 5 removed, and says what the sandbox adapters keep and
// reach. Wrapped by hand at 100 characters.

const DOC = "docs/stage-b.md";
const doc = readFileSync(DOC, "utf8");
// The text with its line breaks undone, for sentences that wrap.
const flat = doc.replaceAll(/\s+/g, " ");
// Section 1 is kept as the record of what was decided first, and names constants and files that
// lean cuts 3, 4 and 5 removed (it says so); from section 2 on, the doc describes the code.
const fromSection2 = doc.slice(doc.indexOf("## 2. "));

describe("docs/stage-b.md", () => {
  it("keeps the Stage A rule and section 1's decisions", () => {
    expect(flat).toContain("Jane never creates an account (Stage A rule).");
    expect(doc).toContain("## 1. Decisions that come first (founder and counsel)");
    expect(flat).toContain(
      "**The partner, and who is the adviser of record.** Jane recommends and the partner executes " +
        "(a broker-dealer), or the partner is the RIA and Jane is its interface.",
    );
    expect(flat).toContain(
      "**`REAL_ACCOUNT_ADVICE`** (`src/config/advice.ts`) is revisited with counsel.",
    );
    expect(flat).toContain(
      '**CLAUDE.md\'s "no money movement, no investing" rule** changes in the same PR',
    );
  });

  it("records the founders' decision of 2026-12-18 beside them", () => {
    expect(flat).toContain(
      "**Opening accounts (founders, 2026-12-18).** Beside the Stage A rule (section 3): Jane opens " +
        "accounts in Alpaca's sandbox for test identities only",
    );
    expect(flat).toContain(
      "Opening a real person's account is the founders' and counsel's call (step 304).",
    );
    expect(flat).toContain("Until then the Stage A rule stands for every real person.");
  });

  it("names the seams on main, and nothing lean cuts 3, 4 and 5 removed as if it were there", () => {
    for (const said of [
      "**Orders: `BrokeragePartner`** (`src/lib/brokerage/partner.ts`). `brokeragePartner()` returns `simulatedBrokerage`",
      "**Money: `MoneyMovementPartner`** (`src/lib/money-movement/partner.ts`, step 144).",
      "`moneyPartnerFor` never returns Alpaca's rail",
    ]) {
      expect(flat).toContain(said);
    }
    expect(doc).not.toMatch(/\bPaperBroker\b|\bpracticeBroker\b|\bplanTrades\b|\bPartnerBroker\b/);
    expect(fromSection2).not.toMatch(/practice-scan|market-history|practice\/broker/);
  });

  it("names only paths that are there, from section 2 on", () => {
    expect(fromSection2.length).toBeGreaterThan(1000);
    const paths = [...fromSection2.matchAll(/`((?:src|docs)\/[\w./-]+?)\/?`/g)].map(
      (match) => match[1]!,
    );
    expect(paths.length).toBeGreaterThan(10);
    for (const path of paths) expect(existsSync(path), path).toBe(true);
    const route = doc.match(/`(\/api\/cron\/alpaca-events)`/)?.[1];
    expect(route).toBe("/api/cron/alpaca-events");
    expect(existsSync(`src/app${route}/route.ts`)).toBe(true);
  });

  it("says what the sandbox adapters are, keep and reach, as the code has it", () => {
    for (const id of Object.values(ALPACA_ADAPTERS)) expect(doc).toContain(`\`${id}\``);
    for (const name of [ALPACA.keyEnv, ALPACA.secretEnv]) {
      expect(doc).toContain(`\`${name}\``);
      expect(readFileSync(".env.example", "utf8")).toMatch(new RegExp(`^${name}=`, "m"));
    }
    expect(flat).toContain(
      "Alpaca's sandbox hosts are the only hosts (the Broker API's, and the auth host's for a " +
        "token); no production host is in the code.",
    );
    expect(flat).toContain("never a key, a tax id or a date of birth");
    expect(flat).toContain(
      "A move's own reference is a digest of Alpaca's id (of Jane's key, for an enrollment left " +
        "simulated), or Jane's own id for a buy, never Alpaca's id.",
    );
    // The sweep's tiers are read when it runs, inside the grant, never before the yes.
    expect(flat).toContain("The sweep reads Alpaca's tiers when it runs, inside the grant");
    // The cron the doc says isn't scheduled isn't.
    expect(flat).toContain(
      "it isn't in `vercel.json`'s schedule until the founders turn the core on",
    );
    expect(readFileSync("vercel.json", "utf8")).not.toContain("alpaca-events");
    // No host at all: the code holds the sandbox's, and the doc needs neither.
    expect(doc).not.toMatch(/alpaca\.markets/);
  });

  it("writes no FDIC, insurance or rate sentence, names the sweep one way, and never calls Jane a bank", () => {
    expect(misstatesDepositInsurance(doc)).toBe(false);
    expect(doc).toContain(SWEEP_NAME);
    // The two FDIC mentions: the program's name, and the rule that its sentences wait.
    const fdic = [...flat.matchAll(/[^.]*\bFDIC\b[^.]*\./g)].map((match) =>
      match[0].replace(/^[\s-]+/, ""),
    );
    expect(fdic).toHaveLength(3);
    expect(
      fdic.every((sentence) => sentence.includes(SWEEP_NAME) || sentence.startsWith("Every FDIC")),
    ).toBe(true);
    expect(doc).not.toMatch(/%|\bAPY\b|\$\s?\d{1,3}(?:,\d{3})+|\bmillion\b|account_rate_bps/);
    expect(doc).not.toMatch(/\bJane (?:is|as) an? (?:\w+ )?bank\b/i);
  });

  it("is wrapped at 100 characters", () => {
    const long = doc.split("\n").filter((line) => line.length > 100);
    expect(long).toEqual([]);
  });
});
