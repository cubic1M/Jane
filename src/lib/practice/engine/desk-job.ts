import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { systemDb } from "@/lib/system-db";
import { replyAddress } from "@/lib/agent/mail";
import { loadAction } from "@/lib/agent/action";
import { DESKS } from "../world/desks";
import { practiceFactsOf } from "./facts";

// The job behind a practice email or call: the vendor's desk answers Jane's latest message, from its
// hidden rule sheet, and the answer arrives the way a real company's would (the reply address).

export async function deskReply(
  userId: string,
  actionId: string,
  {
    client = defaultClient,
    deliver,
  }: {
    client?: PrismaClient;
    deliver: (
      toAddress: string,
      mail: { from: string; subject: string; body: string; verified: boolean },
    ) => Promise<unknown>;
  },
): Promise<void> {
  const action = await loadAction(userId, actionId, client);
  const facts = action ? practiceFactsOf(action.decision.finding.evidence, actionId) : null;
  if (!action || !facts) return;
  const sent = await scopedFor(userId, client).agentMessages.findMany({
    where: { actionId, direction: "outbound" },
    orderBy: { createdAt: "asc" },
    select: { toAddress: true, subject: true, body: true },
  });
  const latest = sent.at(-1);
  if (!latest) return;
  const channel = /^Call\b/i.test(latest.subject) ? "call" : "email";
  const text = DESKS[facts.desk].reply({
    channel,
    said: sent.map((m) => m.body),
    ctx: facts.deskCtx,
  });
  const token = await systemDb(
    "The practice vendor replies by action id, as a real company's email would",
    client,
  ).action.findUnique({ where: { id: actionId }, select: { replyToken: true } });
  await deliver(replyAddress(token?.replyToken ?? ""), {
    from: latest.toAddress,
    subject: latest.subject.startsWith("Re: ") ? latest.subject : `Re: ${latest.subject}`,
    body: text,
    verified: true,
  });
}
