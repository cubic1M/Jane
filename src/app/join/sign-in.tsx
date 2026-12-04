import { cookies } from "next/headers";
import Link from "next/link";
import { AuthError } from "@/components/auth-error";
import { AuthForm } from "@/components/auth-form";
import { ACTIVITY_DISCLOSURE } from "@/config/activity";
import { JOIN_PATH } from "@/config/join";
import { invitesRequired, normalizeCode } from "@/lib/invites";
import { readDraft, SIGNUP_DRAFT_COOKIE } from "@/lib/signup-draft";
import { LINK, QUIET } from "./look";

export type JoinParams = Promise<Record<string, string | string[] | undefined>>;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

// Signed out: the same sign-up and sign-in form as /signup and /login, coming back here.
export async function SignIn({ searchParams }: { searchParams: JoinParams }) {
  const params = await searchParams;
  const signingIn = params["sign-in"] !== undefined;
  const invite = normalizeCode(first(params.invite) ?? "") ?? undefined;
  const draft = params.error ? readDraft((await cookies()).get(SIGNUP_DRAFT_COOKIE)?.value) : {};
  return (
    <div data-join-state="signed-out" className="flex flex-col gap-6">
      <p>
        {signingIn ? "Sign in" : "First, your email"}. Then your number, two boxes and your bank.
      </p>
      <AuthError searchParams={searchParams} />
      {!signingIn && invitesRequired() && !invite && (
        <p className={QUIET}>Jane is in private beta: you need an invite code from a founder.</p>
      )}
      {signingIn ? (
        <AuthForm submitLabel="Email me a sign-in link" returnTo={JOIN_PATH} />
      ) : (
        <AuthForm
          submitLabel="Email me a sign-up link"
          signUp
          invite={invite ?? draft.invite}
          email={draft.email}
          returnTo={JOIN_PATH}
        />
      )}
      {!signingIn && <p className={QUIET}>{ACTIVITY_DISCLOSURE}</p>}
      <p className="text-sm">
        {signingIn ? "New here? " : "Already have an account? "}
        <Link href={signingIn ? JOIN_PATH : `${JOIN_PATH}?sign-in=1`} className={LINK}>
          {signingIn ? "Sign up" : "Sign in"}
        </Link>
      </p>
    </div>
  );
}
