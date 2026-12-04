import { googleEnabled } from "@/auth";
import { AuthError } from "@/components/auth-error";
import { ACTIVITY_DISCLOSURE } from "@/config/activity";
import { joinWithGoogle } from "@/lib/auth-actions";
import { EmailForm } from "./email-form";
import { GoogleButton } from "./google-button";
import { QUIET } from "./look";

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
        <EmailForm typed={typed} />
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
