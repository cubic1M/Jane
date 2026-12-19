import { NextResponse } from "next/server";
import { recordPaidMembership } from "@/lib/membership/service";
import { verifyStripeSignature } from "@/lib/membership/stripe";

type CheckoutSession = {
  id?: unknown;
  client_reference_id?: unknown;
  amount_total?: unknown;
  payment_status?: unknown;
};

const PAID_EVENTS = new Set<unknown>([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
]);

// Stripe's webhook. Nothing is read or changed until the signature checks out.
export async function POST(request: Request) {
  const rawBody = await request.text();
  if (!verifyStripeSignature(rawBody, request.headers.get("stripe-signature"))) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  let event: { type?: unknown; livemode?: unknown; data?: { object?: CheckoutSession } };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Live payments only (spec step 299: Gate 1's #5 counts founding members who paid for real). A
  // test-mode event is acknowledged and ignored, never recorded; nothing is stored about it. Stripe's
  // Event object, livemode (https://docs.stripe.com/api/events/object, no date shown): "If the
  // object exists in live mode, the value is `true`. Otherwise, the value is `false`, including for
  // objects in a sandbox." An event that doesn't say is handled as before.
  if (event.livemode === false) return NextResponse.json({ received: true });

  // A payment method that takes days completes the checkout unpaid and says when the money is in.
  const session = event.data?.object;
  if (
    PAID_EVENTS.has(event.type) &&
    session?.payment_status === "paid" &&
    typeof session.id === "string" &&
    typeof session.client_reference_id === "string"
  ) {
    await recordPaidMembership({
      id: session.id,
      userId: session.client_reference_id,
      amountCents: typeof session.amount_total === "number" ? session.amount_total : null,
    });
  }
  return NextResponse.json({ received: true });
}
