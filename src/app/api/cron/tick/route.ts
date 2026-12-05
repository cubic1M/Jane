import { NextResponse } from "next/server";
import { tick } from "@/lib/case/tick";
import { cronAuthorized } from "@/lib/cron-auth";
import { log } from "@/lib/log";

export const maxDuration = 120;

// The agent's due jobs (src/lib/case/tick.ts), for a Vercel Cron every minute. Nothing schedules it
// until vercel.json lists it: the daily jobs drain the queue meanwhile. It records no run: most
// minutes it has nothing to do, and a row and a ping a minute would be most of what it did.
export async function GET(request: Request) {
  if (!cronAuthorized(request, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const summary = await tick();
  if (summary.due) log.info("Tick", { ...summary });
  return NextResponse.json(summary);
}
