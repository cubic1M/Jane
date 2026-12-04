"use server";

import { notFound, redirect } from "next/navigation";
import { JOIN_PATH, joinPageOn } from "@/config/join";
import { getCurrentUser } from "@/lib/session";
import { acceptTerms } from "@/lib/terms";
import { isTrialUser } from "@/lib/trial-ids";

// The same yes as /terms/accept, recorded the same way, for someone who reaches the sign-up page
// without it (their sign-in link opened in another browser, or the Terms changed): it comes back
// here rather than to Home.
export async function acceptTermsToJoin(formData: FormData): Promise<void> {
  if (!joinPageOn()) notFound();
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (isTrialUser(user.id)) redirect(JOIN_PATH);
  if (formData.get("consent") !== "on") redirect(`${JOIN_PATH}?error=ConsentRequired`);
  await acceptTerms(user.id, { via: "prompt" });
  redirect(JOIN_PATH);
}
