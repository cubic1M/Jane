import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  hit: vi.fn(),
  retryBill: vi.fn(),
  jobAfter: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/rate-limit", () => ({ hit: mocks.hit }));
vi.mock("@/lib/bills/upload", () => ({ addBill: vi.fn(), retryBill: mocks.retryBill }));
vi.mock("@/lib/bills/delete", () => ({ deleteBill: vi.fn() }));
vi.mock("@/lib/bills/view", () => ({ noteInterest: vi.fn(), billStatus: vi.fn() }));
vi.mock("@/lib/track-quietly", () => ({ trackQuietly: vi.fn() }));
vi.mock("./job-after", () => ({ jobAfter: mocks.jobAfter }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

import { tryAgain } from "./actions";

// F14: "Try again" sends the whole bill to Claude again, so it counts against the same limit as a new
// bill, and says so when the limit is reached.

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  vi.stubEnv("BUSINESS", "1");
  mocks.requireUser.mockResolvedValue({ id: "user_1" });
  mocks.hit.mockResolvedValue({ ok: true });
});

describe("tryAgain", () => {
  it("counts a retry in the same limit as an upload, for the signed-in person", async () => {
    mocks.retryBill.mockResolvedValue({ ok: true, jobId: "job_2" });
    await expect(tryAgain("bill_1")).rejects.toThrow("REDIRECT /business/bills/bill_1");
    expect(mocks.hit).toHaveBeenCalledWith("businessBills", "user_1");
    expect(mocks.retryBill).toHaveBeenCalledWith("user_1", "bill_1");
    expect(mocks.jobAfter).toHaveBeenCalledWith("job_2");
  });

  it("sends nothing to Claude, and says so on the bill's page, past the limit", async () => {
    mocks.hit.mockResolvedValue({ ok: false });
    await expect(tryAgain("bill_1")).rejects.toThrow("REDIRECT /business/bills/bill_1?busy=1");
    expect(mocks.retryBill).not.toHaveBeenCalled();
    expect(mocks.jobAfter).not.toHaveBeenCalled();
  });

  it("is a 404 while the bill check is off, before it counts anything", async () => {
    vi.stubEnv("BUSINESS", "");
    await expect(tryAgain("bill_1")).rejects.toThrow("NOT_FOUND");
    expect(mocks.hit).not.toHaveBeenCalled();
  });
});
