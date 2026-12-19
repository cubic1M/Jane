import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmailSendError, sendEmail } from "./email";
import { emailFailureCode } from "./sign-in-email";

// sign-in-email's own imports, for its error codes only (as in sign-in-email.test.ts).
vi.mock("@/lib/rate-limit", () => ({ hit: vi.fn() }));
vi.mock("@/lib/ops-alerts", () => ({ recordOpsEvent: vi.fn() }));
vi.mock("next-auth", () => ({ AuthError: class AuthError extends Error {} }));

// Whether a failed send may still have gone, for each sender: callers that must never send twice
// (the agent's company email) hand off on `maybeSent`, and retry only what certainly didn't go.
// No request ever leaves these tests: fetch is a stub.

const mail = { to: "sam@example.com", subject: "Hello", text: "Hello", html: "<p>Hello</p>" };

async function failure(): Promise<EmailSendError> {
  const error = await sendEmail(mail).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(EmailSendError);
  return error as EmailSendError;
}

describe("EmailSendError.maybeSent", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Jane <hello@app.test>");
    vi.stubEnv("AGENTMAIL_API_KEY", "am_test_key");
    vi.stubEnv("AGENTMAIL_INBOX_ID", "jane-reports@agentmail.to");
    vi.stubEnv("KILL_EMAIL", "");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  describe("AgentMail", () => {
    beforeEach(() => vi.stubEnv("EMAIL_PROVIDER", "agentmail"));

    it("may have sent when it doesn't answer in time", async () => {
      fetchMock.mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));
      const error = await failure();
      expect(error.maybeSent).toBe(true);
      expect(error.message).toContain("AgentMail did not answer");
      expect(emailFailureCode(error)).toBe("EMAIL_TIMEOUT");
    });

    it("may have sent when the request fails part way, and says it failed, not that it timed out", async () => {
      fetchMock.mockRejectedValue(new TypeError("fetch failed"));
      const error = await failure();
      expect(error.maybeSent).toBe(true);
      expect(error.message).toContain("AgentMail request failed");
      expect(emailFailureCode(error)).toBe("EMAIL_FAILED");
    });

    it("may have sent on a 5xx", async () => {
      fetchMock.mockResolvedValue(new Response("upstream down", { status: 503 }));
      const error = await failure();
      expect(error.maybeSent).toBe(true);
      expect(error.message).toContain("AgentMail rejected the email (503)");
    });

    it("didn't send on a 4xx", async () => {
      fetchMock.mockResolvedValue(new Response("bad address", { status: 422 }));
      const error = await failure();
      expect(error.maybeSent).toBe(false);
      expect(error.message).toContain("AgentMail rejected the email (422)");
    });

    it("didn't send when it isn't set up", async () => {
      vi.stubEnv("AGENTMAIL_INBOX_ID", "");
      expect((await failure()).maybeSent).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("didn't send when email is paused", async () => {
    vi.stubEnv("KILL_EMAIL", "1");
    const error = await failure();
    expect(error.maybeSent).toBe(false);
    expect(error.message).toContain("KILL_EMAIL");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("didn't send when Resend isn't set up", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const error = await failure();
    expect(error.maybeSent).toBe(false);
    expect(error.message).toContain("must be set");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
