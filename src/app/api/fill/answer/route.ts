import { NextResponse } from "next/server";
import { beforeTerms } from "@/lib/before-terms";
import { cappedText } from "@/lib/capped-text";
import { log } from "@/lib/log";
import { answerBlank } from "@/lib/prefill/answer";
import { limitOrNull } from "@/lib/rate-limit";
import { RecordStoreError } from "@/lib/record/subject";
import { getCurrentUser } from "@/lib/session";

// One answer to a blank on a fill sheet. The body is { entry, ref, blank, value, applied? } and is
// NEVER logged or put in an error: it holds what the person typed. The ref is resolved to the
// signed-in person's own finding or tax year by the server (src/lib/prefill/load/sheet.ts); another
// person's ref and a made-up one are the same 404. The value is checked by the blank's own type
// through the record store's validators, and kept only through the store (a sample person's and a
// sensitive company's answer is applied in memory and nothing is written). The reply is the fresh
// sheet.

const MAX_BODY = 4 * 1024;
const ID = /^[a-z0-9-]{1,60}$/;
const REF = /^[A-Za-z0-9_-]{1,64}$/;
const BLANK = /^[a-z0-9_]{1,40}$/;
const TRY_AGAIN = "That wasn't saved. Try again.";

type Parsed = {
  entry: string;
  ref: string;
  blank: string;
  value: string;
  applied: { blank: string; value: string }[];
};

function parse(body: unknown): Parsed | null {
  if (!body || typeof body !== "object") return null;
  const { entry, ref, blank, value, applied } = body as Record<string, unknown>;
  if (typeof entry !== "string" || !ID.test(entry)) return null;
  if (typeof ref !== "string" || !REF.test(ref)) return null;
  if (typeof blank !== "string" || !BLANK.test(blank)) return null;
  if (typeof value !== "string") return null;
  if (applied !== undefined && !Array.isArray(applied)) return null;
  const earlier: Parsed["applied"] = [];
  for (const one of applied ?? []) {
    const { blank: b, value: v } = (one ?? {}) as Record<string, unknown>;
    if (typeof b !== "string" || !BLANK.test(b) || typeof v !== "string") return null;
    earlier.push({ blank: b, value: v });
  }
  return { entry, ref, blank, value, applied: earlier };
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const unaccepted = beforeTerms(user);
  if (unaccepted) return unaccepted;
  const limited = await limitOrNull("fillAnswers", user.id);
  if (limited) return limited;

  const text = await cappedText(request, MAX_BODY);
  if (text === null) return NextResponse.json({ error: "That is too long." }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const input = parse(body);
  if (!input) return NextResponse.json({ error: "Invalid answer" }, { status: 400 });

  try {
    const result = await answerBlank(user.id, input);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ view: result.view, kept: result.kept, note: result.note });
  } catch (error) {
    // The kind of failure and nothing else: the person's words are never in a log.
    log.error("Answering a fill sheet failed", {
      code: error instanceof RecordStoreError ? error.code : "unknown",
    });
    return NextResponse.json({ error: TRY_AGAIN }, { status: 500 });
  }
}
