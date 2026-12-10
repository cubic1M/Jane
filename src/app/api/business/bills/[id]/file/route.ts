import { NextResponse, type NextRequest } from "next/server";
import { businessEnabled } from "@/lib/bills/enabled";
import { openBillFile } from "@/lib/bills/file";
import { DOCUMENT_FILE_CSP } from "@/lib/security-headers";
import { getCurrentUser } from "@/lib/session";

// One uploaded bill, decrypted, for its owner only. This is /api/documents/[documentId]'s route with
// the same headers: anyone else gets the same 404 as a missing id; images open in the browser,
// sandboxed; a PDF always downloads (Chrome won't show a PDF in a sandboxed document);
// ?download=1 saves an image too; `nosniff`, a `sandbox` Content-Security-Policy
// (DOCUMENT_FILE_CSP, which next.config.ts sets after the API policy) and no caching. While the bill
// check is off the answer is a 404 for everyone.

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

// The name for the download header: plain ASCII for old browsers, the real name encoded.
function disposition(type: "inline" | "attachment", fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export async function GET(
  request: NextRequest,
  { params }: RouteContext<"/api/business/bills/[id]/file">,
) {
  if (!businessEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { id } = await params;
  const file = ID_PATTERN.test(id) ? await openBillFile(user.id, id) : null;
  if (!file) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const download =
    file.contentType === "application/pdf" || request.nextUrl.searchParams.get("download") === "1";
  return new NextResponse(new Uint8Array(file.bytes), {
    headers: {
      "content-type": file.contentType,
      "content-length": String(file.bytes.length),
      "content-disposition": disposition(download ? "attachment" : "inline", file.fileName),
      "x-content-type-options": "nosniff",
      // A crafted image opened inline can't run script on Jane's origin.
      "content-security-policy": DOCUMENT_FILE_CSP,
      "cache-control": "private, no-store",
    },
  });
}
