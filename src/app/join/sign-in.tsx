import { googleEnabled } from "@/auth";
import { AuthError } from "@/components/auth-error";
import { SubmitButton } from "@/components/submit-button";
import { ACTIVITY_DISCLOSURE } from "@/config/activity";
import { joinWithEmail, joinWithGoogle } from "@/lib/auth-actions";
import { Bracketed } from "./bracketed";
import { BUTTON, FIELD, QUIET, SECOND_BUTTON } from "./look";

export type JoinParams = Promise<Record<string, string | string[] | undefined>>;

// Signed out: an email (or Google) and nothing else, for someone new or coming back. These are the
// sign-up page's own actions: no invite is asked, and neither works while the page is off.
export function SignIn({ searchParams }: { searchParams: JoinParams }) {
  return (
    <div data-join-state="signed-out" className="flex flex-col gap-6">
      <AuthError searchParams={searchParams} />
      <form action={joinWithEmail} className="flex flex-col gap-3">
        <label htmlFor="join-email" className="text-sm font-medium text-[var(--landing-hi)]">
          Email
        </label>
        <input
          id="join-email"
          name="email"
          data-private
          type="email"
          required
          maxLength={254}
          autoComplete="email"
          placeholder="you@example.com"
          className={FIELD}
        />
        <SubmitButton className={BUTTON}>
          <Bracketed>Email me a link</Bracketed>
        </SubmitButton>
      </form>
      {googleEnabled && (
        <form action={joinWithGoogle}>
          <SubmitButton className={SECOND_BUTTON}>
            <Bracketed>Continue with Google</Bracketed>
          </SubmitButton>
        </form>
      )}
      <p className={QUIET}>{ACTIVITY_DISCLOSURE}</p>
    </div>
  );
}
