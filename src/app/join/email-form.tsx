"use client";

import { useState, type FormEvent } from "react";
import { SubmitButton } from "@/components/submit-button";
import { joinWithEmail } from "@/lib/auth-actions";
import { authErrorMessage } from "@/lib/auth-errors";
import { JOIN_EMAIL_MISSING } from "@/lib/join/request";
import { Bracketed } from "./bracketed";
import { BUTTON, FIELD, FIELD_ERROR } from "./look";

// What the server's own refusal of a bad address says.
const WRONG = authErrorMessage("InvalidEmail")!;

// The email box, answered by the page: noValidate keeps the browser's bubble away, and the field's
// own rules (required, type="email") still say whether it will do.
export function EmailForm({ typed }: { typed: string | null }) {
  const [problem, setProblem] = useState<string | null>(null);

  function check(event: FormEvent<HTMLFormElement>) {
    const field = event.currentTarget.elements.namedItem("email") as HTMLInputElement;
    if (field.validity.valid) return setProblem(null);
    // A prevented submit never runs the action.
    event.preventDefault();
    setProblem(field.validity.valueMissing ? JOIN_EMAIL_MISSING : WRONG);
    field.focus();
  }

  return (
    <form action={joinWithEmail} onSubmit={check} noValidate className="flex flex-col gap-3">
      <label htmlFor="join-email" className="text-sm font-medium text-[var(--landing-hi)]">
        Email
      </label>
      <input
        key={typed}
        id="join-email"
        name="email"
        defaultValue={typed ?? undefined}
        data-private
        type="email"
        required
        maxLength={254}
        autoComplete="email"
        placeholder="you@example.com"
        onChange={(e) => e.target.validity.valid && setProblem(null)}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? "join-email-error" : undefined}
        className={FIELD}
      />
      {problem && (
        <p id="join-email-error" role="alert" className={`${FIELD_ERROR} -mt-1`}>
          {problem}
        </p>
      )}
      {/* The border is unseen: it is there so both boxes are built alike. */}
      <SubmitButton className={`${BUTTON} border border-transparent`}>
        <Bracketed>Email me a link</Bracketed>
      </SubmitButton>
    </form>
  );
}
