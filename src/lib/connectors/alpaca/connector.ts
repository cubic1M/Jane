import { isIPv4 } from "node:net";
import { ALPACA, ALPACA_ADAPTERS } from "@/config/connectors";
import { isCryptoTicker } from "@/config/crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { SIMULATED, cancelUntil, cents, dollars, refOf, text } from "../sandbox/shared";
import {
  BadRequest,
  type ActContext,
  type ActionDetails,
  type ActionDraft,
  type CheckContext,
  type Connector,
} from "../types";
import {
  AlpacaError,
  accountBody,
  alpacaSandbox,
  relationshipBody,
  revisionValid,
  type AgreementSigned,
  type AlpacaOrder,
} from "./api";
import { alpacaSandboxBrokerage, clientOrderIdOf } from "./brokerage";
import { testBankNumbers, testIdentity, type Pick } from "./identity";
import { closeTransfer, keyOfTransfer, releaseTransfer } from "./rail";
import { SWEEP_NAME, tierFor } from "./sweep";
import { changeVault, readVault, sweepRef, transferFinished, type Vault } from "./vault";

// Alpaca's Broker API sandbox as three adapters on the account (spec step 302), each with its own
// client behind the lock under its own id, since the lock matches an adapter's id exactly:
// - alpaca_sandbox: opening a test account for a test identity, and linking its test bank;
// - alpaca_sandbox_funding: ACH in and out of it (./rail.ts), and Alpaca's FDIC Bank Sweep;
// - alpaca_sandbox_orders: buys by dollar amount (./brokerage.ts).
// Each reaches Alpaca's sandbox only, for sample people only (whyUnavailable), never a trial person
// (the lock), and acts only inside the pipeline's grant. None is registered: CONNECTORS stays empty,
// so tests and a founder's sandbox run hand them in (useConnectorsForTests). Every refusal a check
// can make is made before any call to Alpaca: prefill, prepare and guard read Jane's own rows only.
// Even the sweep's tier list, a read about no one person, waits for the act, inside the grant and
// after every check, an AI grant's limits and the daily caps included. Restored from b4adeb942
// (Lean cut 8, #2473) by the founders' decision of 2026-12-18 and grown from a buy to the account;
// the old note that Alpaca's sweep was "described in its blog, not its reference" is out of date:
// the API reference documents it (FDIC Sweep Program, List APR Tiers and Update an Account).
//
// The words a person would see on a sandbox move are plain and few. Alpaca's agreements, and every
// FDIC, insurance, sweep or rate sentence, wait for Cameron and counsel: none is written here, no
// rate is read or shown, and Alpaca's program is only ever named SWEEP_NAME (./sweep.ts).

type Env = Record<string, string | undefined>;

const KEYS = [ALPACA.keyEnv, ALPACA.secretEnv] as const;
// Where the test account can be used from: Alpaca approved it.
const USABLE = new Set(["APPROVED", "ACTIVE"]);
// Moves of a kind that stop another of the same kind being planned.
const OPEN = ["approved", "running", "partner_pending", "succeeded"];
const PARTNER = "Alpaca's sandbox (no real money)";
// A buy sent with no answer back (orders' act).
export const NO_ANSWER_NOTE =
  "Alpaca's sandbox didn't answer: its trade stream will say how the buy went.";
const TEST_ACCOUNT = "The test account at Alpaca's sandbox";

const kindOf = (details: ActionDetails) => text(details, "kind");

async function openMove(
  userId: string,
  connectorId: string,
  kind: string,
  { client, except }: { client: PrismaClient; except?: string },
): Promise<boolean> {
  const found = await scopedFor(userId, client).connectorActions.findFirst({
    where: { connectorId, kind, status: { in: OPEN }, ...(except && { id: { not: except } }) },
    select: { id: true },
  });
  return found !== null;
}

function usableAccount(vault: Vault): string {
  if (!vault.account) throw new BadRequest("no test account yet");
  if (!USABLE.has(vault.account.status)) throw new BadRequest("the test account isn't approved");
  return vault.account.id;
}

