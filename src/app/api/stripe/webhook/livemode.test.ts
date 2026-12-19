import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/membership/service", () => ({ recordPaidMembership: vi.fn(async () => true) }));

import { recordPaidMembership } from "@/lib/membership/service";
import { POST } from "./route";

// Live payments only (spec step 299): Gate 1's #5 counts founding members who paid for real, so a
// test-mode event is acknowledged and never recorded. Stripe's Event object says: "If the object
// exists in live mode, the value is `true`. Otherwise, the value is `false`, including for objects
// in a sandbox." (https://docs.stripe.com/api/events/object)

const signed = (event: object) => {
  const body = JSON.stringify({
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_1",
        client_reference_id: "u1",
        amount_total: 4900,
        payment_status: "paid",
      },
    },
    ...event,
  });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", "whsec_test").update(`${t}.${body}`).digest("hex");
  return new Request("http://localhost/api/stripe/webhook", {
    method: "POST",
    body,
    headers: { "stripe-signature": `t=${t},v1=${v1}` },
  });
};

describe("a paid checkout from Stripe", () => {
  beforeEach(() => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test");
    vi.mocked(recordPaidMembership).mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("is recorded when it is live", async () => {
    const response = await POST(signed({ livemode: true }));
    expect(response.status).toBe(200);
    expect(recordPaidMembership).toHaveBeenCalledWith({
      id: "cs_1",
      userId: "u1",
      amountCents: 4900,
    });
  });

  it("is acknowledged and not recorded in test mode, either way it was paid", async () => {
    for (const type of ["checkout.session.completed", "checkout.session.async_payment_succeeded"]) {
      const response = await POST(signed({ type, livemode: false }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ received: true });
    }
    expect(recordPaidMembership).not.toHaveBeenCalled();
  });

  it("is recorded as before when the event doesn't say", async () => {
    await POST(signed({}));
    expect(recordPaidMembership).toHaveBeenCalledTimes(1);
  });

  it("still checks the signature before anything else", async () => {
    const request = signed({ livemode: false });
    const forged = new Request(request.url, {
      method: "POST",
      body: await request.text(),
      headers: { "stripe-signature": "t=1,v1=00" },
    });
    expect((await POST(forged)).status).toBe(400);
    expect(recordPaidMembership).not.toHaveBeenCalled();
  });
});
