"use server";

import { AuthError } from "next-auth";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { auth, googleEnabled, signIn, signOut } from "@/auth";
import { JOIN_PATH, joinPageOn } from "@/config/join";
import { TERMS_VERSION } from "@/config/legal";
import { log } from "@/lib/log";
import { recordFailedSignIn } from "@/lib/auth-events";
import { INVITE_COOKIE } from "@/lib/auth-gate";
import { logAudit } from "@/lib/audit";
import { track } from "@/lib/analytics";
import {
  checkCode,
  holdJoinPlace,
  joinWaitlist,
  normalizeCode,
  redeemInvite,
  type CodeCheck,
} from "@/lib/invites";
import { JOIN_SENT_COOKIE } from "@/lib/join/sent";
import { JOIN_COOKIE, JOIN_TICKET_MINUTES, joinTicket } from "@/lib/join/ticket";
import { SIGN_IN_LINK_HOURS } from "@/lib/email";
import { hit, ipKey } from "@/lib/rate-limit";
import { TERMS_COOKIE } from "@/lib/terms";
import { HOME_PATH } from "@/lib/session";
import { draftFrom, SIGNUP_DRAFT_COOKIE, SIGNUP_DRAFT_MINUTES } from "@/lib/signup-draft";
import { deleteTrialPerson } from "@/lib/trial-delete";
import { isStatementTrialUser, isTrialUser } from "@/lib/trial-ids";

// Someone's own statement doesn't wait for the clean-up once they've left. If this delete fails,
// leaving still works: the clean-up deletes them on time.
async function endTemporaryTry(userId: string): Promise<void> {
  if (!isStatementTrialUser(userId)) return;
  await deleteTrialPerson(userId, "signed_out").catch((error) =>
    log.error("Deleting a temporary try failed", {
      error: error instanceof Error ? error.name : "unknown",
    }),
  );
}

// Signing up or in from a Try Jane session (spec step 138) starts the person's own account.
// The sample person's session ends first: with it still there, Auth.js would link a Google
// sign-in to the sample person, who is deleted after TRIAL_HOURS.
async function leaveTrial(): Promise<void> {
  const session = await auth();
  const userId = session?.user?.id;
  if (userId) await endTemporaryTry(userId);
  if (isTrialUser(userId)) await signOut({ redirect: false });
}

// signIn() finishes by throwing a redirect, so only Auth.js errors are caught here. `from`: the
// sign-up page (/join), which is where it lands and where an error shows.
async function signInOrShowError(
  provider: string,
  options: Record<string, string>,
  from?: typeof JOIN_PATH,
) {
  await leaveTrial();
  // From /join, Google asks which account: someone back from "Use a different email" would
  // otherwise be handed the same one without a word.
  const ask = from && provider === "google" ? [{ prompt: "select_account" }] : [];
  try {
    await signIn(provider, { ...options, redirectTo: from ?? HOME_PATH }, ...ask);
  } catch (error) {
    if (error instanceof AuthError) {
      redirect(`${from ?? "/login"}?error=${encodeURIComponent(error.type)}`);
    }
    throw error;
  }
}

// Per IP. Never per address: anyone can ask for anyone's link, so that counter let a stranger keep
// a person off their own sign-in form. sendSignInEmail (src/lib/sign-in-email.ts) is what keeps an
// inbox from being flooded, and it never stops the form.
async function limitSignIn(from?: typeof JOIN_PATH): Promise<void> {
  if (!(await hit("auth", ipKey(await headers()))).ok) {
    await recordFailedSignIn("rate_limited");
    redirect(`${from ?? "/login"}?error=TooManyRequests`);
  }
}

// A use is spent before the address is proved, so made-up addresses could use up someone's share
// link. Until a use nobody claims comes back (runRetention), one address can only spend a few.
async function limitOneCodeFromHere(invite: string): Promise<void> {
  const here = `${ipKey(await headers())}:${normalizeCode(invite)}`;
  if (!(await hit("inviteRedeem", here)).ok) {
    await recordFailedSignIn("rate_limited");
    redirect("/signup?error=TooManyRequests");
  }
}

const INVITE_ERRORS: Record<Exclude<CodeCheck, "ok">, string> = {
  invalid: "InvalidInvite",
  used_up: "InviteUsedUp",
  expired: "InviteExpired",
  revoked: "InviteRevoked",
  wrong_email: "InviteWrongEmail",
};

const SHORT_COOKIE = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  maxAge: 15 * 60,
  path: "/",
};

// Back to /signup with what was wrong, and what they typed kept for the form (src/lib/signup-draft.ts).
async function backToSignup(formData: FormData, error: string): Promise<never> {
  (await cookies()).set(SIGNUP_DRAFT_COOKIE, draftFrom(formData), {
    ...SHORT_COOKIE,
    maxAge: SIGNUP_DRAFT_MINUTES * 60,
    path: "/signup",
  });
  redirect(`/signup?error=${error}`);
}

// Sign-up (a form with an invite field) needs the Terms box ticked; the consent is
// recorded once the account exists (see auth-events.ts).
async function requireConsent(formData: FormData): Promise<void> {
  if (!formData.has("invite") && !formData.has("consent")) return;
  if (formData.get("consent") !== "on") await backToSignup(formData, "ConsentRequired");
  (await cookies()).set(TERMS_COOKIE, TERMS_VERSION, SHORT_COOKIE);
}

