import { NextResponse } from "next/server";
import { isJaneCashFrom } from "@/config/jane-cash";
import { beforeTerms } from "@/lib/before-terms";
import { joinJaneCashWaitlist } from "@/lib/jane-cash/waitlist";
import { limitOrNull } from "@/lib/rate-limit";
import { getCurrentUser } from "@/lib/session";

// Joins the Jane Cash waitlist (spec step 298) from an idle-cash card, its plan item or the box on
// /report: the only way in, since the chat offers no join. Its own write, never a decision, so a
// card stays unanswered. One tap joins; another answers the same with added: false and changes
// nothing.
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const unaccepted = beforeTerms(user);
  if (unaccepted) return unaccepted;
  const limited = await limitOrNull("janeCashWaitlist", user.id);
  if (limited) return limited;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const from =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>).from
      : undefined;
  if (!isJaneCashFrom(from)) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const { added } = await joinJaneCashWaitlist(user.id, { from });
  return NextResponse.json({ ok: true, added });
}
