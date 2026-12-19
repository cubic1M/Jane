import { randomBytes } from "node:crypto";
import { ALPACA_ADAPTERS } from "@/config/connectors";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import type { MoneyMovementPartner, TransferRequest } from "@/lib/money-movement/partner";
import { NoGrant, grantedMove } from "../gate";
import { refOf } from "../sandbox/shared";
import { transferBody, unanswered, type AlpacaSandbox } from "./api";
import { changeVault, readVault, transferFinished, type Held } from "./vault";

// ACH between the test account at Alpaca's sandbox and its linked test bank, on the Dwolla twin's
// pattern (git show 9136a3012:src/lib/money-movement/dwolla/partner.ts, not restored): a move waits
// in Jane's queue and nothing is sent; on its day it is released to Alpaca with an Idempotency-Key
// from the move's id (at most 36 characters, as Alpaca allows), so a retried release never makes a
// second transfer: with no answer Jane can read, the release is sent once more, the same body under
// the same key, as Alpaca documents that safe. Undoing a move still queued is Jane's alone; once
// released, Jane asks Alpaca to close the transfer, best effort, reads it back and takes Alpaca's
// word for what it is now, and asking twice is safe. COMPLETE settles it; REJECTED and RETURNED
// fail it, and a RETURNED after COMPLETE reverses it (./events.ts). No journals.
//
// Every call to Alpaca is inside step 309's grant, and for the person the grant names: the lock
// checks the adapter and the trial rule, and the rail checks the person, since it moves the money
// of the person it was made for. The funding adapter (./connector.ts) releases from its act, which
// only the pipeline runs. The same release sits behind the money-movement interface
// (alpacaSandboxRail, below); moneyPartnerFor never returns it, so no transfer of anyone's reaches
// it but a test's or a founder's sandbox run, and its release outside a grant for that person is
// refused before anything is read or sent.

export class NotLinked extends Error {
  constructor(readonly missing: "account" | "bank") {
    super(`Alpaca's sandbox: no test ${missing} to move money with`);
    this.name = "NotLinked";
  }
}

export type Direction = "INCOMING" | "OUTGOING";
type Options = { client?: PrismaClient; now?: Date };

// The grant around a call to Alpaca must be the funding adapter's, for this person's move: the
// lock checks the adapter (and the trial rule) but not whose money this is.
function grantedFor(userId: string): void {
  if (grantedMove(ALPACA_ADAPTERS.funding).userId !== userId) {
    throw new NoGrant(ALPACA_ADAPTERS.funding, "for someone else's move");
  }
}

