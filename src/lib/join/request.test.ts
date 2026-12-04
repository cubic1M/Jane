import { describe, expect, it } from "vitest";
import { JOIN_BOXES, JOIN_CONSENT_VERSION, JOIN_TERMS_LINE } from "@/config/join";
import { TERMS_VERSION } from "@/config/legal";
import { readJoinRequest, SHOWN_WORDING } from "./request";

const ME = "sam@example.test";
const good = {
  phone: "(650) 555-0123",
  contact: true,
  texts: true,
  wording: SHOWN_WORDING,
  account: ME,
};
const read = (body: unknown) => readJoinRequest(body, ME);

describe("what is asked before the bank link", () => {
  it("takes a valid number with both boxes ticked", () => {
    expect(read(good)).toEqual({ ok: true, phone: "+16505550123" });
  });

  it.each([
    ["the permission box", { contact: false }],
    ["the texts box", { texts: false }],
    ["both boxes", { contact: false, texts: false }],
    ["a box sent as words", { contact: "true" }],
    ["a box left out", { texts: undefined }],
  ])("refuses without %s", (_, change) => {
    expect(read({ ...good, ...change })).toMatchObject({ ok: false, status: 400 });
  });

  it.each([undefined, "", "555-0123", 6505550123])("refuses the number %j", (phone) => {
    expect(read({ ...good, phone })).toMatchObject({ ok: false, status: 400 });
  });

  it.each([null, "text", 4, []])("refuses a body that is %j", (body) => {
    expect(read(body)).toMatchObject({ ok: false });
  });

  it("refuses a yes to words that have since changed", () => {
    const old = SHOWN_WORDING.replace(JOIN_BOXES.contact, "I give Jane permission.");
    expect(read({ ...good, wording: old })).toMatchObject({ ok: false, status: 409 });
    expect(read({ ...good, wording: undefined })).toMatchObject({ status: 409 });
  });

  it("refuses a page opened by another account, or one that doesn't say whose it is", () => {
    for (const account of ["other@example.test", "", undefined, 4]) {
      expect(read({ ...good, account })).toMatchObject({ ok: false, status: 409 });
    }
    expect(read({ ...good, account: ME.toUpperCase() })).toMatchObject({ ok: true });
  });

  it("holds the version, both boxes, the Terms line and which Terms", () => {
    for (const part of [
      JOIN_CONSENT_VERSION,
      TERMS_VERSION,
      JOIN_BOXES.contact,
      JOIN_BOXES.texts,
      JOIN_TERMS_LINE,
    ]) {
      expect(SHOWN_WORDING).toContain(part);
    }
  });
});