// The person's agreements with Alpaca from the consent record (step 309's rows, kind "agreement"):
// which document, when, from where and its revision, as Create an Account asks for each. Test rows
// in the sandbox: showing Alpaca's agreements to a person is Cameron's and counsel's.
async function agreementsOf(userId: string, client: PrismaClient): Promise<AgreementSigned[]> {
  const rows = await scopedFor(userId, client).connectorConsents.findMany({
    where: { kind: "agreement", connectorId: ALPACA_ADAPTERS.account, revokedAt: null },
    orderBy: { grantedAt: "asc" },
    select: { agreement: true, grantedAt: true, ip: true, agreementRevision: true },
  });
  if (!rows.some((row) => row.agreement === "customer_agreement")) {
    throw new BadRequest("no customer agreement on record");
  }
  return rows.map((row) => {
    // Alpaca types ip_address as IPv4, and the revision is always sent, in its documented form
    // (XX.YYYY.MM): an unknown one is a 422, so a malformed one is refused here, before any call.
    if (
      !row.agreement ||
      !row.ip ||
      !isIPv4(row.ip) ||
      !row.agreementRevision ||
      !revisionValid(row.agreementRevision)
    ) {
      throw new BadRequest("an agreement on record can't be sent as Alpaca asks");
    }
    return {
      agreement: row.agreement,
      signedAt: row.grantedAt,
      ip: row.ip,
      revision: row.agreementRevision,
    };
  });
}

// --- alpaca_sandbox: the test account and its test bank -----------------------------------------

const accountNote = (status: string) =>
  USABLE.has(status)
    ? "Alpaca's sandbox approved the test account."
    : status === "ACTION_REQUIRED"
      ? "Alpaca's sandbox needs more before it approves the test account."
      : "Alpaca's sandbox is reviewing the test account.";

function accountDraft(request: ActionDetails): ActionDraft {
  const kind = kindOf(request);
  if (kind === "open_account") {
    const trueDisclosure = request.trueDisclosure === true;
    return {
      kind,
      amountCents: 0,
      summary: "Open a test account at Alpaca's sandbox",
      steps: [
        { label: "Partner", value: PARTNER },
        { label: "Who", value: "A test identity made up for this run" },
        { label: "Investments", value: "US stocks and ETFs only" },
      ],
      details: { kind, trueDisclosure },
    };
  }
  if (kind === "link_bank") {
    return {
      kind,
      amountCents: 0,
      summary: "Link a test bank to the test account at Alpaca's sandbox",
      steps: [
        { label: "Account", value: TEST_ACCOUNT },
        { label: "Bank", value: "Made-up test bank numbers" },
        { label: "Name on the bank", value: "The test account's own name" },
      ],
      details: { kind },
    };
  }
  throw new BadRequest("not something this adapter does");
}

async function accountCheck(
  details: ActionDetails,
  { userId, client }: CheckContext,
  except?: string,
) {
  const kind = kindOf(details);
  const vault = await readVault(userId, { client });
  if (kind === "open_account") {
    if (vault.account && !["REJECTED", "ACCOUNT_CLOSED"].includes(vault.account.status)) {
      throw new BadRequest("there is a test account already");
    }
    if (await openMove(userId, ALPACA_ADAPTERS.account, kind, { client, except })) {
      throw new BadRequest("a test account is being opened already");
    }
    await agreementsOf(userId, client);
    return;
  }
  usableAccount(vault);
  // One bank relationship per account: Alpaca answers a second with 409.
  if (vault.bank && !["REJECTED", "CANCELED"].includes(vault.bank.status)) {
    throw new BadRequest("the test account has a bank already");
  }
  if (await openMove(userId, ALPACA_ADAPTERS.account, kind, { client, except })) {
    throw new BadRequest("a test bank is being linked already");
  }
}

// --- alpaca_sandbox_funding: ACH in and out, and Alpaca's FDIC Bank Sweep -----------------------

