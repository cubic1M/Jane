import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  hit: vi.fn(),
  addBill: vi.fn(),
  retryBill: vi.fn(),
  deleteBill: vi.fn(),
  noteInterest: vi.fn(),
  billStatus: vi.fn(),
  trackQuietly: vi.fn(),
  jobAfter: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/rate-limit", () => ({ hit: mocks.hit }));
vi.mock("@/lib/bills/upload", () => ({ addBill: mocks.addBill, retryBill: mocks.retryBill }));
vi.mock("@/lib/bills/delete", () => ({ deleteBill: mocks.deleteBill }));
vi.mock("@/lib/bills/view", () => ({
  noteInterest: mocks.noteInterest,
  billStatus: mocks.billStatus,
}));
vi.mock("@/lib/track-quietly", () => ({ trackQuietly: mocks.trackQuietly }));
vi.mock("./job-after", () => ({ jobAfter: mocks.jobAfter }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

import { STATEMENT_TRIAL_ID_PREFIX } from "@/config/trial";
import { STATEMENT_TRIAL_NO_DOCUMENTS } from "@/config/statement-trial";
import { handleBill, removeBill, reportViewed, tryAgain, uploadBill } from "./actions";

const PDF = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2, 3])], "bill.pdf", {
  type: "application/pdf",
});
const form = (file?: File) => {
  const data = new FormData();
  if (file) data.set("file", file);
  return data;
};

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  vi.stubEnv("BUSINESS", "1");
  mocks.requireUser.mockResolvedValue({ id: "user_1" });
  mocks.hit.mockResolvedValue({ ok: true });
});

describe("while the bill check is off", () => {
  it.each([
    ["uploadBill", () => uploadBill(null, form(PDF))],
    ["tryAgain", () => tryAgain("bill_1")],
    ["removeBill", () => removeBill("bill_1")],
    ["handleBill", () => handleBill("bill_1", null)],
    // It refuses too, not returns quietly: the access proof runs with the check off and calls it as nobody.
    ["reportViewed", () => reportViewed("bill_1")],
  ])("%s is a 404 and does nothing", async (_, call) => {
    vi.stubEnv("BUSINESS", "");
    await expect(call()).rejects.toThrow("NOT_FOUND");
    expect(mocks.addBill).not.toHaveBeenCalled();
    expect(mocks.retryBill).not.toHaveBeenCalled();
    expect(mocks.deleteBill).not.toHaveBeenCalled();
    expect(mocks.noteInterest).not.toHaveBeenCalled();
    expect(mocks.trackQuietly).not.toHaveBeenCalled();
  });
});

describe("uploadBill", () => {
  it("sends the file to the upload, starts the read, and goes to the bill's page", async () => {
    mocks.addBill.mockResolvedValue({ ok: true, id: "bill_9", existing: false, jobId: "job_1" });
    await expect(uploadBill(null, form(PDF))).rejects.toThrow("REDIRECT /business/bills/bill_9");
    expect(mocks.addBill).toHaveBeenCalledWith("user_1", {
      file: { name: "bill.pdf", type: "application/pdf", size: PDF.size },
      bytes: expect.any(Uint8Array),
    });
    expect(mocks.jobAfter).toHaveBeenCalledWith("job_1");
  });

  it("opens the first bill, without a second read, when the file is already there", async () => {
    mocks.addBill.mockResolvedValue({ ok: true, id: "bill_1", existing: true, jobId: null });
    await expect(uploadBill(null, form(PDF))).rejects.toThrow("REDIRECT /business/bills/bill_1");
    expect(mocks.jobAfter).toHaveBeenCalledWith(null);
  });

  it("says why when the upload is refused", async () => {
    mocks.addBill.mockResolvedValue({ ok: false, error: "That file is empty." });
    expect(await uploadBill(null, form(PDF))).toEqual({
      ok: false,
      message: "That file is empty.",
    });
  });

  it("needs a file, and stops one that is too big before it is read", async () => {
    expect(await uploadBill(null, form())).toEqual({ ok: false, message: "Choose a file." });
    expect(await uploadBill(null, form(new File([], "a.pdf")))).toEqual({
      ok: false,
      message: "Choose a file.",
    });
    const big = new File([new Uint8Array(4 * 1024 * 1024 + 1)], "big.pdf", {
      type: "application/pdf",
    });
    expect(await uploadBill(null, form(big))).toMatchObject({
      ok: false,
      message: expect.stringContaining("4 MB"),
    });
    expect(mocks.addBill).not.toHaveBeenCalled();
  });

  it("is rate limited", async () => {
    mocks.hit.mockResolvedValue({ ok: false });
    expect(await uploadBill(null, form(PDF))).toMatchObject({ ok: false });
    expect(mocks.hit).toHaveBeenCalledWith("businessBills", "user_1");
    expect(mocks.addBill).not.toHaveBeenCalled();
  });

  it("is not for a temporary try of Jane", async () => {
    mocks.requireUser.mockResolvedValue({ id: `${STATEMENT_TRIAL_ID_PREFIX}abc` });
    expect(await uploadBill(null, form(PDF))).toEqual({
      ok: false,
      message: STATEMENT_TRIAL_NO_DOCUMENTS,
    });
    expect(mocks.addBill).not.toHaveBeenCalled();
  });
});

