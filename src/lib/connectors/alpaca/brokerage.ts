import { ALPACA_ADAPTERS } from "@/config/connectors";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  refuseCrypto,
  simulatedBrokerage,
  type BrokeragePartner,
  type Confirmation,
  type OrderRequest,
} from "@/lib/brokerage/partner";
import { db as defaultClient } from "@/lib/db";
import { NoGrant, grantedMove } from "../gate";
import { orderBody, type AlpacaSandbox } from "./api";
import { readVault } from "./vault";

// Orders at Alpaca's sandbox behind Jane's brokerage interface (spec step 133's BrokeragePartner):
// a buy by dollar amount, a market order for the day, with a client_order_id from the move's id, so
// a retry finds the order instead of buying twice. Crypto is refused first, as with every partner
// (spec step 161); a deposit is refused too, since at Alpaca it is a transfer (./rail.ts), and a
// sell isn't built. Alpaca takes an order and fills it later (after the close, the next trading
// day), so what comes back is pending; the trade stream says how it went (./events.ts). With no
// answer and no order found under Jane's id, placeOrder's NO_ANSWER comes through as it is: the
// orders adapter keeps that move waiting on Alpaca, never sent again (./connector.ts).
//
// brokeragePartner() keeps returning simulatedBrokerage: tests and a founder's sandbox run hand this
// in, inside step 309's grant for the orders adapter, which the pipeline alone opens. Nothing is
// written to brokerage_orders: those rows are the simulated partner's, for accounts in Jane.

export class NotAnOrder extends Error {
  constructor(readonly side: OrderRequest["side"]) {
    super(
      side === "deposit"
        ? "A deposit at Alpaca is a transfer, not an order."
        : "Only buys are built for Alpaca's sandbox.",
    );
    this.name = "NotAnOrder";
  }
}

// The client_order_id of the move's nth order: the pipeline's own key for the move, so the trade
// stream's events find it.
export const clientOrderIdOf = (actionId: string, index: number, of: number) =>
  of === 1 ? `jane_${actionId}` : `jane_${actionId}_${index}`;

export function alpacaSandboxBrokerage({
  alpaca,
  client: defaultOf = defaultClient,
}: {
  // The orders adapter's client: its acting calls need the grant naming that adapter.
  alpaca: AlpacaSandbox;
  client?: PrismaClient;
}): BrokeragePartner {
  return {
    name: "Alpaca sandbox",
    // The sandbox's simulated fills: screens say no real money moves.
    simulated: true,
    // An estimate for screens, as the simulated partner gives it: Alpaca sets the price at the fill.
    priceOf: (ticker, options) => simulatedBrokerage.priceOf(ticker, options),
    async placeOrders(userId, { orders }, { client = defaultOf }) {
      // Before anything else, and before any call to Alpaca.
      refuseCrypto(orders);
      const other = orders.find((order) => order.side !== "buy");
      if (other) throw new NotAnOrder(other.side);
      // The lock checks the adapter (and the trial rule), not whose money this is: this does.
      const { actionId, userId: granted } = grantedMove(ALPACA_ADAPTERS.orders);
      if (granted !== userId) throw new NoGrant(ALPACA_ADAPTERS.orders, "for someone else's move");
      const vault = await readVault(userId, { client });
      if (!vault.account) throw new Error("Alpaca's sandbox: no test account to buy in");
      const accountId = vault.account.id;
      const confirmations: Confirmation[] = [];
      for (const [index, order] of orders.entries()) {
        const clientOrderId = clientOrderIdOf(actionId, index, orders.length);
        const placed = await alpaca.placeOrder(
          accountId,
          orderBody({ symbol: order.ticker, amountCents: order.amountCents, clientOrderId }),
        );
        confirmations.push({
          ...order,
          // Jane's own id for it: Alpaca's stays at Alpaca.
          orderId: clientOrderId,
          status: placed.status === "rejected" ? "rejected" : "pending",
          quantity: 0,
          priceCents: 0,
          confirmation: null,
          filledAt: null,
        });
      }
      return confirmations;
    },
  };
}
