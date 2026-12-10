import Anthropic from "@anthropic-ai/sdk";
import { BILL_READ_MAX_TOKENS } from "@/config/bills";
import { anthropic, finishedText, llmEnabled, llmModel } from "@/lib/anthropic";
import { UNTRUSTED_TEXT_RULE } from "@/lib/untrusted-text";
import { parseReaderAnswer, READER_PROMPT, READER_SCHEMA, type ReaderAnswer } from "./schema";

// Claude reads one bill into the form in schema.ts: the file is sent as it is, the answer is held to a
// JSON schema and read again by hand. Claude only copies; checking is validate.ts. The client is
// handed in (the job passes meteredClaude(userId), tests pass a stub), so a test never reaches
// Anthropic. Never log the file or the answer: they are a company's bill.

// The model that reads a bill: BILL_READ_MODEL, else the app's ANTHROPIC_MODEL.
export const billReadModel = (): string => process.env.BILL_READ_MODEL?.trim() || llmModel();

export type BillFile = {
  bytes: Uint8Array;
  contentType: "application/pdf" | "image/jpeg" | "image/png" | "image/webp";
};

export type ReadOutcome =
  | { kind: "read"; answer: ReaderAnswer; model: string }
  // No key, or Claude is switched off: nothing was sent.
  | { kind: "unavailable" }
  // `again`: worth trying later (rate limit, server error, a dropped connection). Otherwise the
  // answer will not get better by asking the same thing again.
  | { kind: "failed"; reason: string; again: boolean };

const fileBlock = ({ bytes, contentType }: BillFile): Anthropic.ContentBlockParam => {
  const data = Buffer.from(bytes).toString("base64");
  return contentType === "application/pdf"
    ? { type: "document", source: { type: "base64", media_type: contentType, data } }
    : { type: "image", source: { type: "base64", media_type: contentType, data } };
};

export async function readBill(
  file: BillFile,
  { claude = anthropic }: { claude?: typeof anthropic } = {},
): Promise<ReadOutcome> {
  if (!llmEnabled()) return { kind: "unavailable" };
  const model = billReadModel();

  let text: string | null;
  try {
    const response = await claude().messages.create({
      model,
      max_tokens: BILL_READ_MAX_TOKENS,
      messages: [
        {
          role: "user",
          content: [
            fileBlock(file),
            { type: "text", text: `${READER_PROMPT}\n${UNTRUSTED_TEXT_RULE}` },
          ],
        },
      ],
      output_config: { effort: "low", format: { type: "json_schema", schema: READER_SCHEMA } },
    });
    text = finishedText(response);
  } catch (error) {
    if (error instanceof Anthropic.APIError) {
      // A dropped or timed-out connection has no status (APIConnectionError, APIConnectionTimeoutError);
      // a request timeout (408), a conflict (409), a rate limit (429) and a server error are all worth
      // another try.
      const status = error.status ?? 0;
      const again =
        status === 0 || status === 408 || status === 409 || status === 429 || status >= 500;
      return { kind: "failed", reason: status === 0 ? "api_connection" : `api_${status}`, again };
    }
    return { kind: "failed", reason: "error", again: true };
  }
  // Stopped early (too long for one answer) or refused: asking again gives the same.
  if (!text) return { kind: "failed", reason: "too_long", again: false };

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: "failed", reason: "not_json", again: true };
  }
  const answer = parseReaderAnswer(raw);
  if (!answer) return { kind: "failed", reason: "not_json", again: true };
  return { kind: "read", answer, model };
}
