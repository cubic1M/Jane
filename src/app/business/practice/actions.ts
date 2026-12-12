"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireBusiness } from "@/lib/bills/enabled";
import { parseDollars } from "@/lib/practice/limits";
import { playNext, playToEnd } from "@/lib/practice/engine/clock";
import { answerOffer, ownedPractice } from "@/lib/practice/engine/owner";
import { startPractice } from "@/lib/practice/engine/start";
import { hit } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { isStatementTrialUser } from "@/lib/trial-ids";
import { notFound } from "next/navigation";

// What an owner does on a practice case: start one on a bill, play it a step or to the end, say yes or
// no to an offer that is theirs. Each checks the bill check is on (a 404 when it is not), who is asking,
// and that the case is theirs (one that is someone else's is a missing one) before anything runs.
// Nothing here contacts anyone: a practice vendor desk answers.

export type PracticeFormState = { ok: boolean; message: string } | null;

const SLOW = "That's a lot of practice at once. Try again in an hour.";

export async function startPracticeCase(
  _previous: PracticeFormState,
  formData: FormData,
): Promise<PracticeFormState> {
  requireBusiness();
  const user = await requireUser();
  // A practice makes a person and copies a bill: not for someone trying Jane with their own statement.
  if (isStatementTrialUser(user.id))
    return { ok: false, message: "Practice isn't available here." };
  if (!(await hit("practiceStart", user.id)).ok) return { ok: false, message: SLOW };
  const result = await startPractice(user.id, {
    billId: formData.get("bill"),
    desk: formData.get("desk"),
    targetCents: parseDollars(formData.get("target")),
    acceptCents: parseDollars(formData.get("accept")),
  });
  if (!result.ok) return { ok: false, message: result.why };
  redirect(`/business/practice/${result.practiceId}`);
}

// The page of a case after something was done: always the page, read again (the browser's copy of it
// is dropped first, or it would show the case as it was).
const back = (practiceId: string) => `/business/practice/${practiceId}`;
function show(practiceId: string): never {
  revalidatePath(back(practiceId));
  redirect(back(practiceId));
}

export async function nextStep(practiceId: string): Promise<void> {
  requireBusiness();
  const user = await requireUser();
  if (!(await ownedPractice(user.id, practiceId))) notFound();
  if (!(await hit("practicePlay", user.id)).ok) redirect(`${back(practiceId)}?slow=1`);
  await playNext(user.id, practiceId);
  show(practiceId);
}

export async function playAll(practiceId: string): Promise<void> {
  requireBusiness();
  const user = await requireUser();
  if (!(await ownedPractice(user.id, practiceId))) notFound();
  if (!(await hit("practicePlay", user.id)).ok) redirect(`${back(practiceId)}?slow=1`);
  await playToEnd(user.id, practiceId);
  show(practiceId);
}

export async function answerPractice(practiceId: string, accepted: boolean): Promise<void> {
  requireBusiness();
  const user = await requireUser();
  if (!(await ownedPractice(user.id, practiceId))) notFound();
  if (!(await hit("practicePlay", user.id)).ok) redirect(`${back(practiceId)}?slow=1`);
  await answerOffer(user.id, practiceId, accepted);
  show(practiceId);
}
