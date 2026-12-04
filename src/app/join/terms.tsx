import Link from "next/link";
import { AuthError } from "@/components/auth-error";
import { SubmitButton } from "@/components/submit-button";
import { acceptTermsToJoin } from "./actions";
import { Bracketed } from "./bracketed";
import { BUTTON, LINK } from "./look";
import type { JoinParams } from "./sign-in";

// Signed in but not on today's Terms: they come first, as everywhere else.
export function Terms({ searchParams }: { searchParams: JoinParams }) {
  return (
    <form action={acceptTermsToJoin} data-join-state="terms" className="flex flex-col gap-4">
      <p>
        One more step: please read the{" "}
        <Link href="/terms" target="_blank" className={LINK}>
          Terms
        </Link>{" "}
        and{" "}
        <Link href="/privacy" target="_blank" className={LINK}>
          Privacy Policy
        </Link>
        .
      </p>
      <AuthError searchParams={searchParams} />
      <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" name="consent" required className="mt-0.5 h-5 w-5 shrink-0" />
        <span>I agree to the Terms and Privacy Policy.</span>
      </label>
      <SubmitButton className={BUTTON}>
        <Bracketed>Continue</Bracketed>
      </SubmitButton>
    </form>
  );
}
