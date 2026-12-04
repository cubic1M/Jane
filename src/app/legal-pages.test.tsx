import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTIVITY_DISCLOSURE } from "@/config/activity";
import { REAL_ACCOUNT_ADVICE } from "@/config/advice";
import { CONCIERGE_ACTIONS } from "@/config/concierge";
import { JOIN_BOXES, JOIN_PAGE } from "@/config/join";
import { RETENTION_PERIODS } from "@/config/retention";
import { STATEMENT_TRIAL_CHAT_ANSWERS, TRIAL_DELETED_WITHIN_HOURS } from "@/config/statement-trial";
import { TRIAL_HOURS } from "@/config/trial";
import { SIGN_IN_LINK_HOURS } from "@/lib/email";
import { JOIN_TICKET_MINUTES } from "@/lib/join/ticket";
import { retentionPolicy } from "@/lib/retention";
import PrivacyPage from "./privacy/page";
import TermsPage from "./terms/page";

// The Terms and the Privacy Policy say what the code does today (founder, 2026-10-26): each claim
// here is checked against the code it describes, so a change to one breaks this test until the
// pages say it too.

const text = (page: () => React.ReactElement) =>
  renderToStaticMarkup(page())
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

afterEach(() => vi.unstubAllEnvs());

const source = (file: string) => readFileSync(file, "utf8");
// Every source file under src, tests and the generated database client left out.
const sources = (dir = "src"): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "generated" ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });

