import { describe, expect, it } from "vitest";
import { MAX_MAILTO_CHARS, mailtoFor } from "@/lib/prefill/mailto";

describe("mailtoFor", () => {
  it("builds a link with the address, the subject and the body, line breaks as CRLF", () => {
    const link = mailtoFor({
      to: "cancellations@equinox.com",
      subject: "Please cancel my Equinox subscription",
      body: "Hello,\n\nPlease cancel it & confirm.\n\nThank you,\nPriya Raman",
    });
    expect(link).toBe(
      "mailto:cancellations@equinox.com?subject=Please%20cancel%20my%20Equinox%20subscription&body=Hello%2C%0D%0A%0D%0APlease%20cancel%20it%20%26%20confirm.%0D%0A%0D%0AThank%20you%2C%0D%0APriya%20Raman",
    );
  });

  it("opens with no address when none is known", () => {
    expect(mailtoFor({ to: null, subject: "Hi", body: "Body" })).toBe(
      "mailto:?subject=Hi&body=Body",
    );
  });

  it("refuses an address that is not one plain address, so nothing rides along", () => {
    for (const to of [
      "a@b.com?cc=x@y.com",
      "a@b.com,c@d.com",
      "a@b.com&bcc=x@y.com",
      "a b@c.com",
      "a@b.com\r\nBcc: x@y.com",
      "not an address",
    ]) {
      expect(mailtoFor({ to, subject: "Hi", body: "Body" })).toBeNull();
    }
  });

  it("keeps a subject to one line, so it cannot add a header", () => {
    const link = mailtoFor({ to: null, subject: "Hi\r\nBcc: x@y.com", body: "Body" });
    expect(link).not.toMatch(/subject=[^&]*%0[AD]/);
    expect(link).toContain("subject=Hi%20Bcc%3A%20x%40y.com");
  });

  it("encodes a line break in the body as CRLF whichever way it was written", () => {
    expect(mailtoFor({ to: null, subject: "S", body: "a\rb\nc\r\nd" })).toContain(
      "a%0D%0Ab%0D%0Ac%0D%0Ad",
    );
  });

  it("gives no link when it would be too long for a mail app (the person still has Copy)", () => {
    expect(mailtoFor({ to: null, subject: "S", body: "x".repeat(MAX_MAILTO_CHARS) })).toBeNull();
  });
});
