import { describe, expect, it, vi } from "vitest";
import { isRetryableAbort, retryOnceOnAbort } from "./retry-write";

const deadlock = () =>
  Object.assign(new Error("Transaction failed due to a write conflict or a deadlock"), {
    code: "P2034",
  });

describe("retryOnceOnAbort", () => {
  it("knows a deadlock, a serialization failure and Prisma's wrapper of them", () => {
    expect(isRetryableAbort(deadlock())).toBe(true);
    expect(isRetryableAbort(new Error("deadlock detected"))).toBe(true);
    expect(
      isRetryableAbort({ meta: { driverAdapterError: { cause: { originalCode: "40001" } } } }),
    ).toBe(true);
    expect(isRetryableAbort(new Error("could not serialize access due to concurrent update"))).toBe(
      true,
    );
  });

  it("does not retry other faults", async () => {
    expect(
      isRetryableAbort(new Error("A bank account in this link belongs to another person")),
    ).toBe(false);
    expect(isRetryableAbort(null)).toBe(false);
    const run = vi.fn().mockRejectedValue(new Error("Plaid item was replaced"));
    await expect(retryOnceOnAbort(run)).rejects.toThrow("replaced");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("runs the write once more after one abort and returns its result", async () => {
    const run = vi.fn().mockRejectedValueOnce(deadlock()).mockResolvedValueOnce("saved");
    await expect(retryOnceOnAbort(run)).resolves.toBe("saved");
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("fails on a second abort, with the second error", async () => {
    const run = vi.fn().mockRejectedValue(deadlock());
    await expect(retryOnceOnAbort(run)).rejects.toThrow("deadlock");
    expect(run).toHaveBeenCalledTimes(2);
  });
});
