import { ALPACA_ADAPTERS, ALPACA_VAULT_TRANSFERS } from "@/config/connectors";
import type { PrismaClient } from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { decrypt, encrypt } from "@/lib/crypto";
import { db as defaultClient } from "@/lib/db";
import { personTransaction, scopedFor, type PersonTx } from "@/lib/db-scoped";
import { log } from "@/lib/log";
import { systemDb } from "@/lib/system-db";
import { isTrialUser } from "@/lib/trial-ids";
import { refOf } from "../sandbox/shared";

// What Jane keeps of a person's test account at Alpaca's sandbox: Alpaca's ids (the account, its
// number, the bank relationship, each transfer Jane sent) and their statuses, nothing else. Never a
// key, a tax id, a date of birth or the identity's name: those are made for the one call and
// dropped. Encrypted in the person's connector_credentials row, as docs/stage-b.md asks for a
// partner's account id (AES-256-GCM, src/lib/crypto.ts, rotated with the other secrets by
// src/lib/key-rotation.ts), so Alpaca's ids are in no move's reference, note, transfer, audit row,
// analytics event or log. The row's link_ref is a digest of the account id: how an event from
// Alpaca finds whose account it is.

const VAULT = ALPACA_ADAPTERS.account;
const WHY = "Alpaca's sandbox events: whose test account an event is about, by its digest";

// An id of Alpaca's and the status Alpaca last gave it.
export type Held = { id: string; status: string };

export type Vault = {
  account: (Held & { number: string | null }) | null;
  bank: Held | null;
  // Each transfer Jane released, by the Idempotency-Key it was sent with, and when.
  transfers: Record<string, Held & { at: string }>;
  // Alpaca's FDIC Bank Sweep: the enrollment's status, and the key of the move that asked for it
  // (null when Alpaca enrolled the account in a default tier itself, at opening).
  sweep: { status: string; key: string | null } | null;
};

export const EMPTY_VAULT: Vault = { account: null, bank: null, transfers: {}, sweep: null };

// Statuses after which a transfer changes no more, but for an ACH return after COMPLETE.
const FINISHED = new Set(["COMPLETE", "RETURNED", "REJECTED", "CANCELED", "EXPIRED"]);
export const transferFinished = (status: string) => FINISHED.has(status.toUpperCase());

export class VaultUnreadable extends Error {
  constructor() {
    // Nothing of what is in it: a key that's gone or a value that was tampered with.
    super("Alpaca's sandbox vault can't be read");
    this.name = "VaultUnreadable";
  }
}

const held = (value: unknown): Held | null => {
  const r = value as Partial<Held> | null;
  return typeof r?.id === "string" && typeof r.status === "string"
    ? { id: r.id, status: r.status }
    : null;
};

function opened(secretEncrypted: string): Vault {
  let json: unknown;
  try {
    json = JSON.parse(decrypt(secretEncrypted));
  } catch {
    throw new VaultUnreadable();
  }
  const raw = (json ?? {}) as Record<string, unknown>;
  const account = held(raw.account);
  const number = (raw.account as { number?: unknown } | null)?.number;
  const transfers: Vault["transfers"] = {};
  for (const [key, value] of Object.entries((raw.transfers ?? {}) as Record<string, unknown>)) {
    const one = held(value);
    const at = (value as { at?: unknown } | null)?.at;
    if (one && typeof at === "string") transfers[key] = { ...one, at };
  }
  const sweep = raw.sweep as { status?: unknown; key?: unknown } | null;
  return {
    account: account && { ...account, number: typeof number === "string" ? number : null },
    bank: held(raw.bank),
    transfers,
    sweep:
      typeof sweep?.status === "string"
        ? { status: sweep.status, key: typeof sweep.key === "string" ? sweep.key : null }
        : null,
  };
}

