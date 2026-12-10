import { NextResponse, type NextRequest } from "next/server";
import { businessEnabled } from "@/lib/bills/enabled";
import { billStatus } from "@/lib/bills/view";
import { getCurrentUser } from "@/lib/session";

// Where a bill is in being read: its status and a reason code, nothing else, for its owner only.
// Anyone else gets the same 404 as a missing id, and so does everyone while the bill check is off.

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export async function GET(
  _request: NextRequest,
  { params }: RouteContext<"/api/business/bills/[id]/status">,
) {
  if (!businessEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { id } = await params;
  const status = ID_PATTERN.test(id) ? await billStatus(user.id, id) : null;
  if (!status) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(status, { headers: { "cache-control": "private, no-store" } });
}
