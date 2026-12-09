import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmailSendError, emailProvider, sendEmail, sendTag } from "./email";

// The mark an agent email goes out with, so a send whose answer was lost can be found again
// (src/lib/email-lookup.ts), and which failures say the email may be out there. No request leaves
// these tests: fetch is a stub.

const mail = { to: "help@acme.example", subject: "Hello", text: "Hi", html: "<p>Hi</p>" };

describe("the tag on an agent email", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Jane <hello@app.test>");
    vi.stubEnv("AGENTMAIL_API_KEY", "am_test_key");
    vi.stubEnv("AGENTMAIL_INBOX_ID", "jane@agentmail.to");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("cuts a send's key down to what Resend allows in a tag", () => {
    expect(sendTag("ckx1abc:1:2")).toBe("ckx1abc_1_2");
    expect(sendTag("a b/c")).toBe("a_b_c");
    expect(sendTag("x".repeat(300))).toHaveLength(256);
  });

  it("goes to Resend as a tag, and only when there is one", async () => {
    fetchMock.mockResolvedValue(new Response('{"id":"re_1"}', { status: 200 }));
    await sendEmail({ ...mail, tag: "k_1_1" });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).tags).toEqual([
      { name: "agent_send", value: "k_1_1" },
    ]);
    await sendEmail(mail);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).not.toHaveProperty("tags");
  });

  it("goes to AgentMail as a label, and only when there is one", async () => {
    vi.stubEnv("EMAIL_PROVIDER", "agentmail");
    expect(emailProvider()).toBe("agentmail");
    fetchMock.mockResolvedValue(new Response('{"message_id":"m1"}', { status: 200 }));
    await sendEmail({ ...mail, tag: "k_1_1" });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).labels).toEqual(["k_1_1"]);
    await sendEmail(mail);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).not.toHaveProperty("labels");
  });

  it("tells a plain no from a send that may have gone out, for AgentMail too", async () => {
    vi.stubEnv("EMAIL_PROVIDER", "agentmail");
    const failure = async () => sendEmail(mail).catch((error: unknown) => error);

    fetchMock.mockResolvedValue(new Response("bad address", { status: 422 }));
    expect(await failure()).toMatchObject({ name: "EmailSendError", maybeSent: false });

    fetchMock.mockResolvedValue(new Response("down", { status: 503 }));
    expect(await failure()).toMatchObject({ maybeSent: true });

    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const none = await failure();
    expect(none).toBeInstanceOf(EmailSendError);
    expect(none).toMatchObject({ maybeSent: true });
  });

  it("is Resend unless EMAIL_PROVIDER says otherwise", () => {
    expect(emailProvider()).toBe("resend");
    vi.stubEnv("EMAIL_PROVIDER", "resend");
    expect(emailProvider()).toBe("resend");
  });
});
