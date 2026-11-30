import { describe, expect, it, vi } from "vitest";

// A correction that is saved is never reported as failed because the estimate could not be read
// again afterwards: the person would send it twice, and a payment would count twice.
const mocks = vi.hoisted(() => ({
  point: vi.fn(),
  load: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "u1" }) }));
vi.mock("@/lib/log", () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/tax-estimate", () => ({ loadTaxEstimate: mocks.load }));
vi.mock("./set-aside-actions", () => ({
  pointOutAction: mocks.point,
  undoPointOutAction: mocks.point,
}));

import { ladderFixAction } from "./ladder-actions";

const view = (refundCents: number) => ({
  estimate: { totalTaxCents: 1_000, refundCents },
  withholdingKnown: true,
});

describe("the ladder's fix action", () => {
  it("returns before and after when both reads work", async () => {
    mocks.point.mockResolvedValue({ ok: true, message: "Thanks." });
    mocks.load.mockResolvedValueOnce(view(100)).mockResolvedValueOnce(view(300));
    const result = await ladderFixAction(null, new FormData());
    expect(result).toMatchObject({
      ok: true,
      before: { refundCents: 100 },
      after: { refundCents: 300 },
    });
  });

  it("still says it was saved when the estimate cannot be read afterwards", async () => {
    mocks.point.mockResolvedValue({ ok: true, message: "Thanks." });
    mocks.load.mockResolvedValueOnce(view(100)).mockRejectedValueOnce(new Error("down"));
    const result = await ladderFixAction(null, new FormData());
    expect(result).toEqual({ ok: true, message: "Thanks." });
  });

  it("passes a refusal on as it is", async () => {
    mocks.point.mockResolvedValue({ ok: false, message: "Enter an amount in dollars." });
    mocks.load.mockResolvedValue(view(100));
    expect(await ladderFixAction(null, new FormData())).toEqual({
      ok: false,
      message: "Enter an amount in dollars.",
    });
  });
});
