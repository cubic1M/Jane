import { LETTER_FIELD_MAX } from "@/config/letter";

// What the owner typed into the letter's form, checked before anything else happens. Every field is
// one line of plain characters: a newline or a brace in a name would let the typed words write the
// letter's own sentences or its account token.

export type LetterInput = {
  billId: string;
  intent: "preview" | "sign";
  businessName: string;
  businessAddress: string;
  serviceAddress: string;
  accountNumber: string;
  signerName: string;
  signerTitle: string;
  phone: string;
  email: string;
  authorised: boolean;
  esign: boolean;
  signature: string;
  // The hash of the letter the owner was shown (sign only).
  seen: string;
};

export type Parsed = { ok: true; value: LetterInput } | { ok: false; message: string };

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
};
const ticked = (form: FormData, name: string): boolean => form.get(name) === "on";

const BAD = /[\u0000-\u001f\u007f{}<>]/;
export const sameName = (a: string, b: string): boolean =>
  a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

// A phone: 7 to 15 digits, with the usual marks around them.
export const phoneOk = (phone: string): boolean => {
  const digits = phone.replace(/\D/g, "").length;
  return /^[0-9 ()+.\-x]+$/i.test(phone) && digits >= 7 && digits <= 15;
};
export const emailOk = (email: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);

export function parseLetterForm(form: FormData): Parsed {
  const intent = form.get("intent") === "sign" ? "sign" : "preview";
  const raw = {
    // The account number is taken as typed, only trimmed: its spaces and dashes are the bill's way.
    accountNumber:
      typeof form.get("accountNumber") === "string" ? String(form.get("accountNumber")).trim() : "",
    billId: text(form, "bill"),
    businessName: text(form, "businessName"),
    businessAddress: text(form, "businessAddress"),
    serviceAddress: text(form, "serviceAddress"),
    signerName: text(form, "signerName"),
    signerTitle: text(form, "signerTitle"),
    phone: text(form, "phone"),
    email: text(form, "email"),
    signature: text(form, "signature"),
    seen: text(form, "seen"),
  };
  const max = LETTER_FIELD_MAX;
  const checks: [string, string, number, boolean][] = [
    ["the legal business name", raw.businessName, max.name, true],
    ["the business address", raw.businessAddress, max.address, true],
    ["the service address", raw.serviceAddress, max.address, false],
    ["the account number", raw.accountNumber, max.account, true],
    ["your full name", raw.signerName, max.name, true],
    ["your title", raw.signerTitle, max.title, true],
  ];
  for (const [label, value, limit, required] of checks) {
    if (required && value === "") return { ok: false, message: `Please fill in ${label}.` };
    if (value.length > limit)
      return { ok: false, message: `${label[0].toUpperCase()}${label.slice(1)} is too long.` };
    if (label !== "the account number" && BAD.test(value))
      return {
        ok: false,
        message: `${label[0].toUpperCase()}${label.slice(1)} has a character a letter cannot hold.`,
      };
  }
  if (!phoneOk(raw.phone))
    return {
      ok: false,
      message: "Please give a phone number the vendor can use to confirm with you.",
    };
  if (!emailOk(raw.email) || raw.email.length > max.email || BAD.test(raw.email))
    return {
      ok: false,
      message: "Please give an email address the vendor can use to confirm with you.",
    };
  if (raw.billId === "") return { ok: false, message: "That bill was not found." };

  if (intent === "sign") {
    const authorised = ticked(form, "authorised");
    const esign = ticked(form, "esign");
    if (!authorised)
      return {
        ok: false,
        message: "Please tick that you are authorised to sign for this business.",
      };
    if (!esign) return { ok: false, message: "Please tick that you agree to sign electronically." };
    if (!sameName(raw.signature, raw.signerName))
      return { ok: false, message: "Type your full name again, exactly as above, to sign." };
    if (raw.seen === "") return { ok: false, message: "Please read the whole letter first." };
    return { ok: true, value: { ...raw, intent, authorised, esign } };
  }
  return { ok: true, value: { ...raw, intent, authorised: false, esign: false, signature: "" } };
}
