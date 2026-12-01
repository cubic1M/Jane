import {
  RECORD_FACTS,
  RECORD_FACT_LABELS,
  RECORD_ORIGIN_WORDS,
  isRecordFactKey,
  type RecordArea,
  type RecordFactKey,
  type RecordOrigin,
} from "@/config/record-facts";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { dayLabel } from "@/lib/day-label";
import { RecordStoreError } from "@/lib/record/subject";
import { systemDb } from "@/lib/system-db";

// What the record holds, for the page that lists what Jane knows (prefill system): each fact with the
// row's id (so Forget names one row of the signed-in person's own), what it is about by its display
// name, and where it came from. Read only; values are shown to the person who owns them and go
// nowhere else.

export type RecordFactRow = {
  id: string;
  key: RecordFactKey;
  area: RecordArea;
  label: string;
  value: string;
  // "Netflix" or "Chase"; null for a fact about the person.
  about: string | null;
  source: RecordOrigin;
  // "Your answer, Oct 3" or "From your account name, Oct 3".
  from: string;
  // Held lower than the person's own words: shown with "check it".
  checkIt: boolean;
};

// "streamflix" -> "Streamflix": for a merchant the directory has no display name for.
const titled = (key: string) =>
  key
    .split(" ")
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");

// The day a fact was true: "Oct 3", with the year when it is not this year.
export const dayWords = (asOf: string, today: string): string =>
  dayLabel(asOf, { year: asOf.slice(0, 4) !== today.slice(0, 4) });

type Db = ReturnType<typeof scopedFor>;

// The name each linked bank is shown under: its institution's name, and when two links have the same
// name, which account each holds ("Chase (checking ending 4821)"), or "Chase, link 2" when that is not
// known either. Never an id.
async function bankDisplayNames(
  db: Db,
  banks: { id: string; institutionName: string | null }[],
): Promise<Map<string, string>> {
  const base = (b: { institutionName: string | null }) => b.institutionName ?? "Your bank";
  const names = new Map<string, string>();
  const count = new Map<string, number>();
  for (const b of banks) count.set(base(b), (count.get(base(b)) ?? 0) + 1);
  const sameName = banks.filter((b) => (count.get(base(b)) ?? 0) > 1);
  const accounts =
    sameName.length > 0
      ? await db.accounts.findMany({
          where: { itemId: { in: sameName.map((b) => b.id) } },
          select: { itemId: true, subtype: true, type: true, mask: true },
          orderBy: { createdAt: "asc" },
        })
      : [];
  const described = new Map<string, string>();
  for (const b of banks) {
    const name = base(b);
    if ((count.get(name) ?? 0) < 2) {
      described.set(b.id, name);
      continue;
    }
    const held = accounts
      .filter((a) => a.itemId === b.id)
      .slice(0, 2)
      .map((a) => `${a.subtype ?? a.type}${a.mask ? ` ending ${a.mask}` : ""}`);
    described.set(b.id, held.length > 0 ? `${name} (${held.join(" and ")})` : name);
  }
  // Two links still alike (no account known, or the same one described the same way): told apart by
  // their number, oldest first.
  const alike = new Map<string, number>();
  for (const text of described.values()) alike.set(text, (alike.get(text) ?? 0) + 1);
  const nth = new Map<string, number>();
  for (const b of banks) {
    const text = described.get(b.id) ?? base(b);
    if ((alike.get(text) ?? 0) < 2) {
      names.set(b.id, text);
      continue;
    }
    nth.set(text, (nth.get(text) ?? 0) + 1);
    names.set(b.id, `${text}, link ${nth.get(text)}`);
  }
  return names;
}

export async function listRecordFacts(
  userId: string,
  today: string,
  { client = defaultClient }: { client?: PrismaClient } = {},
): Promise<RecordFactRow[]> {
  try {
    const db = scopedFor(userId, client);
    const rows = await db.recordFacts.findMany({
      orderBy: [{ area: "asc" }, { subjectKey: "asc" }, { key: "asc" }, { origin: "asc" }],
    });
    // One value per fact and subject: what they told Jane beats a copy of their account.
    const best = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      if (!isRecordFactKey(row.key)) continue;
      const id = `${row.key}\u0000${row.subjectKind}\u0000${row.subjectKey}`;
      const held = best.get(id);
      if (!held || (row.origin === "told" && held.origin !== "told")) best.set(id, row);
    }
    const shown = [...best.values()];

    const bankIds = shown.filter((r) => r.subjectKind === "bank").map((r) => r.subjectKey);
    const banks =
      bankIds.length > 0
        ? await db.plaidItems.findMany({
            where: { id: { in: bankIds } },
            select: { id: true, institutionName: true, createdAt: true },
            orderBy: { createdAt: "asc" },
          })
        : [];
    const bankNames = await bankDisplayNames(db, banks);
    const merchantKeys = shown.filter((r) => r.subjectKind === "merchant").map((r) => r.subjectKey);
    const merchants =
      merchantKeys.length > 0
        ? await systemDb(
            "Merchants are shared reference data, no one's own",
            client,
          ).merchant.findMany({
            where: { key: { in: merchantKeys } },
            select: { key: true, name: true },
          })
        : [];

    const listed = shown.flatMap((row): RecordFactRow[] => {
      if (!isRecordFactKey(row.key)) return [];
      const stored = (row.value as { v?: unknown } | null)?.v;
      if (typeof stored !== "string") return [];
      const spec = RECORD_FACTS[row.key];
      const origin = row.origin as RecordOrigin;
      const about =
        row.subjectKind === "merchant"
          ? (merchants.find((m) => m.key === row.subjectKey)?.name ?? titled(row.subjectKey))
          : row.subjectKind === "bank"
            ? (bankNames.get(row.subjectKey) ?? "Your bank")
            : null;
      const day = dayWords(row.asOf.toISOString().slice(0, 10), today);
      return [
        {
          id: row.id,
          key: row.key,
          area: spec.area,
          label: RECORD_FACT_LABELS[row.key],
          value: stored,
          about,
          source: origin,
          from: `${RECORD_ORIGIN_WORDS[origin](spec.type)}, ${day}`,
          checkIt: origin === "account",
        },
      ];
    });
    // By who it is about, then by what it is: never by an internal id.
    return listed.sort(
      (a, b) => (a.about ?? "").localeCompare(b.about ?? "") || a.label.localeCompare(b.label),
    );
  } catch (error) {
    // Never Prisma's own text: it can carry the arguments of the call.
    throw new RecordStoreError(error);
  }
}

// One of the person's own rows by id, for Forget: another person's id and one that is not there both
// find nothing (the read is scoped to the signed-in person).
export async function findRecordFactRow(
  userId: string,
  id: string,
  { client = defaultClient }: { client?: PrismaClient } = {},
) {
  return scopedFor(userId, client)
    .recordFacts.findFirst({
      where: { id },
      select: { key: true, subjectKind: true, subjectKey: true },
    })
    .catch((error: unknown) => {
      throw new RecordStoreError(error);
    });
}

// How many rows the person has, for what "Delete all memory" says is still there.
export async function countRecordFacts(
  userId: string,
  { client = defaultClient }: { client?: PrismaClient } = {},
): Promise<number> {
  return scopedFor(userId, client)
    .recordFacts.count()
    .catch((error: unknown) => {
      throw new RecordStoreError(error);
    });
}
