import { gatedPartner, grantedMove } from "../gate";
import type { ActContext, ActionDetails, ActionDraft, Connector } from "../types";

// Fake adapters for the permission core's own tests, never registered outside them. Each records
// the calls that reached it, and none calls anybody:
// - fakeConnector: pretends to be a real partner that moves money (every lock must be open);
// - fakeSandbox: a partner's sandbox, for sample people (standing in for step 302's Alpaca);
// - fakeTwin: calls nobody at all, the only kind a trial person gets on sample data;
// - fakePartner: a partner's own client behind the lock: every method needs a grant but the one
//   read it names.

export type FakeCalls = { act: ActContext[]; cancel: string[] };

const draftOf = (details: ActionDetails): ActionDraft => {
  const cents = typeof details.amountCents === "number" ? details.amountCents : 0;
  const to = String(details.to ?? "Savings");
  return {
    kind: "move_own_money",
    amountCents: cents,
    summary: `Move $${(cents / 100).toFixed(2)} to ${to}`,
    steps: [
      { label: "Move to", value: to },
      { label: "Amount", value: `$${(cents / 100).toFixed(2)}` },
    ],
    details,
  };
};

export function fakeConnector(overrides: Partial<Connector> = {}): {
  connector: Connector;
  calls: FakeCalls;
} {
  const calls: FakeCalls = { act: [], cancel: [] };
  const connector: Connector = {
    id: "fake_transfers",
    name: "Fake Transfers",
    category: "own_transfer",
    capabilities: ["prefill", "act"],
    scopes: ["move_own_money"],
    reach: "real",
    movesMoney: true,
    prefill: draftOf,
    act: async (_draft, context) => {
      calls.act.push(context);
      return {
        externalRef: `ext_${context.actionId}`,
        state: "pending",
        cancelUntil: null,
        note: "Sent",
      };
    },
    cancel: async (externalRef) => {
      calls.cancel.push(externalRef);
      return true;
    },
    ...overrides,
  };
  return { connector, calls };
}

export const fakeSandbox = (overrides: Partial<Connector> = {}) =>
  fakeConnector({
    id: "fake_sandbox",
    name: "Fake Sandbox",
    reach: "sandbox",
    keys: ["ALPACA_BROKER_KEY_ID", "ALPACA_BROKER_SECRET_KEY"],
    ...overrides,
  });

export const fakeTwin = (overrides: Partial<Connector> = {}) =>
  fakeConnector({ id: "fake_twin", name: "Fake Twin", reach: "none", ...overrides });

// A partner's own client (step 302's Alpaca, in shape only): acting methods that work only inside
// a grant naming the partner, each using the move's id from it as its idempotency key, and a read,
// named as one, that needs no grant.
export function fakePartner() {
  const sent: { method: string; idempotencyKey: string }[] = [];
  const act = (method: string) => async () => {
    const { actionId } = grantedMove("fake_partner");
    sent.push({ method, idempotencyKey: `jane_${actionId}` });
    return { ref: `${method}_${actionId}` };
  };
  const client = {
    openAccount: act("openAccount"),
    linkBank: act("linkBank"),
    releaseTransfer: act("releaseTransfer"),
    cancelTransfer: act("cancelTransfer"),
    enrollSweep: act("enrollSweep"),
    placeOrder: act("placeOrder"),
    cancelOrder: act("cancelOrder"),
    async accountStatus() {
      return "ACTIVE";
    },
  };
  const partner = gatedPartner("fake_partner", client, { reads: ["accountStatus"] });
  return { partner, sent };
}
