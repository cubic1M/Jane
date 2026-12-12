import { AGENT_FOLLOW_UP_DAYS } from "@/config/agent";
import type { PrismaClient } from "@/generated/prisma/client";
import { goAhead } from "@/lib/case/choices";
import type { CaseEvent } from "@/lib/case/events";
import { DAY_MS } from "@/lib/dates";
import type { LoadedAction, Options } from "@/lib/agent/action";
import { pendingSend, planSend, type PlannedSend, type StepResult } from "@/lib/agent/send";
import { practiceFactsOf } from "./facts";

// One step of a practice case: its first email, or the check of next month's bill. Everything else
// the agent does comes from a reply or a send job. The check of the bill is the referee's
// (./referee.ts), handed in: this file is Jane's side and knows nothing of a vendor's rules.

type Deps = {
  client: PrismaClient;
  now: Date;
  notify: NonNullable<Options["notify"]>;
  send: (planned: PlannedSend) => Promise<StepResult>;
  checkBill: (
    userId: string,
    action: LoadedAction,
    billId: string,
    deps: { client: PrismaClient; now: Date; notify: NonNullable<Options["notify"]> },
  ) => Promise<StepResult>;
};

export async function practiceStep(
  userId: string,
  action: LoadedAction,
  { client, now, notify, send, checkBill }: Deps,
): Promise<StepResult> {
  const facts = practiceFactsOf(action.decision.finding.evidence, action.id);
  if (!facts) throw new Error("This isn't a practice case");
  if (action.agentState === "switching")
    return checkBill(userId, action, facts.billId, { client, now, notify });
  if (action.agentState !== "working" || action.agentMessages.length > 0) return "waiting";
  if (await pendingSend(action.id, client)) return "waiting";
  const next = new Date(now.getTime() + AGENT_FOLLOW_UP_DAYS * DAY_MS);
  const planned = await planSend(
    userId,
    action.id,
    {
      event: { type: "request_due", at: now, channel: "email" } as CaseEvent,
      decision: goAhead("email"),
      send: "request",
      data: { agentNextAt: next },
      where: { agentNextAt: action.agentNextAt },
    },
    { client, now },
  );
  return planned ? send(planned) : "waiting";
}
