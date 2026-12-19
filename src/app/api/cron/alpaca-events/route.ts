import { NextResponse } from "next/server";
import { EventsUnread, eventsBlocked, readAlpacaEvents } from "@/lib/connectors/alpaca/events";
import { requeueStranded } from "@/lib/connectors/requeue";
import { cronAuthorized } from "@/lib/cron-auth";
import { recordRun } from "@/lib/health";

// Alpaca's event streams for the sandbox adapters (spec step 302, src/lib/connectors/alpaca/
// events.ts): each stream read from its stored cursor, each event applied once, each move moved on
// through the pipeline; and, first, any approved move whose job was never queued gets one
// (src/lib/connectors/requeue.ts). With CRON_SECRET only. Nothing at all happens (no network, no
// write, not even the run's own record) unless the permission core's switch is on and both of
// Alpaca's keys are set, and the core's switch is declared nowhere yet, so today it answers
// { ran: false }. Not in vercel.json's schedule: scheduling it is the founders' call once the core
// can be turned on, and until then a founder's sandbox run calls it by hand.
export const maxDuration = 120;

export async function GET(request: Request) {
  if (!cronAuthorized(request, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const blocked = await eventsBlocked(process.env);
  if (blocked) return NextResponse.json({ ran: false, why: blocked });
  try {
    const run = await recordRun("alpaca-events", async () => {
      const requeued = await requeueStranded();
      return { ...(await readAlpacaEvents({ env: process.env })), requeued };
    });
    return NextResponse.json(run);
  } catch (error) {
    // A stream that couldn't be read: the run is recorded as failed; the others' cursors moved on.
    if (!(error instanceof EventsUnread)) throw error;
    return NextResponse.json({ ran: true, streams: error.streams }, { status: 502 });
  }
}
