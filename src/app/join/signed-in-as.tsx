import { SubmitButton } from "@/components/submit-button";
import { joinWithAnotherEmail } from "@/lib/auth-actions";
import { LINK, QUIET } from "./look";

// Who this sign-up is for, and the way out of a wrong email or Google account.
export function SignedInAs({ email }: { email: string }) {
  return (
    <form action={joinWithAnotherEmail} className={QUIET}>
      <p>
        Signed in as{" "}
        <span data-private className="break-all text-[var(--landing-hi)]">
          {email}
        </span>
        .
      </p>
      <p className="flex flex-wrap items-center gap-x-2">
        <span>Not you?</span>
        <SubmitButton className={LINK}>Use a different email</SubmitButton>
      </p>
    </form>
  );
}
