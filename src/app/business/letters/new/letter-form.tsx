"use client";

import { useActionState, useState } from "react";
import { VENDOR_CODE_NOTE } from "@/config/letter";
import { letterStep, type LetterFormState } from "../actions";

const FIELD =
  "block w-full rounded-xl border border-zinc-300 bg-white p-3 text-base dark:border-zinc-700 dark:bg-zinc-900";
const HINT = "text-sm font-normal text-zinc-600 dark:text-zinc-400";
const BUTTON =
  "inline-flex h-12 items-center justify-center self-start rounded-full bg-zinc-900 px-7 text-base font-semibold text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300";

type Start = {
  billId: string;
  vendorName: string;
  last4: string;
  serviceAddress: string;
  businessName: string;
  email: string;
};

// The letter's form. Typed values stay in this component (they are never sent back by the server, the
// account number least of all). "Read the letter" shows the whole letter; signing carries its hash.
export function LetterForm({ start }: { start: Start }) {
  const [state, action, pending] = useActionState<LetterFormState, FormData>(letterStep, null);
  const [values, setValues] = useState({
    businessName: start.businessName,
    businessAddress: "",
    serviceAddress: start.serviceAddress,
    accountNumber: "",
    signerName: "",
    signerTitle: "",
    phone: "",
    email: start.email,
    signature: "",
    authorised: false,
    esign: false,
  });
  const set = (name: keyof typeof values) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setValues((v) => ({
      ...v,
      [name]: e.target.type === "checkbox" ? e.target.checked : e.target.value,
    }));
  // The letter the owner last read stays on the page when a later try is refused with a message.
  const [lastRead, setLastRead] = useState<LetterFormState>(null);
  if (state?.ok && state !== lastRead) setLastRead(state);
  const shown = lastRead?.ok ? lastRead : null;

  return (
    <form action={action} className="flex flex-col gap-6">
      <input type="hidden" name="bill" value={start.billId} />
      <label className="flex flex-col gap-2 text-base font-medium">
        Legal business name
        <input
          name="businessName"
          required
          value={values.businessName}
          onChange={set("businessName")}
          className={FIELD}
          autoComplete="organization"
        />
        <span className={HINT}>Exactly as it appears on the bill.</span>
      </label>
      <label className="flex flex-col gap-2 text-base font-medium">
        Business address
        <input
          name="businessAddress"
          required
          value={values.businessAddress}
          onChange={set("businessAddress")}
          className={FIELD}
          autoComplete="street-address"
        />
      </label>
      <label className="flex flex-col gap-2 text-base font-medium">
        Service address (if the bill has one)
        <input
          name="serviceAddress"
          value={values.serviceAddress}
          onChange={set("serviceAddress")}
          className={FIELD}
        />
      </label>
      <label className="flex flex-col gap-2 text-base font-medium">
        The full account number with {start.vendorName || "your provider"}
        <input
          name="accountNumber"
          required
          value={values.accountNumber}
          onChange={set("accountNumber")}
          className={FIELD}
          inputMode="text"
          autoComplete="off"
        />
        <span className={HINT}>
          It must be the number on this bill, ending {start.last4}. Jane keeps it encrypted.
        </span>
      </label>
      <label className="flex flex-col gap-2 text-base font-medium">
        Your full name
        <input
          name="signerName"
          required
          value={values.signerName}
          onChange={set("signerName")}
          className={FIELD}
          autoComplete="name"
        />
      </label>
      <label className="flex flex-col gap-2 text-base font-medium">
        Your title
        <input
          name="signerTitle"
          required
          value={values.signerTitle}
          onChange={set("signerTitle")}
          className={FIELD}
          autoComplete="organization-title"
        />
      </label>
      <label className="flex flex-col gap-2 text-base font-medium">
        Your phone
        <input
          name="phone"
          required
          value={values.phone}
          onChange={set("phone")}
          className={FIELD}
          inputMode="tel"
          autoComplete="tel"
        />
        <span className={HINT}>The vendor may call this to confirm the letter with you.</span>
      </label>
      <label className="flex flex-col gap-2 text-base font-medium">
        Your email
        <input
          name="email"
          type="email"
          required
          value={values.email}
          onChange={set("email")}
          className={FIELD}
          autoComplete="email"
        />
        <span className={HINT}>The vendor may write to this to confirm the letter with you.</span>
      </label>

      <button type="submit" name="intent" value="preview" disabled={pending} className={BUTTON}>
        {pending ? "Working…" : shown ? "Read the letter again" : "Read the letter"}
      </button>

      {shown && (
        <section aria-label="The letter" className="flex flex-col gap-5">
          <h2 className="text-xl font-semibold">Read the whole letter, then sign it</h2>
          <div className="whitespace-pre-wrap break-words rounded-2xl border border-zinc-300 p-5 text-base leading-relaxed dark:border-zinc-700">
            {shown.shown}
          </div>
          <input type="hidden" name="seen" value={shown.seen} />
          <label className="flex items-start gap-3 text-base">
            <input
              type="checkbox"
              name="authorised"
              checked={values.authorised}
              onChange={set("authorised")}
              className="mt-1"
            />
            I am authorised to sign for this business.
          </label>
          <label className="flex items-start gap-3 text-base">
            <input
              type="checkbox"
              name="esign"
              checked={values.esign}
              onChange={set("esign")}
              className="mt-1"
            />
            I agree to sign electronically.
          </label>
          <label className="flex flex-col gap-2 text-base font-medium">
            Type your full name again to sign
            <span className={HINT}>By typing my name I sign this letter.</span>
            <input
              name="signature"
              value={values.signature}
              onChange={set("signature")}
              className={FIELD}
              autoComplete="off"
            />
          </label>
          <button type="submit" name="intent" value="sign" disabled={pending} className={BUTTON}>
            {pending ? "Signing…" : "Sign the letter"}
          </button>
        </section>
      )}

      {state && !state.ok && (
        <p role="alert" className="text-base font-medium">
          {state.message}
        </p>
      )}
      <p className="rounded-xl bg-zinc-100 p-4 text-sm dark:bg-zinc-900">{VENDOR_CODE_NOTE}</p>
    </form>
  );
}