// Sends one transfer, once: a key already in the vault gives back what Alpaca answered then. With
// no answer Jane can read (unanswered), it is sent once more, the same body under the same key,
// which Alpaca answers with the transfer it made, if it made one, and never a second.
export async function releaseTransfer(
  alpaca: AlpacaSandbox,
  userId: string,
  move: { key: string; direction: Direction; amountCents: number },
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<Held> {
  grantedFor(userId);
  const vault = await readVault(userId, { client });
  const sent = vault.transfers[move.key];
  if (sent) return { id: sent.id, status: sent.status };
  if (!vault.account) throw new NotLinked("account");
  if (!vault.bank) throw new NotLinked("bank");
  const accountId = vault.account.id;
  const body = transferBody({
    relationshipId: vault.bank.id,
    amountCents: move.amountCents,
    direction: move.direction,
  });
  const release = () => alpaca.releaseTransfer(accountId, body, move.key);
  const transfer = await release().catch((error: unknown) => {
    if (!unanswered(error)) throw error;
    return release();
  });
  await changeVault(
    userId,
    (v) => ({
      ...v,
      transfers: {
        ...v.transfers,
        [move.key]: { id: transfer.id, status: transfer.status, at: now.toISOString() },
      },
    }),
    { client, stored: "transfer" },
  );
  return { id: transfer.id, status: transfer.status };
}

// Asks Alpaca to close a transfer Jane released, by its key: true once Alpaca says it is closed
// (CANCELED). Never sent (the key isn't in the vault): nothing to ask, so it's Jane's alone, with
// no grant. Closed before: true again, with no call. Finished (COMPLETE, RETURNED, REJECTED,
// EXPIRED): false, with no call. Otherwise, inside the grant for this person, Alpaca is asked, and
// whatever it answers (a 200 is only "Request to Close a Transfer" taken), the transfer is read
// back: only CANCELED is closed, and the vault keeps the status Alpaca reports. Not closed, the
// move waits on Alpaca, and the funding stream's CANCELED or COMPLETE settles it.
export async function closeTransfer(
  alpaca: AlpacaSandbox,
  userId: string,
  key: string,
  { client = defaultClient }: Options = {},
): Promise<boolean> {
  const vault = await readVault(userId, { client });
  const sent = vault.transfers[key];
  if (!sent) return true;
  if (sent.status === "CANCELED") return true;
  if (transferFinished(sent.status) || !vault.account) return false;
  grantedFor(userId);
  const accountId = vault.account.id;
  await alpaca.cancelTransfer(accountId, sent.id);
  const status = await alpaca.transferStatus(accountId, sent.id);
  if (status && status !== sent.status) {
    await changeVault(
      userId,
      (v) =>
        v.transfers[key]
          ? { ...v, transfers: { ...v.transfers, [key]: { ...v.transfers[key], status } } }
          : null,
      { client },
    );
  }
  return status === "CANCELED";
}

// The key of a transfer the vault holds, from a move's reference for it (refOf("xfer", id)).
export async function keyOfTransfer(
  userId: string,
  externalRef: string,
  { client = defaultClient }: Options = {},
): Promise<string | null> {
  const vault = await readVault(userId, { client });
  const found = Object.entries(vault.transfers).find(
    ([, t]) => refOf("xfer", t.id) === externalRef,
  );
  return found?.[0] ?? null;
}

// --- Behind the money-movement interface ----------------------------------------------------------

// A queued transfer's ref, which is also its Idempotency-Key once released: 35 characters.
const QUEUED = "jq_";
export const queuedRef = () => `${QUEUED}${randomBytes(16).toString("hex")}`;

// Which side of the test account one of the person's own accounts in Jane is: the linked test bank,
// or the account at Alpaca itself. Anything else is no account Alpaca's sandbox can move money for.
export type Side = (accountId: string) => "bank" | "alpaca" | null;

function directionOf(side: Side, request: Pick<TransferRequest, "fromAccountId" | "toAccountId">) {
  const from = side(request.fromAccountId);
  const to = request.toAccountId ? side(request.toAccountId) : null;
  if (from === "bank" && to === "alpaca") return "INCOMING" as const;
  if (from === "alpaca" && to === "bank") return "OUTGOING" as const;
  throw new Error("Alpaca's sandbox only moves money between the test account and its test bank.");
}

export function alpacaSandboxRail({
  alpaca,
  userId,
  side,
  client = defaultClient,
}: {
  // The funding adapter's client: its acting calls need the grant naming that adapter.
  alpaca: AlpacaSandbox;
  userId: string;
  side: Side;
  client?: PrismaClient;
}): MoneyMovementPartner {
  return {
    name: "Alpaca sandbox",
    // The sandbox's virtual money: screens say no real money moves.
    simulated: true,
    async schedule(request) {
      // Checked now, so a transfer that could never be released isn't queued. Sends nothing.
      directionOf(side, request);
      return { partnerRef: queuedRef() };
    },
    async release(partnerRef, request) {
      // Released before: the vault has it, and the same ref comes back.
      await releaseTransfer(
        alpaca,
        userId,
        {
          key: partnerRef,
          direction: directionOf(side, request),
          amountCents: request.amountCents,
        },
        { client },
      );
      return { partnerRef };
    },
    async cancel(partnerRef) {
      return closeTransfer(alpaca, userId, partnerRef, { client });
    },
    async settled({ partnerRef }) {
      if (!partnerRef) return false;
      return (await readVault(userId, { client })).transfers[partnerRef]?.status === "COMPLETE";
    },
  };
}
