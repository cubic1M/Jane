import { googleEnabled } from "@/auth";
import { AuthError } from "@/components/auth-error";
import { SubmitButton } from "@/components/submit-button";
import { ACTIVITY_DISCLOSURE } from "@/config/activity";
import { joinWithEmail, joinWithGoogle } from "@/lib/auth-actions";
import { Bracketed } from "./bracketed";
import { GoogleButton } from "./google-button";
import { BUTTON, FIELD, QUIET } from "./look";

export type JoinParams = Promise<Record<string, string | string[] | undefined>>;

// Signed out: an email (or Google) and nothing else, for someone new or coming back. These are the
// sign-up page's own actions: no invite is asked, and neither works while the page is off.
export function SignIn({
  searchParams,
  typed = null,
}: {
  searchParams: JoinParams;
  typed?: string | null;
}) {
  return (
    <div data-join-state="signed-out" className="flex flex-col gap-6">
      <AuthError searchParams={searchParams} />
      {/* One group: the two buttons are the same box, as far apart as the field and the first. */}
      <div className="flex flex-col gap-3">
        <form action={joinWithEmail} className="flex flex-col gap-3">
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
            className={FIELD}
          />
          {/* The border is unseen: it is there so both boxes are built alike. */}
          <SubmitButton className={`${BUTTON} border border-transparent`}>
            <Bracketed>Email me a link</Bracketed>
          </SubmitButton>
        </form>
        {googleEnabled && (
          <form action={joinWithGoogle}>
            <GoogleButton />
          </form>
        )}
      </div>
      <p className={QUIET}>{ACTIVITY_DISCLOSURE}</p>
    </div>
  );
}
