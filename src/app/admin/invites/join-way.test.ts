import { beforeEach, describe, expect, it, vi } from "vitest";

// The sign-up page's own way in (/join) is listed with the team's codes, and its "Turn off" is how a
// founder closes it without a deploy.
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ hit: vi.fn() }));
vi.mock("@/lib/invite-email", () => ({ emailInvite: vi.fn() }));
vi.mock("@/lib/invites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/invites")>()),
  revokeInviteCode: vi.fn(),
}));

import { form } from "@/lib/__fixtures__/form";
import { logAudit } from "@/lib/audit";
import { JOIN_PLACE_CODE, revokeInviteCode } from "@/lib/invites";
import { requireAdmin } from "@/lib/session";
import { revokeInvite } from "./actions";

describe("turning off the sign-up page's way in", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireAdmin).mockResolvedValue({ id: "admin_1", role: "admin" } as never);
    vi.mocked(revokeInviteCode).mockResolvedValue({ id: "inv_join" });
  });

  it("turns it off and writes that down", async () => {
    await revokeInvite(form({ code: JOIN_PLACE_CODE }));
    expect(revokeInviteCode).toHaveBeenCalledWith(JOIN_PLACE_CODE);
    expect(logAudit).toHaveBeenCalledWith({ type: "admin", id: "admin_1" }, "invite_code_revoked", {
      type: "invite_code",
      id: "inv_join",
    });
  });

  it("still reads any other code as typed codes are read", async () => {
    await revokeInvite(form({ code: "abcd efgh jkmn" }));
    expect(revokeInviteCode).toHaveBeenCalledWith("ABCD-EFGH-JKMN");
    vi.mocked(revokeInviteCode).mockClear();
    await revokeInvite(form({ code: "join page" }));
    expect(revokeInviteCode).not.toHaveBeenCalled();
  });

  it("is a founder's alone", async () => {
    vi.mocked(requireAdmin).mockRejectedValue(new Error("notFound"));
    await expect(revokeInvite(form({ code: JOIN_PLACE_CODE }))).rejects.toThrow("notFound");
    expect(revokeInviteCode).not.toHaveBeenCalled();
  });
});
