import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/agent/run", () => ({
  handleReply: vi.fn(async () => "acted"),
  runNextFor: vi.fn(async () => undefined),
}));

import { handleReply, runNextFor } from "@/lib/agent/run";
import { POST } from "./route";

// A reply that is acted on runs what it calls for in the same request.

const TO = `reply+${"b".repeat(32)}@agent.jane.test`;
const post = () =>
  POST(
    new Request("https://app.example.com/api/agent/inbound", {
      method: "POST",
      headers: { authorization: "Bearer inbound-secret" },
      body: JSON.stringify({ to: TO, from: "a@b.example", subject: "Re", text: "Done." }),
    }),
  );

describe("what an arriving reply calls for", () => {
  beforeEach(() => {
    vi.stubEnv("AGENT_INBOUND_SECRET", "inbound-secret");
    vi.mocked(handleReply).mockReset();
    vi.mocked(handleReply).mockResolvedValue("acted");
    vi.mocked(runNextFor).mockClear();
  });

  it("runs in the request that brought it", async () => {
    expect((await post()).status).toBe(200);
    expect(runNextFor).toHaveBeenCalledWith(TO);
  });

  it("doesn't run for a reply that changed nothing", async () => {
    vi.mocked(handleReply).mockResolvedValueOnce("kept");
    await post();
    expect(runNextFor).not.toHaveBeenCalled();
  });

  it("failing doesn't fail the delivery: the work stays queued", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(runNextFor).mockRejectedValueOnce(new Error("down"));
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: "acted" });
  });
});