function fundingDraft(request: ActionDetails): ActionDraft {
  const kind = kindOf(request);
  if (kind === "deposit" || kind === "withdraw") {
    const amountCents = cents(request, "amountCents");
    const bank = "The test bank";
    const [from, to] = kind === "deposit" ? [bank, TEST_ACCOUNT] : [TEST_ACCOUNT, bank];
    return {
      kind,
      amountCents,
      summary:
        kind === "deposit"
          ? `Move ${dollars(amountCents)} from the test bank to the test account at Alpaca's sandbox`
          : `Move ${dollars(amountCents)} from the test account at Alpaca's sandbox to the test bank`,
      steps: [
        { label: "From", value: from },
        { label: "To", value: to },
        { label: "Amount", value: dollars(amountCents) },
      ],
      details: { kind, amountCents },
    };
  }
  if (kind === "enroll_sweep") {
    // Which of Alpaca's tiers, if any, is read when it runs (act), never at the plan.
    return {
      kind,
      amountCents: 0,
      summary: `${SWEEP_NAME}: the test account`,
      steps: [
        { label: "Program", value: SWEEP_NAME },
        { label: "Account", value: TEST_ACCOUNT },
      ],
      details: { kind },
    };
  }
  throw new BadRequest("not something this adapter does");
}

async function fundingCheck(
  details: ActionDetails,
  { userId, client }: CheckContext,
  except?: string,
) {
  const kind = kindOf(details);
  const vault = await readVault(userId, { client });
  usableAccount(vault);
  if (kind === "enroll_sweep") {
    if (vault.sweep && ["ACTIVE", "PENDING_CHANGE"].includes(vault.sweep.status)) {
      throw new BadRequest("the test account is enrolled already");
    }
    if (await openMove(userId, ALPACA_ADAPTERS.funding, kind, { client, except })) {
      throw new BadRequest("the test account is being enrolled already");
    }
    return;
  }
  if (vault.bank?.status !== "APPROVED") throw new BadRequest("the test bank isn't approved yet");
}

// --- alpaca_sandbox_orders: buys -----------------------------------------------------------------

function orderDraft(request: ActionDetails): ActionDraft {
  // At Alpaca a deposit is a transfer, never an order.
  if (request.kind === "deposit" || request.side === "deposit") {
    throw new BadRequest("a deposit is a transfer, not an order");
  }
  if (request.kind !== "buy") throw new BadRequest("only buys are built");
  const ticker = text(request, "ticker").toUpperCase();
  // Before anything else about the order (spec step 161).
  if (isCryptoTicker(ticker)) throw new BadRequest("Jane never trades crypto");
  if (!/^[A-Z][A-Z.]{0,9}$/.test(ticker)) throw new BadRequest("not a ticker");
  const amountCents = cents(request, "amountCents");
  // Alpaca takes a buy by dollar amount from $1.
  if (amountCents < 100) throw new BadRequest("under Alpaca's $1 least");
  return {
    kind: "buy",
    amountCents,
    summary: `Buy ${dollars(amountCents)} of ${ticker} in the test account at Alpaca's sandbox`,
    steps: [
      { label: "Buy", value: ticker },
      { label: "Amount", value: dollars(amountCents) },
      { label: "Order", value: "A market order for the day" },
      { label: "Account", value: TEST_ACCOUNT },
    ],
    details: { kind: "buy", ticker, amountCents },
  };
}

// --- The three adapters ---------------------------------------------------------------------------

export type AlpacaAdapterOptions = {
  env: Env;
  // Tests hand in a stand-in for the network; guardedFetch checks every request's host either way.
  send?: typeof fetch;
  client?: PrismaClient;
  // How the test identity and bank numbers are picked; tests hand in their own.
  pick?: Pick;
};

