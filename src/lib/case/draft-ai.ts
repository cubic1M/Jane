import { llmModel } from "@/lib/anthropic";
import type { DraftResult } from "@/lib/drafts";
import { modelCode, type AiPart } from "./decisions";

// What the AI did for a message or a call script (src/lib/drafts.ts), for the case's decision
// record: the model, how long it took and whether what it wrote was used. Null when it wasn't asked.
export function draftAiPart(draft: DraftResult | null, ms: number): AiPart | null {
  if (!draft || (draft.kind === "template" && draft.reason === "no_api_key")) return null;
  const used = draft.kind === "llm";
  return {
    model: modelCode(used ? draft.model : llmModel()),
    ms: Math.round(ms),
    inputTokens: null,
    outputTokens: null,
    passed: used ? ["answered", "readable", "message_checks"] : [],
    // Why its words weren't used: "refused", "invalid" or "guardrails".
    failed: used ? [] : [draft.reason],
    used,
  };
}
