import { NextResponse } from "next/server";
import { beforeTerms } from "@/lib/before-terms";
import { cappedText } from "@/lib/capped-text";
import { log } from "@/lib/log";
import { isFillAction, recordFillEvent } from "@/lib/prefill/event";
import { limitOrNull } from "@/lib/rate-limit";
import { getCurrentUser } from "@/lib/session";

// A step in the fill sheet's funnel: { entry, ref, action }. It writes only analytics_events, with
// the entry's id and counts (src/lib/prefill/event.ts), never a value; trial people are skipped by
// `track`. The ref is resolved to the signed-in person's own finding or tax year. The body is never
// logged.

const MAX_BODY = 1024;
const ID = /^[a-z0-9-]{1,60}$/;
const REF = /^[A-Za-z0-9_-]{1,64}$/;

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  // As the answer route: nothing is taken before the current Terms are accepted.
  const unaccepted = beforeTerms(user);
  if (unaccepted) return unaccepted;
  const limited = await limitOrNull("fillEvents", user.id);
  if (limited) return limited;

  const text = await cappedText(request, MAX_BODY);
  if (text === null) return NextResponse.json({ ok: false }, { status: 413 });
  let body: Record<string, unknown> | null;
  try {
    body = JSON.parse(text) as Record<string, unknown> | null;
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const { entry, ref, action } = body ?? {};
  if (
    typeof entry !== "string" ||
    !ID.test(entry) ||
    typeof ref !== "string" ||
    !REF.test(ref) ||
    !isFillAction(action)
  ) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  try {
    const found = await recordFillEvent(user.id, { entry, ref, action });
    return found
      ? NextResponse.json({ ok: true })
      : NextResponse.json({ ok: false }, { status: 404 });
  } catch (error) {
    log.error("Recording a fill event failed", {
      name: error instanceof Error ? error.name : "unknown",
    });
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
