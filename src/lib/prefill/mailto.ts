import { checkEmail } from "@/lib/record/validate";

// A link that opens the person's own mail app with a message ready (design note E). Built from the
// message part, never from a client string: the address must pass the store's email check, and the
// subject and body are percent-encoded with CRLF line breaks, as mail clients read them. Null when
// the address is not one, or the link would be too long for a mail app to take (the person still has
// Copy). Nothing is sent: they press send.

export const MAX_MAILTO_CHARS = 1900;

export function mailtoFor(message: {
  to: string | null;
  subject: string;
  body: string;
}): string | null {
  let to = "";
  if (message.to !== null) {
    const checked = checkEmail(message.to);
    if (!checked.ok) return null;
    to = checked.value;
  }
  const crlf = (text: string) => text.replace(/\r\n|\r|\n/g, "\r\n");
  // A subject is one line: a break in it could not become a second header.
  const subject = message.subject.replace(/[\r\n]+/g, " ");
  const link = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(crlf(message.body))}`;
  return link.length <= MAX_MAILTO_CHARS ? link : null;
}
