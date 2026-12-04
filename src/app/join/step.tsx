import { redirect } from "next/navigation";
import { JOIN_PATH } from "@/config/join";
import { TERMS_VERSION } from "@/config/legal";
import { joinStatus } from "@/lib/join/consent";
import { getSessionState } from "@/lib/session";
import { isTrialUser } from "@/lib/trial-ids";
import { Done } from "./done";
import { JoinForm } from "./join-form";
import { SignIn, type JoinParams } from "./sign-in";
import { Terms } from "./terms";

// Which part of the sign-up the person is at.
export async function Step({ searchParams }: { searchParams: JoinParams }) {
  const state = await getSessionState();
  // A sample person (Try Jane) signs up like anyone signed out; signing in replaces their session.
  if (!state?.user || isTrialUser(state.user.id)) return <SignIn searchParams={searchParams} />;
  if (state.mfaPending) redirect(`/mfa?next=${JOIN_PATH}`);
  if (state.user.termsVersion !== TERMS_VERSION) return <Terms searchParams={searchParams} />;
  const { consented, bankLinked } = await joinStatus(state.user.id);
  if (consented && bankLinked) return <Done />;
  return <JoinForm bankLinked={bankLinked} />;
}
