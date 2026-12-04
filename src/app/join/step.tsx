import { redirect } from "next/navigation";
import { JOIN_PATH } from "@/config/join";
import { TERMS_VERSION } from "@/config/legal";
import { joinStatus } from "@/lib/join/consent";
import { joinSentTo } from "@/lib/join/sent";
import { getSessionState } from "@/lib/session";
import { isTrialUser } from "@/lib/trial-ids";
import { JoinForm } from "./join-form";
import { SignIn, type JoinParams } from "./sign-in";

// Which part of the sign-up the person is at.
export async function Step({ searchParams }: { searchParams: JoinParams }) {
  const state = await getSessionState();
  // A sample person (Try Jane) signs up like anyone signed out; signing in replaces their session.
  if (!state?.user || isTrialUser(state.user.id)) {
    // Back from "check your email": the address as they typed it, to put right.
    const typed = (await searchParams).again ? await joinSentTo() : null;
    return <SignIn searchParams={searchParams} typed={typed} />;
  }
  if (state.mfaPending) redirect(`/mfa?next=${JOIN_PATH}`);
  const { consented, phone, bankLinked } = await joinStatus(state.user.id);
  // Without today's Terms the form shows again: saving the boxes records them.
  const finished = consented && bankLinked && state.user.termsVersion === TERMS_VERSION;
  return (
    <JoinForm
      email={state.user.email ?? ""}
      savedPhone={phone}
      bankLinked={bankLinked}
      finished={finished}
    />
  );
}
