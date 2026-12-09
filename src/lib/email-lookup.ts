import { OUTSIDE_CALL_TIMEOUT_MS } from "@/config/outside-calls";
import { SEND_TAG_NAME, type EmailProvider } from "@/lib/email";

// Asking a mail provider whether it sent an email whose answer we never saw (a process lost between
// the provider accepting it and the case saying so). Read from each provider's own API reference,
// 2026-12-09:
//
// Resend has no lookup by idempotency key or by tag. Its list (GET /emails: limit up to 100,
// after/before cursors, newest first, no filters) gives id, to, subject and created_at, and a
// single email (GET /emails/:id) gives its tags. So: the list is read back to the moment the send
// began, and each email to the same recipient is opened for the tag. The docs say nothing on how
// soon a just-accepted email shows in the list, or how far back it reaches.
//
// AgentMail has no idempotency key at all. Its message list (GET /v0/inboxes/{id}/messages) filters
// by label and by time, and a send takes labels. The docs don't say that a sent message is listed
// at once, or that it is listed at all.
//
// So a "yes" here is proof, and a "no" is only "not found": neither provider documents that its
// list is complete. The caller treats "no" as "can't say" and never as "not sent".

const RESEND_EMAILS = "https://api.resend.com/emails";
const AGENTMAIL_INBOXES = "https://api.agentmail.to/v0/inboxes";

// Pages of 100 read before giving up, and how far before the send began an email may be dated.
const RESEND_PAGES = 5;
const SLACK_MS = 5 * 60 * 1000;

export type SentLookup = {
  via: EmailProvider;
  // The tag the email went out with (sendTag of its key).
  tag: string;
  // Who it was written to, and when the send began.
  to: string;
  since: Date;
};

async function getJson(url: string, apiKey: string): Promise<unknown> {
  const response = await fetch(url, {
    method: "GET",
    signal: AbortSignal.timeout(OUTSIDE_CALL_TIMEOUT_MS),
    redirect: "error",
    headers: { authorization: `Bearer ${apiKey}` },
  });
  // Not an answer to the question: the caller's job tries again.
  if (!response.ok) throw new Error(`The mail provider's lookup failed (${response.status})`);
  return response.json();
}

type ResendItem = { id?: unknown; to?: unknown; created_at?: unknown };

async function inResend({ tag, to, since }: SentLookup): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error("RESEND_API_KEY must be set");
  const earliest = since.getTime() - SLACK_MS;
  const wanted = to.toLowerCase();
  let after: string | null = null;
  for (let page = 0; page < RESEND_PAGES; page++) {
    const list = (await getJson(
      `${RESEND_EMAILS}?limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`,
      apiKey,
    )) as { data?: ResendItem[]; has_more?: unknown };
    const items = Array.isArray(list.data) ? list.data : [];
    for (const item of items) {
      const created = typeof item.created_at === "string" ? Date.parse(item.created_at) : NaN;
      // Newest first: nothing further back was sent after the send began.
      if (Number.isFinite(created) && created < earliest) return false;
      const recipients = Array.isArray(item.to) ? item.to : [];
      const ours = recipients.some(
        (r) => typeof r === "string" && r.toLowerCase().includes(wanted),
      );
      if (!ours || typeof item.id !== "string") continue;
      const one = (await getJson(`${RESEND_EMAILS}/${encodeURIComponent(item.id)}`, apiKey)) as {
        tags?: { name?: unknown; value?: unknown }[];
      };
      if (one.tags?.some((t) => t.name === SEND_TAG_NAME && t.value === tag)) return true;
    }
    const last = items.at(-1);
    if (list.has_more !== true || typeof last?.id !== "string") return false;
    after = last.id;
  }
  return false;
}

async function inAgentMail({ tag, since }: SentLookup): Promise<boolean> {
  const apiKey = process.env.AGENTMAIL_API_KEY;
  const inbox = process.env.AGENTMAIL_INBOX_ID;
  if (!apiKey || !inbox) throw new Error("AGENTMAIL_API_KEY and AGENTMAIL_INBOX_ID must be set");
  const query = new URLSearchParams({
    limit: "10",
    after: new Date(since.getTime() - SLACK_MS).toISOString(),
  });
  query.append("labels", tag);
  const list = (await getJson(
    `${AGENTMAIL_INBOXES}/${encodeURIComponent(inbox)}/messages?${query}`,
    apiKey,
  )) as { messages?: { labels?: unknown }[] };
  const messages = Array.isArray(list.messages) ? list.messages : [];
  // The label filter is the provider's; a message that lists its labels is checked against it too.
  return messages.some((m) => !Array.isArray(m.labels) || m.labels.includes(tag));
}

// True: the provider has the email. False: not found, which is not "not sent". Throws when the
// provider can't be asked.
export async function wasEmailSent(lookup: SentLookup): Promise<boolean> {
  return lookup.via === "agentmail" ? inAgentMail(lookup) : inResend(lookup);
}