// "Check your email" goes back to being /login's once a link is asked for anywhere else.
async function forgetJoinAddress(): Promise<void> {
  if (joinPageOn()) (await cookies()).set(JOIN_SENT_COOKIE, "", { ...SHORT_COOKIE, maxAge: 0 });
}

const inviteFrom = (formData: FormData) => {
  const value = formData.get("invite");
  return typeof value === "string" && value.trim() ? value.trim() : null;
};

export async function signInWithEmail(formData: FormData): Promise<void> {
  const email = formData.get("email");
  if (typeof email !== "string" || !email.includes("@") || email.length > 254) {
    redirect("/login?error=InvalidEmail");
  }
  await limitSignIn();
  await forgetJoinAddress();
  await requireConsent(formData);
  // From /signup: redeem the invite for this email before sending the link.
  const invite = inviteFrom(formData);
  if (invite) {
    await limitOneCodeFromHere(invite);
    const result = await redeemInvite(invite, email);
    if (result !== "ok") {
      await recordFailedSignIn(`invite_${result}`);
      await backToSignup(formData, INVITE_ERRORS[result]);
    }
  }
  await signInOrShowError("resend", { email: email.trim() });
}

export async function signInWithGoogle(formData?: FormData): Promise<void> {
  // Not set up (no AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET): the button doesn't show, and a stray
  // post goes back to sign in by email rather than to an unknown provider.
  if (!googleEnabled) redirect("/login");
  await limitSignIn();
  // A ticket left by the sign-up page's Google button doesn't carry over to this one.
  if (joinPageOn()) (await cookies()).set(JOIN_COOKIE, "", { ...SHORT_COOKIE, maxAge: 0 });
  // From /signup: Google tells us the email only afterwards, so keep the checked code in a
  // short-lived cookie for the signIn callback to redeem.
  if (formData) await requireConsent(formData);
  const invite = formData ? inviteFrom(formData) : null;
  if (formData && invite) {
    const result = await checkCode(invite);
    if (result !== "ok") {
      await recordFailedSignIn(`invite_${result}`);
      // What they typed comes back with the error, as for the email button (debug 3, 11-16).
      await backToSignup(formData, INVITE_ERRORS[result]);
    }
    (await cookies()).set(INVITE_COOKIE, normalizeCode(invite) as string, SHORT_COOKIE);
  }
  await signInOrShowError("google", {});
}

// The sign-up page's own two ways in (/join, src/config/join.ts): no invite and no Terms box (the
// page records the Terms with its two consents). They are the only way to an account without an
// invite, and while the page is off they answer not found. The same limits on sign-in emails apply.
export async function joinWithEmail(formData: FormData): Promise<void> {
  if (!joinPageOn()) notFound();
  const email = formData.get("email");
  if (typeof email !== "string" || !email.includes("@") || email.length > 254) {
    redirect(`${JOIN_PATH}?error=InvalidEmail`);
  }
  await limitSignIn(JOIN_PATH);
  await holdJoinPlace(email);
  // For "check your email": what they typed, and the way back here (src/lib/join/sent.ts).
  (await cookies()).set(JOIN_SENT_COOKIE, email.trim(), {
    ...SHORT_COOKIE,
    maxAge: SIGN_IN_LINK_HOURS * 60 * 60,
  });
  await signInOrShowError("resend", { email: email.trim() }, JOIN_PATH);
}

export async function joinWithGoogle(): Promise<void> {
  if (!joinPageOn()) notFound();
  if (!googleEnabled) redirect(JOIN_PATH);
  await limitSignIn(JOIN_PATH);
  // This button asks for no invite: one left by /signup isn't spent through it.
  (await cookies()).set(INVITE_COOKIE, "", { ...SHORT_COOKIE, maxAge: 0 });
  const ticket = joinTicket();
  if (ticket) {
    (await cookies()).set(JOIN_COOKIE, ticket, {
      ...SHORT_COOKIE,
      maxAge: JOIN_TICKET_MINUTES * 60,
    });
  }
  await signInOrShowError("google", {}, JOIN_PATH);
}

// The closed beta's waitlist, from /signup without an invite: the email is stored and
// nothing is sent.
export async function joinTheWaitlist(formData: FormData): Promise<void> {
  const email = formData.get("email");
  if (typeof email !== "string" || !email.includes("@") || email.length > 254) {
    redirect("/signup?error=InvalidEmail");
  }
  await limitSignIn();
  if (await joinWaitlist(email)) await track(null, "waitlist_joined", {});
  redirect("/signup?waitlist=joined");
}

async function endSession(): Promise<void> {
  const userId = (await auth())?.user?.id;
  // Before the session goes, while we still know whose it was. Sample people aren't logged.
  if (userId && !isTrialUser(userId)) {
    await logAudit({ type: "user", id: userId }, "user_signed_out", { type: "user", id: userId });
  }
  if (userId) await endTemporaryTry(userId);
  // Callers redirect by path: Auth.js's own redirect takes its address from the request's headers.
  await signOut({ redirect: false });
}

export async function signOutToHome(): Promise<void> {
  await endSession();
  redirect("/");
}

// The sign-up page's "Use a different email" (/join): out, and back to its email field. It holds no
// place and sets no ticket, so whatever is typed next passes the same gate as anyone's.
export async function joinWithAnotherEmail(): Promise<void> {
  if (!joinPageOn()) notFound();
  await endSession();
  await forgetJoinAddress();
  redirect(JOIN_PATH);
}