describe("the other actions act as the signed-in person only", () => {
  it("tryAgain tries again as them and goes back to the bill", async () => {
    mocks.retryBill.mockResolvedValue({ ok: true, jobId: "job_2" });
    await expect(tryAgain("bill_1")).rejects.toThrow("REDIRECT /business/bills/bill_1");
    expect(mocks.retryBill).toHaveBeenCalledWith("user_1", "bill_1");
    expect(mocks.jobAfter).toHaveBeenCalledWith("job_2");
  });

  it("removeBill deletes as them and goes to the list", async () => {
    await expect(removeBill("bill_1")).rejects.toThrow("REDIRECT /business");
    expect(mocks.deleteBill).toHaveBeenCalledWith("user_1", "bill_1");
  });

  it("handleBill notes interest and writes one analytics event with the finding's code, and nothing else", async () => {
    mocks.noteInterest.mockResolvedValue(true);
    expect(await handleBill("bill_1", "company_fee")).toEqual({
      ok: true,
      message: "Thanks. Jane has noted it.",
    });
    expect(mocks.noteInterest).toHaveBeenCalledWith("user_1", "bill_1", expect.any(Date));
    expect(mocks.trackQuietly).toHaveBeenCalledTimes(1);
    expect(mocks.trackQuietly).toHaveBeenCalledWith("user_1", "business_handle_clicked", {
      code: "company_fee",
    });
    for (const other of [mocks.addBill, mocks.retryBill, mocks.deleteBill, mocks.jobAfter]) {
      expect(other).not.toHaveBeenCalled();
    }
  });

  it("handleBill records no code it does not know, and nothing for a bill that is not theirs", async () => {
    mocks.noteInterest.mockResolvedValue(true);
    await handleBill("bill_1", "a made up code");
    expect(mocks.trackQuietly).toHaveBeenCalledWith("user_1", "business_handle_clicked", {
      code: null,
    });
    mocks.trackQuietly.mockClear();
    mocks.noteInterest.mockResolvedValue(false);
    expect(await handleBill("bill_2", "late_fee")).toMatchObject({ ok: false });
    expect(mocks.trackQuietly).not.toHaveBeenCalled();
  });

  it("reportViewed counts a view of their own bill only", async () => {
    mocks.billStatus.mockResolvedValue({ status: "read", reason: null });
    await reportViewed("bill_1");
    expect(mocks.trackQuietly).toHaveBeenCalledWith("user_1", "business_report_viewed");
    mocks.trackQuietly.mockClear();
    mocks.billStatus.mockResolvedValue(null);
    await reportViewed("bill_2");
    expect(mocks.trackQuietly).not.toHaveBeenCalled();
  });
});