export function alpacaSandboxAdapters({
  env,
  send,
  client = defaultClient,
  pick,
}: AlpacaAdapterOptions): Connector[] {
  const forAccount = alpacaSandbox(ALPACA_ADAPTERS.account, { env, send });
  const forFunding = alpacaSandbox(ALPACA_ADAPTERS.funding, { env, send });
  const forOrders = alpacaSandbox(ALPACA_ADAPTERS.orders, { env, send });
  const brokerage = alpacaSandboxBrokerage({ alpaca: forOrders, client });

  const account: Connector = {
    id: ALPACA_ADAPTERS.account,
    name: "Alpaca sandbox: test account",
    category: "account",
    capabilities: ["prefill", "act"],
    scopes: ["open_accounts"],
    reach: "sandbox",
    movesMoney: false,
    keys: KEYS,
    prefill: accountDraft,
    prepare: async (request, context) => {
      const draft = accountDraft(request);
      await accountCheck(draft.details, context, context.actionId);
      return draft.details;
    },
    guard: (details, context) => accountCheck(details, context, context.actionId),
    async act(draft: ActionDraft, context: ActContext) {
      const { userId } = context;
      if (draft.kind === "open_account") {
        const agreements = await agreementsOf(userId, client);
        // Made for this call and dropped: never stored, logged or put in the move.
        const body = accountBody(testIdentity(pick), agreements, {
          trueDisclosure: draft.details.trueDisclosure === true,
        });
        const opened = await forAccount.openAccount(body);
        await changeVault(
          userId,
          (v) => ({
            ...v,
            account: { id: opened.id, number: opened.number, status: opened.status },
            bank: null,
            sweep: null,
          }),
          { client, stored: "account" },
        );
        return {
          externalRef: refOf("acct", opened.id),
          state: USABLE.has(opened.status) ? "done" : "pending",
          cancelUntil: null,
          note: accountNote(opened.status),
        };
      }
      const vault = await readVault(userId, { client });
      const accountId = usableAccount(vault);
      // The name on the bank is the test account's own, as Alpaca has it.
      const owner = await forAccount.accountOwnerName(accountId);
      const linked = await forAccount.linkBank(
        accountId,
        relationshipBody(owner, testBankNumbers(pick)),
      );
      await changeVault(userId, (v) => ({ ...v, bank: { id: linked.id, status: linked.status } }), {
        client,
        stored: "bank",
      });
      return {
        externalRef: refOf("bank", linked.id),
        state: linked.status === "APPROVED" ? "done" : "pending",
        cancelUntil: null,
        note:
          linked.status === "APPROVED"
            ? "Alpaca's sandbox approved the test bank link."
            : "The test bank link is being checked.",
      };
    },
  };

  const funding: Connector = {
    id: ALPACA_ADAPTERS.funding,
    name: "Alpaca sandbox: funding",
    category: "own_transfer",
    capabilities: ["prefill", "act"],
    scopes: ["move_own_money"],
    reach: "sandbox",
    movesMoney: true,
    keys: KEYS,
    prefill: fundingDraft,
    // Jane's own rows only: nothing is read from Alpaca until the act.
    prepare: async (request, context) => {
      const draft = fundingDraft(request);
      await fundingCheck(draft.details, context, context.actionId);
      return draft.details;
    },
    guard: (details, context) => fundingCheck(details, context, context.actionId),
    async act(draft: ActionDraft, context: ActContext) {
      const { userId, idempotencyKey, now } = context;
      if (draft.kind === "enroll_sweep") {
        const accountId = usableAccount(await readVault(userId, { client }));
        // Alpaca's tiers by name, never their rates: a read about no one person, made here, inside
        // the grant and after every check, an AI grant's limits and the daily caps included (a
        // trial person never gets here). Several with no single default: the founders' call
        // (tierFor), so the move fails with nothing sent.
        const tier = tierFor(await forFunding.aprTiers());
        // No tier to enroll in: simulated, and nothing is sent.
        if (!tier) {
          return {
            externalRef: refOf("sim", idempotencyKey),
            state: "done",
            cancelUntil: null,
            note: SIMULATED,
          };
        }
        const status = (await forFunding.enrollSweep(accountId, tier)) ?? "PENDING_CHANGE";
        await changeVault(userId, (v) => ({ ...v, sweep: { status, key: idempotencyKey } }), {
          client,
          stored: "sweep",
        });
        return {
          externalRef: sweepRef(accountId, idempotencyKey),
          state: status === "ACTIVE" ? "done" : "pending",
          cancelUntil: null,
          note:
            status === "ACTIVE"
              ? "Alpaca's sandbox enrolled the test account."
              : "Alpaca's sandbox is enrolling the test account.",
        };
      }
      const transfer = await releaseTransfer(
        forFunding,
        userId,
        {
          key: idempotencyKey,
          direction: draft.kind === "deposit" ? "INCOMING" : "OUTGOING",
          amountCents: draft.amountCents,
        },
        { client, now },
      );
      if (transfer.status !== "COMPLETE" && transferFinished(transfer.status)) {
        throw new AlpacaError(null, "TRANSFER_REFUSED");
      }
      const done = transfer.status === "COMPLETE";
      return {
        externalRef: refOf("xfer", transfer.id),
        state: done ? "done" : "pending",
        cancelUntil: done ? null : cancelUntil(now),
        note: done ? "The sandbox transfer went through." : "Sent to Alpaca's sandbox.",
      };
    },
    // Best effort, and safe to ask twice: a transfer Alpaca closed reads as closed.
    async cancel(externalRef: string, context: ActContext) {
      const key = await keyOfTransfer(context.userId, externalRef, { client });
      return key ? closeTransfer(forFunding, context.userId, key, { client }) : false;
    },
  };

  const orders: Connector = {
    id: ALPACA_ADAPTERS.orders,
    name: "Alpaca sandbox: orders",
    category: "investing",
    capabilities: ["prefill", "act"],
    scopes: ["place_orders"],
    reach: "sandbox",
    movesMoney: false,
    trades: true,
    keys: KEYS,
    prefill: orderDraft,
    prepare: async (request, { userId, client: own }) => {
      const draft = orderDraft(request);
      usableAccount(await readVault(userId, { client: own }));
      return draft.details;
    },
    guard: async (_details, { userId, client: own }) => {
      usableAccount(await readVault(userId, { client: own }));
    },
    async act(draft: ActionDraft, context: ActContext) {
      const ticker = text(draft.details, "ticker");
      const order = {
        accountId: "",
        ticker,
        securityName: ticker,
        side: "buy" as const,
        amountCents: draft.amountCents,
      };
      let placed;
      try {
        [placed] = await brokerage.placeOrders(
          context.userId,
          { batchId: context.actionId, reason: "buy", orders: [order] },
          { client, now: context.now },
        );
      } catch (error) {
        if (!(error instanceof AlpacaError) || error.code !== "NO_ANSWER") throw error;
        // No answer, and Alpaca has no order under Jane's id yet: it may still have taken it, and
        // says never to send it again or to take it as cancelled (Broker API Trading FAQ). The move
        // waits on Alpaca under Jane's own id, which the trade stream's events carry.
        return {
          externalRef: clientOrderIdOf(context.actionId, 0, 1),
          state: "pending",
          cancelUntil: cancelUntil(context.now),
          note: NO_ANSWER_NOTE,
        };
      }
      if (!placed || placed.status === "rejected") throw new AlpacaError(null, "ORDER_REFUSED");
      return {
        // Jane's own client_order_id for it, which the trade stream's events carry.
        externalRef: placed.orderId,
        state: "pending",
        cancelUntil: cancelUntil(context.now),
        note: "Alpaca's sandbox has the buy.",
      };
    },
    // Best effort, and safe to ask twice: the order is read back by Jane's own id for it, before
    // and after the ask. Alpaca's 204 only takes the request (the order can wait in pending_cancel,
    // and a cancel can come too late), and an order can end canceled with part of it filled (Orders
    // at Alpaca): only an order Alpaca reads back as canceled with nothing filled is cancelled.
    // Anything else, the move waits on Alpaca, and the trade stream settles it (a canceled order
    // with shares bought is done there).
    async cancel(externalRef: string, context: ActContext) {
      const vault = await readVault(context.userId, { client });
      if (!vault.account) return false;
      const accountId = vault.account.id;
      const unfilled = (order: AlpacaOrder | null) =>
        order?.status === "canceled" && order.filledQty === 0;
      const order = await forOrders.orderByClientId(accountId, externalRef);
      if (!order) return false;
      if (order.status === "canceled") return unfilled(order);
      await forOrders.cancelOrder(accountId, order.id);
      return unfilled(await forOrders.orderByClientId(accountId, externalRef));
    },
  };

  return [account, funding, orders];
}
