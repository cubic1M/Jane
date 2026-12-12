"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { requireBusiness } from "@/lib/bills/enabled";
import { parseLetterForm } from "@/lib/letters/parse";
import { endLetter, prepareLetter, signLetter } from "@/lib/letters/sign";
import { noteLetterRefused, noteLetterViewed } from "@/lib/letters/view";
import { hit } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { trackQuietly } from "@/lib/track-quietly";
import { isTrialUser } from "@/lib/trial-ids";

// What an owner does on a permission letter: read it, sign it, end it. Each checks the bill check is on
// (a 404 when it is not), who is asking (a sample, practice or statement-trial person never signs), and
// that the bill or letter is theirs (someone else's is a missing one) before anything is written. The
// account number comes in through the form only: it is never put back in a result, a redirect or a log.
// Nothing here contacts anyone or calls Claude.

export type LetterFormState =
  | null
  | { ok: false; message: string }
  // The whole letter as it will be signed, and the hash of it that signing must carry back.
  | { ok: true; shown: string; seen: string };

const SLOW = "That's a lot of tries at once. Try again in an hour.";

export async function letterStep(
  _previous: LetterFormState,
  formData: FormData,
): Promise<LetterFormState> {
  requireBusiness();
  const user = await requireUser();
  if (isTrialUser(user.id)) return { ok: false, message: "Letters are not available here." };
  if (!(await hit("letterTry", user.id)).ok) return { ok: false, message: SLOW };
  const parsed = parseLetterForm(formData);
  if (!parsed.ok) return { ok: false, message: parsed.message };
  const input = parsed.value;

  if (input.intent === "preview") {
    const prepared = await prepareLetter(user.id, input);
    if (!prepared.ok) {
      if (prepared.code === "no_bill") notFound();
      await noteLetterRefused(user.id, input.billId, prepared.code);
      return { ok: false, message: prepared.message };
    }
    await trackQuietly(user.id, "business_letter_started", { vendor_key: prepared.vendorKey });
    return { ok: true, shown: prepared.shown, seen: prepared.seen };
  }

  const signed = await signLetter(user.id, input);
  if (!signed.ok) {
    if (signed.code === "no_bill") notFound();
    await noteLetterRefused(user.id, input.billId, signed.code);
    if (signed.code === "already_valid" && signed.letterId)
      redirect(`/business/letters/${signed.letterId}`);
    return { ok: false, message: signed.message };
  }
  revalidatePath("/business/letters");
  redirect(`/business/letters/${signed.id}`);
}

// Ends a letter at once. The button asks first; this is the click that follows.
export async function endLetterNow(letterId: string): Promise<void> {
  requireBusiness();
  const user = await requireUser();
  if (isTrialUser(user.id)) notFound();
  if (!(await hit("letterEnd", user.id)).ok) redirect(`/business/letters/${letterId}?slow=1`);
  const ended = await endLetter(user.id, letterId);
  if (!ended.ok) notFound();
  revalidatePath("/business/letters");
  revalidatePath(`/business/letters/${letterId}`);
  redirect(`/business/letters/${letterId}`);
}

// The letter was opened to read or print (from the page's effect, not its render: a page that loads
// ahead of time is not someone looking at it).
export async function letterViewed(letterId: string): Promise<void> {
  requireBusiness();
  const user = await requireUser();
  await noteLetterViewed(user.id, letterId);
}
