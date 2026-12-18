import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The consent record (spec step 309, "The consent record"): connector_consents holds every
// permission on the account, told apart by kind, after one additive migration
// (20270611000000_connector_grants). The kinds live in code, not in a database check; an old row
// is an adapter's consent and never a grant; each new kind's own rule is held by a NOT VALID check;
// the record holds no token, key, identity data or waitlist; and its rows only ever gain revoked_at
// and a reason, and leave only with the person.

vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});
const locks = vi.hoisted(() => ({ core: { production: false, local: true } as unknown }));
vi.mock("@/config/real-money", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/real-money")>()),
  get PERMISSION_CORE() {
    return locks.core;
  },
}));

import { CONSENT_KINDS, isConsentKind } from "@/config/connectors";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { db } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import { fakeSandbox } from "./__fixtures__/connectors";
import { removePeople, samplePerson } from "./__fixtures__/people";
import {
  connectionsView,
  currentScopes,
  grantAccess,
  grantConsent,
  liveGrant,
  revokeConsent,
  revokeGrant,
} from "./consent";
import { useConnectorsForTests } from "./registry";

const url = process.env.TEST_DATABASE_URL;
// The tables' owner, for SQL as an old row was written and the catalog: the app's own login can
// touch no table itself (src/test-setup/no-bypass-global.ts).
const ownerUrl = process.env.TEST_OWNER_DATABASE_URL ?? url;
const system = () => systemDb("Test: reads the consent record", db);
const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date(Date.now() - 2 * DAY);
// Stands in for approved words, which are Cameron's: not real wording.
const WORDS = { version: "test-1", text: "TEST ONLY: stand-in for approved words." };
const CHECKS = [
  "ck_connector_consents_agreement_signed",
  "ck_connector_consents_grant_named",
  "ck_connector_consents_limits_not_negative",
  "ck_connector_consents_words_kept",
];

describe("the kinds of consent", () => {
  it("are a list in code", () => {
    expect(CONSENT_KINDS).toEqual(["connector", "agreement", "grant", "opt_in"]);
    for (const kind of CONSENT_KINDS) expect(isConsentKind(kind)).toBe(true);
    for (const odd of ["Grant", "consent", "", null, undefined, 1]) {
      expect(isConsentKind(odd)).toBe(false);
    }
  });
});

describe("what writes the consent record", () => {
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : [path];
    });
  }
  const SOURCE = files("src")
    .filter((path) => /\.(tsx?|mjs)$/.test(path) && !/\.test\.tsx?$/.test(path))
    .filter((path) => !path.startsWith("src/generated/") && !path.includes("/__fixtures__/"))
    .map((path) => ({ path, text: readFileSync(path, "utf8") }));
  const CONSENT = "src/lib/connectors/consent.ts";
  const calls = (text: string) =>
    [...text.matchAll(/\bconnectorConsents?\s*\.\s*(\w+)\s*\(/g)].map((m) => ({
      method: m[1]!,
      at: m.index! + m[0].length,
    }));
  // The argument of the call that starts at `from` (just after its open bracket).
  function argument(text: string, from: number) {
    let depth = 1;
    let i = from;
    while (depth > 0 && i < text.length) {
      if (text[i] === "(") depth += 1;
      if (text[i] === ")") depth -= 1;
      i += 1;
    }
    return text.slice(from, i - 1);
  }

  it("reads it anywhere, writes it only in consent.ts, and never updates a row one by one or deletes one", () => {
    const writers = new Set<string>();
    for (const { path, text } of SOURCE) {
      for (const { method } of calls(text)) {
        expect(
          ["findFirst", "findMany", "count", "groupBy", "create", "updateMany"],
          `${path}: connectorConsent.${method}`,
        ).toContain(method);
        if (method === "create" || method === "updateMany") writers.add(path);
      }
    }
    expect([...writers]).toEqual([CONSENT]);
  });

  it("only ever stamps revoked_at and a reason on a row that's there", () => {
    const text = readFileSync(CONSENT, "utf8");
    const updates = calls(text).filter((c) => c.method === "updateMany");
    // One each in grantConsent, revokeConsent, grantAccess and revokeGrant.
    expect(updates.length).toBeGreaterThanOrEqual(4);
    // `replaced` is that stamp.
    expect(text).toMatch(/const replaced = \{ revokedAt: now, revokedReason: "replaced" \};/);
    for (const { at } of updates) {
      const data = /\bdata:\s*(\{[^}]*\}|\w+)/
        .exec(argument(text, at))?.[1]
        ?.replace(/\s+/g, " ")
        .replace(/, \}$/, " }");
      expect(data, argument(text, at)).toMatch(
        /^(replaced|\{ revokedAt: now, revokedReason: "(revoked|replaced)" \})$/,
      );
    }
  });
});

