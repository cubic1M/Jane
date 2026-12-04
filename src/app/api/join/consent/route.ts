import { NextResponse } from "next/server";
import { joinPageOn } from "@/config/join";
import { TERMS_VERSION } from "@/config/legal";
import { recordJoinConsents } from "@/lib/join/consent";
import { readJoinRequest } from "@/lib/join/request";
import { limitOrNull } from "@/lib/rate-limit";
import { detailsFrom } from "@/lib/request-details";
import { getCurrentUser } from "@/lib/session";
import { isTrialUser } from "@/lib/trial-ids";

// The sign-up page's phone number and two boxes (/join), saved before the bank link is asked for.
export async function POST(request: Request) {
  // Off: as if the route weren't there.
  if (!joinPageOn()) return new NextResponse(null, { status: 404 });
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  // A sample person's session isn't anyone's own number or permission.
  if (isTrialUser(user.id)) {
    return NextResponse.json({ error: "Sign up first." }, { status: 403 });
  }
  if (user.termsVersion !== TERMS_VERSION) {
    return NextResponse.json({ error: "Accept the Terms first." }, { status: 403 });
  }
  const limited = await limitOrNull("join", user.id);
  if (limited) return limited;

  const read = readJoinRequest(await request.json().catch(() => null));
  if (!read.ok) return NextResponse.json({ error: read.error }, { status: read.status });
  const from = detailsFrom(request.headers);
  await recordJoinConsents(user.id, read.phone, { ip: from.ip, userAgent: from.user_agent });
  return NextResponse.json({ ok: true }, { status: 201 });
}
