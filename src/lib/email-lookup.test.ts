import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wasEmailSent } from "./email-lookup";

// Asking a provider whether it sent an email. No request leaves these tests: fetch is a stub that
// answers by address, so what is asked of each provider is read back from the calls.

const since = new Date("2026-12-09T10:00:00Z");
const lookup = { tag: "act_1_1", to: "help@acme.example", since };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function answers(routes: Record<string, unknown>) {
  return vi.fn(async (url: string, _init?: RequestInit) => {
    const found = Object.entries(routes).find(([path]) => url.includes(path));
    return found ? json(found[1]) : json({ message: "no such thing" }, 404);
  });
}

describe("asking Resend", () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    globalThis.fetch = originalFetch;
  });
  const use = (fn: ReturnType<typeof vi.fn>) => (globalThis.fetch = fn as unknown as typeof fetch);
  const tagged = (value: string) => ({ tags: [{ name: "agent_send", value }] });

  it("finds the email by the tag, opening only mail to the same address", async () => {
    const fetchMock = answers({
      "/emails?limit=100": {
        has_more: false,
        data: [
          { id: "e_other", to: ["someone@else.example"], created_at: "2026-12-09T10:02:00Z" },
          { id: "e_ours", to: ["Help <help@acme.example>"], created_at: "2026-12-09T10:01:00Z" },
        ],
      },
      "/emails/e_ours": tagged("act_1_1"),
    });
    use(fetchMock);
    expect(await wasEmailSent({ ...lookup, via: "resend" })).toBe(true);
    const urls = fetchMock.mock.calls.map((c) => c[0] as string);
    expect(urls).toEqual([
      "https://api.resend.com/emails?limit=100",
      "https://api.resend.com/emails/e_ours",
    ]);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: "GET", redirect: "error" });
  });

  it("is not found when the same address has only other mail (another send of the case)", async () => {
    use(
      answers({
        "/emails?limit=100": {
          has_more: false,
          data: [{ id: "e_1", to: ["help@acme.example"], created_at: "2026-12-09T10:01:00Z" }],
        },
        "/emails/e_1": tagged("act_1_0"),
      }),
    );
    expect(await wasEmailSent({ ...lookup, via: "resend" })).toBe(false);
  });

  it("stops at mail older than the send began, and never reads further back", async () => {
    const fetchMock = answers({
      "/emails?limit=100": {
        has_more: true,
        data: [{ id: "e_old", to: ["help@acme.example"], created_at: "2026-12-09T09:00:00Z" }],
      },
    });
    use(fetchMock);
    expect(await wasEmailSent({ ...lookup, via: "resend" })).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reads on through pages by the last id, up to a limit, and reads a date it can't parse as unknown", async () => {
    const page = (id: string) => ({
      has_more: true,
      data: [{ id, to: ["x@y.example"], created_at: "not a date" }],
    });
    const fetchMock = vi.fn(async (_url: string) => json(page(`e_${fetchMock.mock.calls.length}`)));
    use(fetchMock);
    expect(await wasEmailSent({ ...lookup, via: "resend" })).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(fetchMock.mock.calls[1]![0]).toContain("after=e_1");
  });

  it("fails, so the job tries again, when Resend can't be asked", async () => {
    use(vi.fn(async () => json({ message: "slow down" }, 429)));
    await expect(wasEmailSent({ ...lookup, via: "resend" })).rejects.toThrow("(429)");
    vi.stubEnv("RESEND_API_KEY", "");
    await expect(wasEmailSent({ ...lookup, via: "resend" })).rejects.toThrow("RESEND_API_KEY");
  });
});

describe("asking AgentMail", () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => {
    vi.stubEnv("AGENTMAIL_API_KEY", "am_test_key");
    vi.stubEnv("AGENTMAIL_INBOX_ID", "jane@agentmail.to");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    globalThis.fetch = originalFetch;
  });
  const use = (fn: ReturnType<typeof vi.fn>) => (globalThis.fetch = fn as unknown as typeof fetch);

  it("lists its own inbox by the label and from just before the send began", async () => {
    const fetchMock = vi.fn(async (_url: string) =>
      json({ count: 1, messages: [{ message_id: "m1", labels: ["sent", "act_1_1"] }] }),
    );
    use(fetchMock);
    expect(await wasEmailSent({ ...lookup, via: "agentmail" })).toBe(true);
    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.origin + url.pathname).toBe(
      "https://api.agentmail.to/v0/inboxes/jane%40agentmail.to/messages",
    );
    expect(url.searchParams.getAll("labels")).toEqual(["act_1_1"]);
    expect(url.searchParams.get("after")).toBe("2026-12-09T09:55:00.000Z");
  });

  it("is not found when nothing carries the label, or what comes back doesn't", async () => {
    use(vi.fn(async () => json({ count: 0, messages: [] })));
    expect(await wasEmailSent({ ...lookup, via: "agentmail" })).toBe(false);
    use(vi.fn(async () => json({ messages: [{ message_id: "m2", labels: ["sent"] }] })));
    expect(await wasEmailSent({ ...lookup, via: "agentmail" })).toBe(false);
  });

  it("fails, so the job tries again, when AgentMail can't be asked", async () => {
    use(vi.fn(async () => json({}, 500)));
    await expect(wasEmailSent({ ...lookup, via: "agentmail" })).rejects.toThrow("(500)");
  });
});
