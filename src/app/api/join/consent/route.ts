import { NextResponse } from "next/server";
import { joinPageOn } from "@/config/join";
import { TERMS_VERSION } from "@/config/legal";
import { joinStatus, recordJoinConsents } from "@/lib/join/consent";
import { joinFinished, readJoinRequest } from "@/lib/join/request";
import { limitOrNull } from "@/lib/rate-limit";
import { detailsFrom } from "@/lib/request-details";
import { getCurrentUser } from "@/lib/session";
import { acceptTerms } from "@/lib/terms";
import { isTrialUser } from "@/lib/trial-ids";

// Who may ask here: someone signed in, while the page is on, who isn't a sample person.
async function asker() {
  // Off: as if the route weren't there.
  if (!joinPageOn()) return new NextResponse(null, { status: 404 });
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  // A sample person's session isn't anyone's own number or permission.
  if (isTrialUser(user.id)) {
    return NextResponse.json({ error: "Sign up first." }, { status: 403 });
  }
  return user;
}

// What is stored, for the page to ask after a save that didn't answer well: the answer can be lost,
// or something can fail after the write. The person's own number, to them alone.
export async function GET() {
  const user = await asker();
  if (user instanceof Response) return user;
  const status = await joinStatus(user.id);
  return NextResponse.json(
    { phone: status.phone, finished: joinFinished(status, user.termsVersion) },
    { headers: { "cache-control": "no-store" } },
  );
}

// The sign-up page's phone number and two boxes (/join), saved before the bank link is asked for.
// The page says ticking them also agrees to the Terms, so that is recorded here too: the Plaid
// routes keep refusing anyone without it.
export async function POST(request: Request) {
  const user = await asker();
  if (user instanceof Response) return user;
  const limited = await limitOrNull("join", user.id);
  if (limited) return limited;

  const read = readJoinRequest(await request.json().catch(() => null), user.email ?? "");
  if (!read.ok) return NextResponse.json({ error: read.error }, { status: read.status });
  const from = detailsFrom(request.headers);
  await recordJoinConsents(user.id, read.phone, { ip: from.ip, userAgent: from.user_agent });
  // The wording they sent back names today's Terms (readJoinRequest).
  if (user.termsVersion !== TERMS_VERSION) await acceptTerms(user.id, { via: "join" });
  return NextResponse.json({ ok: true }, { status: 201 });
}
