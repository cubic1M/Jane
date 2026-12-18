import type { ConnectorCapability, ConnectorCategory, ConsentScope } from "@/config/connectors";
import type { PrismaClient } from "@/generated/prisma/client";

// What every adapter on the account is (docs/connectors.md). An adapter is a partner Jane acts
// through for the person: opening the account, moving their money between their own accounts,
// placing orders. Each says what it can do and what consent it needs; the pipeline (./pipeline.ts)
// decides whether it may, and its acting methods only work inside a grant (./gate.ts).

export type CheckContext = { userId: string; client: PrismaClient; now: Date };

// One line the person sees before saying yes: "Move to: Jane Cash", "Amount: $84.12".
export type PrefilledStep = { label: string; value: string };

// Details an adapter needs to act, stored with the move. Ids and plain values only: never a
// token, key, password, tax id, date of birth or full account number.
export type ActionDetails = Record<string, string | number | boolean | null>;

// What an adapter proposes: the steps the person checks, and the exact amount their yes is for.
export type ActionDraft = {
  // The adapter's own name for it, e.g. "move_to_cash".
  kind: string;
  // What it moves or commits, in cents; 0 for something that moves no money.
  amountCents: number;
  // One line, in the person's words: "Move $84.12 from Checking to Jane Cash".
  summary: string;
  steps: PrefilledStep[];
  details: ActionDetails;
};

// What the pipeline hands an acting method, inside the grant.
export type ActContext = {
  userId: string;
  actionId: string;
  // Sent to the partner so a retry can't act twice on their side either: from the move's id, and
  // one for `act` and another for `cancel`, so neither is answered with the other's result.
  idempotencyKey: string;
  now: Date;
  // The day it runs (YYYY-MM-DD), the person's own (src/lib/today.ts), not UTC's. For money the
  // pipeline's hold is the one undo window (CONNECTOR_HOLD_MINUTES.money, TRANSFER_DELAY_DAYS), so
  // an adapter sends it for this day and adds no delay of its own. A partner that keeps another
  // clock works its own day out from `now`.
  today: string;
  // The AI grant the move was proposed under, or null when the person proposed it.
  aiGrantId: string | null;
};

type ActResult = {
  // The partner's id for what it did, for its events and a cancel.
  externalRef: string;
  // done: finished. pending: the partner will say how it went (an event). handed_off: the last step
  // is the person's; the note says what to do.
  state: "done" | "pending" | "handed_off";
  // Until when the partner can still take it back, if it can.
  cancelUntil: Date | null;
  // What came back, in the person's words, without secrets.
  note: string;
};

// What a partner says happened to a move, read from its events (step 302): whose move it is
// about, and what happened.
export type PartnerEvent = {
  // The partner's event id, so a repeat changes nothing.
  eventId: string;
  // The ActResult.externalRef it is about.
  externalRef: string;
  // reversed: money came back after it was done. undone: something that isn't money didn't hold
  // after it was done.
  outcome: "done" | "failed" | "reversed" | "undone" | "info";
  note: string;
};

export type Connector = {
  id: string;
  name: string;
  category: ConnectorCategory;
  capabilities: readonly ConnectorCapability[];
  // Every one must be in the person's consent before anything runs, and in an AI's grant when an
  // AI proposed the move.
  scopes: readonly ConsentScope[];
  // The exact consent text for a scope in EXACT_TEXT_SCOPES, as the partner and counsel approved
  // it, with its version. Shown and stored word for word when the person agrees.
  consentText?: Partial<Record<ConsentScope, { version: string; text: string }>>;
  // What it reaches. "none": a twin that calls nobody, the only kind a trial person gets, on sample
  // data. "sandbox": a partner's sandbox, for sample people only (never a real person's data).
  // "real": a real partner, for real people only, behind every lock. None is real today.
  reach: "none" | "sandbox" | "real";
  // Whether acting moves money (a transfer). Needs REAL_MONEY_MOVEMENT to be real.
  movesMoney: boolean;
  // Whether acting places an order. Needs REAL_TRADING to be real, and an AI's proposed buy for a
  // real person waits for HUMAN_REVIEW_READY.
  trades?: boolean;
  // Set when what it prefills is a personalized investment or tax recommendation: held back from
  // real people until HUMAN_REVIEW_READY.
  recommends?: "investment" | "tax";
  // The env key names its partner reads, by name only, for /admin/connectors. A twin has none.
  keys?: readonly string[];
  // What was asked for, filled in for the person to check. Pure: no call to the partner.
  prefill?: (request: ActionDetails) => ActionDraft;
  // Checks a pure prefill can't make, against the person's own data (their accounts, an open move
  // for the same thing). `prepare` runs at plan time and returns the request prefill gets, with
  // facts from the database in place of what the caller sent. `guard` runs again at the yes and
  // just before acting. Either throws BadRequest to refuse. They read through
  // scopedFor(context.userId): never anyone else's rows.
  // actionId: the plan already made with this idempotency key, when it's asked for again.
  prepare?: (
    request: ActionDetails,
    context: CheckContext & { actionId?: string },
  ) => Promise<ActionDetails>;
  guard?: (details: ActionDetails, context: CheckContext & { actionId: string }) => Promise<void>;
  // Carries out a draft the person said yes to. Gated: only inside the pipeline's grant.
  act?: (draft: ActionDraft, context: ActContext) => Promise<ActResult>;
  // Takes it back at the partner, while ActResult.cancelUntil allows. Gated. Safe to be asked twice
  // for one move (two taps at once both reach it, with the same key): the second finds it taken back.
  cancel?: (externalRef: string, context: ActContext) => Promise<boolean>;
};

// What prefill throws for a request it can't fill in (a missing account, a move to the same
// account). The pipeline refuses it as "bad_request"; the message is for the team, never shown.
export class BadRequest extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadRequest";
  }
}

// The methods the gate guards on an adapter. On a partner's own client it guards every method but
// the reads the partner names (gatedPartner in ./gate.ts).
export const ACTING_METHODS = ["act", "cancel"] as const satisfies readonly (keyof Connector)[];
