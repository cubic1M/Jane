"use server";

import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";
import { ConsentError, grantConsent, revokeConsent, revokeGrant } from "@/lib/connectors/consent";
import { ConnectorRefused, answerAction, cancelAction } from "@/lib/connectors/pipeline";
import { coreOn } from "@/lib/connectors/registry";
import { requireUser } from "@/lib/session";

// Who can act on your account (/settings/connections), always for the signed-in person (the
// helpers scope to them and log each step to the audit log): allowing an adapter the scopes it asks
// for, revoking that or an AI's grant, and answering or cancelling a move. Allowing and answering
// need the permission core on (src/lib/connectors/registry.ts), and answer 404 while it's off;
// revoking and cancelling always work, so a person can always take something back. The yes here is
// the only yes: no AI's grant reaches answerAction.

const PAGE = "/settings/connections";

export async function allowConnector(formData: FormData): Promise<void> {
  if (!coreOn()) notFound();
  const user = await requireUser();
  const connectorId = String(formData.get("connectorId") ?? "");
  const scopes = formData.getAll("scope").map(String);
  try {
    await grantConsent(user.id, connectorId, scopes);
  } catch (error) {
    // Nothing granted; the page shows what is still allowed.
    if (!(error instanceof ConsentError)) throw error;
  }
  revalidatePath(PAGE);
}

export async function revokeConnector(formData: FormData): Promise<void> {
  const user = await requireUser();
  await revokeConsent(user.id, String(formData.get("connectorId") ?? ""));
  revalidatePath(PAGE);
}

// An AI's grant, taken back at once: what it proposed that hasn't run is cancelled with it.
export async function revokeAccess(formData: FormData): Promise<void> {
  const user = await requireUser();
  await revokeGrant(user.id, String(formData.get("grantId") ?? ""));
  revalidatePath(PAGE);
}

// The person's answer on one move. A yes carries the amount and fingerprint the page showed, so it
// counts only for exactly that (src/lib/connectors/pipeline.ts).
export async function answerConnectorAction(formData: FormData): Promise<void> {
  if (!coreOn()) notFound();
  const user = await requireUser();
  const actionId = String(formData.get("actionId") ?? "");
  const yes = formData.get("answer") === "yes";
  try {
    await answerAction(
      user.id,
      actionId,
      yes
        ? {
            yes: true,
            amountCents: Number(formData.get("amountCents")),
            fingerprint: String(formData.get("fingerprint") ?? ""),
          }
        : { yes: false },
    );
  } catch (error) {
    // Refused: nothing changed, and the page shows where it stands.
    if (!(error instanceof ConnectorRefused)) throw error;
  }
  revalidatePath(PAGE);
}

export async function cancelConnectorAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  // Cancelling works whatever the switches say, so a person can always take something back.
  await cancelAction(user.id, String(formData.get("actionId") ?? ""));
  revalidatePath(PAGE);
}