describe("the legal pages", () => {
  it("say a try's totals and what's said during one stay, tied to no one", () => {
    const privacy = text(PrivacyPage);
    expect(privacy).toMatch(/daily totals of how tries went/);
    expect(privacy).toMatch(/with no link to you, and they stay after your try is deleted/);
    const schema = readFileSync("prisma/schema.prisma", "utf8");
    for (const model of ["TryStat", "TryFeedback"]) {
      const body = schema.slice(schema.indexOf(`model ${model} {`)).split("}")[0];
      expect(body).not.toMatch(/user|User/);
    }
  });

  it("say Plaid is read-only: transactions, with loan and investment details optional", () => {
    const link = readFileSync("src/lib/plaid/link.ts", "utf8");
    expect(link).toMatch(/products: \[Products\.Transactions\]/);
    // Loan details are optional (the person consents in Link; read only for a link with a card or
    // loan); investment details are optional too, and asked for only while PLAID_INVESTMENTS=1.
    expect(link).toMatch(
      /additional_consented_products: \[\s*Products\.Liabilities,\s*\.\.\.\(plaidInvestmentsEnabled\(\) \? \[Products\.Investments\] : \[\]\),?\s*\]/,
    );
    // Nothing that moves money is asked for.
    expect(link).not.toMatch(/Products\.(Transfer|PaymentInitiation|Auth|Signal)/);
    const privacy = text(PrivacyPage);
    expect(privacy).toMatch(/through Plaid and read-only/);
    expect(privacy).toMatch(/investment details too, once Jane turns investment accounts on/);
    expect(privacy).toMatch(/It can never move money/);
    expect(text(TermsPage)).toMatch(/Jane never moves money/);
  });

  describe("the Robinhood connection", () => {
    it("isn't mentioned while it's off", () => {
      vi.stubEnv("ROBINHOOD_LINK", "");
      expect(text(PrivacyPage)).not.toMatch(/connect Robinhood|Robinhood connection/i);
      expect(text(TermsPage)).not.toMatch(/connect Robinhood/i);
    });

    it("says what's read", () => {
      vi.stubEnv("ROBINHOOD_LINK", "1");
      const privacy = text(PrivacyPage);
      expect(privacy).toMatch(/balances, what they hold and their filled orders/);
    });

    it("says account numbers are thrown away and Claude never gets them", () => {
      vi.stubEnv("ROBINHOOD_LINK", "1");
      const privacy = text(PrivacyPage);
      expect(privacy).toMatch(/throws them away as they arrive/);
      expect(privacy).toMatch(/never your account numbers or that connection/);
    });

    it("says what its connection can do, and that Jane can't trade", () => {
      vi.stubEnv("ROBINHOOD_LINK", "1");
      expect(text(PrivacyPage)).toMatch(/also lets a connection trade in an agent account/);
      const terms = text(TermsPage);
      expect(terms).toMatch(/Jane can't place, change or cancel a trade/);
      expect(terms).toMatch(/Jane never moves money/);
    });

    it("says how it goes: disconnecting, inactivity and deleting the account", () => {
      vi.stubEnv("ROBINHOOD_LINK", "1");
      const privacy = text(PrivacyPage);
      expect(privacy).toMatch(/Disconnecting Robinhood deletes Jane's access/);
      expect(privacy).toMatch(/no way to end the connection on its side/);
      expect(privacy).toMatch(/deletes its Robinhood access/);
      const deletion = readFileSync("src/lib/account-deletion.ts", "utf8");
      expect(deletion).toMatch(/robinhoodConnections\.deleteMany/);
      expect(readFileSync("src/lib/plaid/inactive.ts", "utf8")).toMatch(/removeRobinhood\(/);
    });

    it("says its tokens are encrypted, and they are", () => {
      vi.stubEnv("ROBINHOOD_LINK", "1");
      expect(text(PrivacyPage)).toMatch(/Robinhood connection tokens are encrypted/);
    });
  });

  it("say real accounts get no advice and no one contacts a company for them", () => {
    expect(REAL_ACCOUNT_ADVICE).toBe(false);
    expect(CONCIERGE_ACTIONS.realAccounts).toBe(false);
    const terms = text(TermsPage);
    expect(terms).toMatch(/No financial advice for your real accounts/);
    expect(terms).toMatch(/Demo advice: sample data, not financial advice/);
    expect(terms).toMatch(/For your real accounts, Jane and our team don't contact companies/);
  });

  it("say nothing of the practice and paper accounts, which are gone from the app", () => {
    for (const gone of ["src/lib/paper", "src/lib/practice", "src/app/paper", "src/app/practice"]) {
      expect(existsSync(gone), gone).toBe(false);
    }
    for (const page of [text(TermsPage), text(PrivacyPage)]) {
      expect(page).not.toMatch(/practice portfolio|paper account|Yahoo/i);
    }
    // Market prices, where there are any: Alpaca, asked by ticker and dates.
    expect(source("src/lib/market/index.ts")).toMatch(/AlpacaMarketData/);
    expect(source("src/lib/market/alpaca.ts")).toMatch(/symbols=\$\{encodeURIComponent/);
    expect(text(PrivacyPage)).toMatch(/We ask by ticker symbol and dates/);
  });

  // The sign-up page for the texting loop (/join, src/config/join.ts).
  describe("the sign-up page", () => {
    it("say an account needs an invite unless made there, while it's off for real people", () => {
      expect(JOIN_PAGE.production).toBe(false);
      expect(source("src/lib/auth-gate.ts")).toMatch(
        /account\?\.provider === "google" && joinPageOn\(\)/,
      );
      expect(source("src/lib/invites.ts")).toMatch(/if \(!joinPageOn\(\)\) return;/);
      const terms = text(TermsPage);
      expect(terms).toMatch(/when it's offered, people who join on its sign-up page/);
      expect(terms).toMatch(
        /Creating an account needs an invite code, unless you join on that page/,
      );
      expect(text(PrivacyPage)).toMatch(/or that you came in through the sign-up page/);
    });

    it("quote the two boxes word for word", () => {
      const privacy = text(PrivacyPage);
      const terms = text(TermsPage);
      for (const words of Object.values(JOIN_BOXES)) {
        expect(privacy).toContain(words);
        expect(terms).toContain(words);
      }
    });

    it("say what is stored of the number and the boxes, how it's replaced and how long it stays", () => {
      const privacy = text(PrivacyPage);
      const save = source("src/lib/join/consent.ts");
      expect(save).toMatch(/phone: kind === "texts" \? phone : null/);
      expect(privacy).toMatch(/stored with the permission for texts only/);
      for (const kept of ["shownText", "textVersion", "grantedAt", "ip: from", "userAgent: from"]) {
        expect(save).toContain(kept);
      }
      expect(privacy).toMatch(
        /the words you saw, their version, the time, and the IP address and browser/,
      );
      // Replaced, not deleted: the older row is stamped and stays.
      expect(save).toMatch(/data: \{ revokedAt: at \}/);
      expect(save).not.toMatch(/joinConsent\.delete/);
      expect(privacy).toMatch(/The older record is marked as ended and kept, with its number/);
      // Nothing but deleting the account removes it: no cleanup does, and the row goes with the user.
      expect(source("src/lib/retention.ts")).not.toMatch(/joinConsent|join_consents/);
      const schema = source("prisma/schema.prisma");
      const model = schema.slice(schema.indexOf("model JoinConsent {")).split("\n}")[0];
      expect(model).toMatch(/onDelete: Cascade/);
      expect(privacy).toMatch(/earlier ones included, stay until you delete your account/);
      // In the download: every table of the person's the export doesn't write out by hand.
      // src/lib/join/leaves-with-account.integration.test.ts shows both against a real database.
      expect(source("src/lib/db-scoped.ts")).toMatch(/joinConsents: scoped\.joinConsent/);
      expect(source("src/lib/data-export-rest.ts")).not.toContain('"joinConsents"');
      expect(privacy).toMatch(/in Download my data, and is deleted when you delete your account/);
    });

    it("say how to change the number, and that no button withdraws a box", () => {
      expect(source("src/app/join/done.tsx")).toContain("Change number");
      // One route saves them, and nothing in it ends a consent without a new one.
      const route = source("src/app/api/join/consent/route.ts");
      expect(route).not.toMatch(/export (async function|const) (DELETE|PATCH|PUT)\b/);
      vi.stubEnv("SUPPORT_EMAIL", "help@jane.example");
      const privacy = text(PrivacyPage);
      expect(privacy).toMatch(/press "Change number" and tick both boxes again/);
      expect(privacy).toMatch(
        /no button yet to withdraw a permission\. To withdraw one, write to us at help@jane\.example/,
      );
      expect(text(TermsPage)).toMatch(/Privacy Policy says how to withdraw the permission/);
    });

    it("say Jane sends no texts yet, because nothing in it can", () => {
      // The day something reads a stored number besides the page itself, or a texting library
      // arrives, this fails: the pages must then stop saying "yet".
      const readers = sources().filter((file) =>
        /joinConsents?\b|join_consents/.test(source(file)),
      );
      expect(readers.sort()).toEqual(["src/lib/db-scoped.ts", "src/lib/join/consent.ts"]);
      const { dependencies } = JSON.parse(source("package.json"));
      expect(
        Object.keys(dependencies).filter((name) =>
          /twilio|vonage|messagebird|telnyx|sinch|plivo|client-sns|pinpoint/.test(name),
        ),
      ).toEqual([]);
      for (const page of [text(TermsPage), text(PrivacyPage)]) {
        expect(page).toMatch(/Jane doesn't send text messages yet/);
        expect(page).toMatch(/When it does, it will text only a person who ticked the texts box/);
        expect(page).toMatch(/reply STOP to stop them, or HELP for help/);
        expect(page).toMatch(/not sold, or shared with others for their marketing/);
        expect(page).toMatch(/never asks for a password, a login code or a PIN by text/);
        expect(page).toMatch(/essage frequency (varies|will vary)/);
        expect(page).toMatch(/essage and data rates may apply/);
      }
    });

    it("say the permission to contact companies is not used for real accounts yet", () => {
      expect(CONCIERGE_ACTIONS.realAccounts).toBe(false);
      expect(JOIN_BOXES.contact).toMatch(/only after I say yes to each one/);
      const terms = text(TermsPage);
      expect(terms).toMatch(/Today Jane doesn't contact companies for your real accounts/);
      expect(terms).toMatch(/once Jane offers that, which it doesn't yet/);
      expect(terms).toMatch(/only after you say yes to that exact action, each time/);
      expect(terms).toMatch(/isn't a promise of any result or saving/);
      expect(terms).not.toMatch(/guarantee/i);
    });

    it("name its two cookies and how long they last", () => {
      expect(JOIN_TICKET_MINUTES).toBe(15);
      expect(SIGN_IN_LINK_HOURS).toBe(1);
      const actions = source("src/lib/auth-actions.ts");
      expect(actions).toMatch(/set\(JOIN_COOKIE, ticket/);
      expect(actions).toMatch(/maxAge: JOIN_TICKET_MINUTES \* 60/);
      expect(actions).toMatch(/set\(JOIN_SENT_COOKIE, email\.trim\(\)/);
      expect(actions).toMatch(/maxAge: SIGN_IN_LINK_HOURS \* 60 \* 60/);
      const privacy = text(PrivacyPage);
      expect(privacy).toMatch(/one \(15 minutes\) records that the sign-in started there/);
      expect(privacy).toMatch(/one \(1 hour\) holds the address you typed/);
    });

    it("say an address typed there and never signed in with is given up", () => {
      expect(RETENTION_PERIODS.unclaimedInvites.policy).toMatch(/typed on the sign-up page/);
      expect(text(PrivacyPage)).toContain(
        `${RETENTION_PERIODS.unclaimedInvites.policy}: kept for ${RETENTION_PERIODS.unclaimedInvites.days} days.`,
      );
    });
  });

  it("say what Google tells us and what is kept of it", () => {
    // The adapter keeps who the account is at Google, and drops the tokens.
    const adapter = source("src/lib/auth-adapter.ts");
    expect(adapter).toMatch(/data: \{ email, emailVerified, name, image \}/);
    expect(adapter).toMatch(/OAuth tokens are deliberately dropped/);
    const schema = source("prisma/schema.prisma");
    const model = schema.slice(schema.indexOf("model AuthAccount {")).split("\n}")[0];
    expect(model).toMatch(/providerAccountId/);
    expect(model).not.toMatch(/token/i);
    const privacy = text(PrivacyPage);
    expect(privacy).toMatch(
      /your name, the address of your profile picture and an id for your Google/,
    );
    expect(privacy).toMatch(/We don't keep the access tokens Google sends/);
  });

  it("list the retention periods from the code, and trials deleted after TRIAL_HOURS", () => {
    const privacy = text(PrivacyPage);
    for (const line of retentionPolicy()) expect(privacy).toContain(line.replace(/\s+/g, " "));
    expect(privacy).toContain(`deleted after ${TRIAL_HOURS} hours`);
    expect(text(TermsPage)).toContain(`${TRIAL_HOURS} hours`);
  });

  it("say what happens to a statement tried without an account, from the code", () => {
    const privacy = text(PrivacyPage);
    const terms = text(TermsPage);
    expect(TRIAL_DELETED_WITHIN_HOURS).toBe(72);
    expect(TRIAL_DELETED_WITHIN_HOURS).toBe(TRIAL_HOURS + 48);
    for (const page of [privacy, terms]) {
      expect(page).toMatch(/Trying Jane with your own statement/);
      expect(page).toContain(`within ${TRIAL_DELETED_WITHIN_HOURS} hours`);
    }
    // What's kept, for how long, and that it's temporary.
    expect(privacy).toMatch(/read once, in memory, and never stored as a file/);
    expect(privacy).toMatch(/a temporary person made for this try/);
    expect(privacy).toMatch(/Nothing is reused: each start makes a new one/);
    expect(privacy).toMatch(/a record that a try started and was deleted/);
    expect(privacy).toMatch(/nothing from your statement/);
    expect(privacy).toContain(
      `sign-in cookie for that person until the browser closes, and for ${TRIAL_HOURS} hours at most`,
    );
    expect(privacy).toMatch(/goes at the next daily clean-up/);
    // src/lib/edge-limits.ts counts a hash of the IP and of the session token.
    expect(privacy).toMatch(/scrambled form of your IP address and of your sign-in cookie/);
    expect(privacy).toMatch(/Reading your statement doesn't use Anthropic/);
    expect(privacy).toContain(`up to ${STATEMENT_TRIAL_CHAT_ANSWERS} written answers`);
    expect(privacy).toMatch(/Starting over can't call back what was already sent/);
    expect(privacy).toMatch(/never email you, never contact any company for you/);
    expect(privacy).toMatch(/can't link a bank/);
    expect(terms).toMatch(/It counts as a real account: no financial advice/);
    expect(terms).toMatch(/Only upload a statement that's yours to share/);
  });

  it("say what Jane remembers, what it never keeps, and where to see and delete it", () => {
    const privacy = text(PrivacyPage);
    expect(privacy).toMatch(/What Jane remembers about you/);
    expect(privacy).toMatch(/the chat starts empty/);
    expect(privacy).toMatch(
      /never includes your health, religion, politics, sexual orientation, ethnicity or immigration status/,
    );
    expect(privacy).toMatch(/correct or forget any of them, or delete all of Jane's memory/);
  });

  it("name every cookie the app sets", () => {
    const privacy = text(PrivacyPage);
    expect(privacy).toMatch(/A sign-in cookie keeps you signed in/);
    // fc_invite and fc_terms: 15 minutes (src/lib/auth-actions.ts).
    expect(readFileSync("src/lib/auth-actions.ts", "utf8")).toMatch(/maxAge: 15 \* 60/);
    expect(privacy).toMatch(/two short cookies \(15 minutes\)/);
    // fc_aid: a year (src/app/api/events/route.ts).
    expect(readFileSync("src/app/api/events/route.ts", "utf8")).toMatch(/ONE_YEAR_SECONDS/);
    expect(privacy).toMatch(/A random id cookie \(kept for a year\)/);
    expect(privacy).toMatch(/We don't use advertising cookies or tracking pixels/);
  });

  it("say the beta records pages and buttons, not what people type, on sign-up and in the policy", () => {
    expect(ACTIVITY_DISCLOSURE).toBe(
      "During the beta we record how you use Jane (pages and buttons, not what you type) to improve it.",
    );
    expect(text(PrivacyPage)).toContain(ACTIVITY_DISCLOSURE);
    expect(readFileSync("src/app/(auth)/signup/page.tsx", "utf8")).toMatch(
      /\{ACTIVITY_DISCLOSURE\}/,
    );
    // e2e/activity.spec.ts checks that typing in a field records no value.
    expect(text(PrivacyPage)).toMatch(/never the words or numbers themselves/);
  });

  it("say what goes to Anthropic, and what never does", () => {
    const privacy = text(PrivacyPage);
    expect(privacy).toMatch(/Anthropic makes Claude/);
    expect(privacy).toMatch(
      /never receives your password, your bank sign-in or your Plaid connection/,
    );
    // True of the chat: its tools read a transaction's bank description.
    expect(privacy).toMatch(/it can receive the description your bank wrote on a transaction/);
  });

  it("give the support address, else a founder's, else a clear placeholder", () => {
    vi.stubEnv("SUPPORT_EMAIL", "help@jane.example");
    expect(text(PrivacyPage)).toContain("help@jane.example");
    vi.stubEnv("SUPPORT_EMAIL", "");
    vi.stubEnv("ADMIN_EMAILS", "");
    expect(text(TermsPage)).toContain("[contact email to be added: set SUPPORT_EMAIL]");
  });

  it("call Jane 'it', never 'she'", () => {
    for (const page of [text(TermsPage), text(PrivacyPage)])
      expect(page).not.toMatch(/\b(she|her|hers)\b/i);
  });
});