// The oldest finished transfers go once there are more than ALPACA_VAULT_TRANSFERS.
function trimmed(vault: Vault): Vault {
  const entries = Object.entries(vault.transfers);
  if (entries.length <= ALPACA_VAULT_TRANSFERS) return vault;
  const drop = new Set(
    entries
      .filter(([, t]) => transferFinished(t.status))
      .sort(([, a], [, b]) => a.at.localeCompare(b.at))
      .slice(0, entries.length - ALPACA_VAULT_TRANSFERS)
      .map(([key]) => key),
  );
  return {
    ...vault,
    transfers: Object.fromEntries(entries.filter(([key]) => !drop.has(key))),
  };
}

type Options = { client?: PrismaClient };

export async function readVault(
  userId: string,
  { client = defaultClient }: Options = {},
): Promise<Vault> {
  const row = await scopedFor(userId, client).connectorCredentials.findFirst({
    where: { connectorId: VAULT },
    select: { secretEncrypted: true },
  });
  return row ? opened(row.secretEncrypted) : EMPTY_VAULT;
}

// One writer of a person's vault at a time, as the consent record has (../consent.ts): a Postgres
// advisory lock held until the transaction ends. Never around a call to Alpaca: the call is made
// first, and what it answered is written here.
const lockName = (userId: string) => `alpaca-vault:${userId}`;
const oneWriter = (tx: PersonTx, userId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockName(userId)}, 0))`;

// What a change stored that wasn't there before, for the audit log (names only, never an id).
export type Stored = "account" | "bank" | "transfer" | "sweep";

// Changes the vault: `change` gets what is in it now and returns what it should hold, or null to
// leave it. A new id stored is on the audit log as the person's own (their move asked for it);
// a status Alpaca reports later isn't. Never for a trial person: nothing of theirs reaches Alpaca.
export async function changeVault(
  userId: string,
  change: (vault: Vault) => Vault | null,
  { client = defaultClient, stored }: Options & { stored?: Stored } = {},
): Promise<Vault> {
  if (isTrialUser(userId)) throw new Error("A trial person has nothing at Alpaca's sandbox");
  const next = await personTransaction(
    userId,
    async (tx) => {
      await oneWriter(tx, userId);
      const row = await tx.connectorCredential.findFirst({
        where: { userId, connectorId: VAULT },
        select: { id: true, secretEncrypted: true },
      });
      const now = row ? opened(row.secretEncrypted) : EMPTY_VAULT;
      const changed = change(now);
      if (!changed) return now;
      const kept = trimmed(changed);
      const secretEncrypted = encrypt(JSON.stringify(kept));
      const linkRef = kept.account ? refOf("acct", kept.account.id) : null;
      if (row) {
        await tx.connectorCredential.updateMany({
          where: { id: row.id, userId },
          data: { secretEncrypted, linkRef },
        });
      } else {
        await tx.connectorCredential.create({
          data: { userId, connectorId: VAULT, secretEncrypted, linkRef },
        });
      }
      return kept;
    },
    client,
  );
  if (stored) {
    // Stored is stored: a failed audit write is reported, never turned into a failure of the move
    // that made it (Alpaca has already acted).
    try {
      await logAudit(
        { type: "user", id: userId },
        "connector_credential_stored",
        { type: "user", id: userId },
        { connector: VAULT, holds: stored },
      );
    } catch (error) {
      log.error("Alpaca's sandbox vault stored, its audit row failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  return next;
}

// The reference of the move that enrolled this account in Alpaca's FDIC Bank Sweep.
export const sweepRef = (accountId: string, key: string) => refOf("sweep", `${accountId}:${key}`);

// Whose test account Alpaca's account id is, from the digest the vault row carries, or null.
export async function vaultOwner(
  accountId: string,
  { client = defaultClient }: Options = {},
): Promise<string | null> {
  const row = await systemDb(WHY, client).connectorCredential.findUnique({
    where: { connectorId_linkRef: { connectorId: VAULT, linkRef: refOf("acct", accountId) } },
    select: { userId: true },
  });
  return row?.userId ?? null;
}