describe.runIf(url)("the consent record in the database", () => {
  const people: string[] = [];
  const pg = new Client({ connectionString: ownerUrl });

  async function person() {
    const id = await samplePerson(db);
    people.push(id);
    return id;
  }
  // A row written as SQL, inside a transaction that's rolled back.
  async function insert(values: Record<string, unknown>) {
    const names = Object.keys(values);
    await pg.query("BEGIN");
    try {
      await pg.query(
        `INSERT INTO connector_consents (${names.map((n) => `"${n}"`).join(", ")})
         VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
        names.map((n) => values[n]),
      );
    } finally {
      await pg.query("ROLLBACK");
    }
  }

  beforeAll(async () => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 6).toString("base64"));
    await pg.connect();
  });
  afterAll(async () => {
    await pg.end();
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    useConnectorsForTests([fakeSandbox().connector]);
  });
  afterEach(() => useConnectorsForTests(null));

  it("has its four checks, NOT VALID, and none on which kinds there are", async () => {
    const { rows } = await pg.query<{ name: string; validated: boolean; definition: string }>(
      `SELECT con.conname AS name, con.convalidated AS validated,
              pg_get_constraintdef(con.oid) AS definition
         FROM pg_constraint con JOIN pg_class rel ON rel.oid = con.conrelid
        WHERE rel.relname = 'connector_consents' AND con.contype = 'c'
        ORDER BY con.conname`,
    );
    expect(rows.map((r) => r.name)).toEqual(CHECKS);
    expect(rows.every((r) => !r.validated)).toBe(true);
    // A kind the code adds later needs no change to the database: only its words, as any new kind.
    const userId = await person();
    await expect(
      insert({
        id: crypto.randomUUID(),
        user_id: userId,
        connector_id: "account",
        scopes: [],
        kind: "a_kind_from_later",
        shown_text: WORDS.text,
        text_version: WORDS.version,
      }),
    ).resolves.toBeUndefined();
  });

  it("refuses a new kind without its words, an agreement without where and which revision, a grant without its AI or end, and a negative limit", async () => {
    const userId = await person();
    const base = {
      user_id: userId,
      connector_id: "account",
      scopes: [],
      shown_text: WORDS.text,
      text_version: WORDS.version,
    };
    const refused: [string, Record<string, unknown>][] = [
      ["ck_connector_consents_words_kept", { kind: "opt_in", shown_text: null }],
      // A partner's agreement is its own text, word for word: Jane writes none, so without the
      // words there is no row.
      [
        "ck_connector_consents_words_kept",
        { kind: "agreement", ip: "203.0.113.7", agreement_revision: "r1", shown_text: null },
      ],
      [
        "ck_connector_consents_words_kept",
        { kind: "grant", grantee: "claude.ai", expires_at: "2027-01-01", text_version: null },
      ],
      ["ck_connector_consents_agreement_signed", { kind: "agreement", agreement_revision: "r1" }],
      ["ck_connector_consents_agreement_signed", { kind: "agreement", ip: "203.0.113.7" }],
      ["ck_connector_consents_grant_named", { kind: "grant", expires_at: "2027-01-01" }],
      ["ck_connector_consents_grant_named", { kind: "grant", grantee: "claude.ai" }],
      ["ck_connector_consents_limits_not_negative", { max_move_cents: -1 }],
      ["ck_connector_consents_limits_not_negative", { max_day_cents: -1 }],
      ["ck_connector_consents_limits_not_negative", { max_moves_per_day: -1 }],
    ];
    for (const [constraint, values] of refused) {
      await expect(
        insert({ ...base, id: crypto.randomUUID(), ...values }),
        `${constraint} ${JSON.stringify(values)}`,
      ).rejects.toMatchObject({ code: "23514", constraint });
    }
    // And each kind with what it needs goes in.
    for (const values of [
      { kind: "opt_in" },
      { kind: "agreement", ip: "203.0.113.7", agreement_revision: "r1" },
      { kind: "grant", grantee: "claude.ai", expires_at: "2027-01-01", max_move_cents: 0 },
    ]) {
      await expect(
        insert({ ...base, id: crypto.randomUUID(), ...values }),
      ).resolves.toBeUndefined();
    }
  });

  it("reads an old row as an adapter's consent, never as a grant", async () => {
    const userId = await person();
    // As a row from before the migration was written: none of its new columns named.
    const id = crypto.randomUUID();
    await pg.query(
      `INSERT INTO connector_consents (id, user_id, connector_id, scopes) VALUES ($1, $2, $3, $4)`,
      [id, userId, "fake_sandbox", ["move_own_money"]],
    );
    const row = await system().connectorConsent.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ kind: "connector", grantee: null, expiresAt: null });
    expect(await currentScopes(userId, "fake_sandbox")).toEqual(["move_own_money"]);
    await expect(liveGrant(userId, id)).resolves.toBe("no_grant");
    await expect(revokeGrant(userId, id)).resolves.toBe(false);
    expect(
      (await system().connectorConsent.findUniqueOrThrow({ where: { id } })).revokedAt,
    ).toBeNull();
    const view = await connectionsView(userId);
    expect(view.current.map((c) => c.id)).toEqual([id]);
    expect(view.grants).toEqual([]);
  });

  it("holds no token, key, identity data or waitlist", async () => {
    const { rows } = await pg.query<{ name: string }>(
      `SELECT column_name AS name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'connector_consents'`,
    );
    const names = rows.map((r) => r.name);
    expect(names).toEqual(
      expect.arrayContaining(["kind", "grantee", "expires_at", "revoked_reason"]),
    );
    // Step 307 may keep an AI token's hash for a grant, never the token: a hash column is allowed.
    const raw = names.filter((name) => !name.endsWith("_hash"));
    expect(
      raw.filter((name) =>
        /token|secret|password|key|ssn|tax|birth|dob|document|passport|license|waitlist/i.test(
          name,
        ),
      ),
    ).toEqual([]);
  });

  it("only gains revoked_at and a reason: new terms are a new row, and the old one is otherwise as it was", async () => {
    const userId = await person();
    await grantConsent(userId, "fake_sandbox", ["move_own_money"], { now: T0 });
    const first = await grantAccess(
      userId,
      {
        grantee: "claude.ai",
        scopes: ["move_own_money"],
        maxMoveCents: 5000,
        maxDayCents: null,
        maxMovesPerDay: 3,
        expiresAt: new Date(T0.getTime() + 30 * DAY),
      },
      WORDS,
      { now: T0 },
    );
    const before = await system().connectorConsent.findMany({
      where: { userId },
      orderBy: { grantedAt: "asc" },
    });
    await grantConsent(userId, "fake_sandbox", ["move_own_money"], {
      now: new Date(T0.getTime() + 1000),
    });
    await grantAccess(
      userId,
      {
        grantee: "claude.ai",
        scopes: ["move_own_money"],
        maxMoveCents: 1000,
        maxDayCents: null,
        maxMovesPerDay: 1,
        expiresAt: new Date(T0.getTime() + 30 * DAY),
      },
      WORDS,
      { now: new Date(T0.getTime() + 1000) },
    );
    await revokeConsent(userId, "fake_sandbox", { now: new Date(T0.getTime() + 2000) });
    const after = await system().connectorConsent.findMany({ where: { userId } });
    expect(after).toHaveLength(4);
    for (const old of before) {
      const now = after.find((row) => row.id === old.id)!;
      const { revokedAt, revokedReason, ...rest } = now;
      expect({ ...rest, revokedAt: old.revokedAt, revokedReason: old.revokedReason }).toEqual(old);
      expect(revokedAt).toBeInstanceOf(Date);
      expect(revokedReason).toBe("replaced");
    }
    expect(after.find((row) => row.id === first)?.revokedReason).toBe("replaced");
  });
});
