import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BILL_READ_MAX_TOKENS } from "@/config/bills";
import { UNTRUSTED_TEXT_RULE } from "@/lib/untrusted-text";
import { billReadModel, readBill } from "./read";
import { READER_SCHEMA } from "./schema";
import { loadFixture } from "./test-fixtures";

// Claude is always the stub below: no test here, or anywhere in the bill check, reaches Anthropic.

const done = (text: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });

function stub(response: unknown) {
  const create = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  return { create, claude: (() => ({ messages: { create } })) as never };
}

const pdf = () => ({
  bytes: loadFixture("cable-three-page").bytes,
  contentType: "application/pdf" as const,
});

describe("reading a bill with Claude", () => {
  beforeEach(() => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    vi.stubEnv("ANTHROPIC_MODEL", "stub-default-model");
    vi.stubEnv("BILL_READ_MODEL", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("sends the PDF, the schema and the rules, and reads the answer back", async () => {
    const fixture = loadFixture("cable-three-page");
    const { create, claude } = stub(done(JSON.stringify(fixture.raw)));
    const result = await readBill(pdf(), { claude });
    expect(result).toMatchObject({ kind: "read", model: "stub-default-model" });
    if (result.kind !== "read" || !result.answer.isBill) throw new Error("expected a bill");
    expect(result.answer.lines).toHaveLength(fixture.answer.lines.length);

    expect(create).toHaveBeenCalledTimes(1);
    const request = (create.mock.calls[0] as unknown as [Record<string, unknown>])[0] as {
      model: string;
      max_tokens: number;
      messages: {
        content: { type: string; text?: string; source?: { media_type: string; data: string } }[];
      }[];
      output_config: { format: { type: string; schema: unknown } };
    };
    expect(request.max_tokens).toBe(BILL_READ_MAX_TOKENS);
    expect(request.output_config.format).toEqual({ type: "json_schema", schema: READER_SCHEMA });
    const [file, prompt] = request.messages[0].content;
    expect(file.type).toBe("document");
    expect(file.source?.media_type).toBe("application/pdf");
    expect(Buffer.from(file.source!.data, "base64").equals(Buffer.from(pdf().bytes))).toBe(true);
    expect(prompt.text).toContain(UNTRUSTED_TEXT_RULE);
  });

  it("sends a picture as an image", async () => {
    const { create, claude } = stub(done(JSON.stringify({ is_bill: false })));
    await readBill({ bytes: loadFixture("image-png").bytes, contentType: "image/png" }, { claude });
    const request = (create.mock.calls[0] as unknown as [Record<string, unknown>])[0] as {
      messages: { content: { type: string }[] }[];
    };
    expect(request.messages[0].content[0].type).toBe("image");
  });

  it("reads a document that is not a bill as one", async () => {
    const { claude } = stub(done(JSON.stringify({ is_bill: false })));
    expect(await readBill(pdf(), { claude })).toMatchObject({
      kind: "read",
      answer: { isBill: false },
    });
  });

  it("uses BILL_READ_MODEL when it is set, and the app's model when not", async () => {
    expect(billReadModel()).toBe("stub-default-model");
    vi.stubEnv("BILL_READ_MODEL", " stub-reader-model ");
    expect(billReadModel()).toBe("stub-reader-model");
    const { create, claude } = stub(done(JSON.stringify({ is_bill: false })));
    await readBill(pdf(), { claude });
    expect((create.mock.calls[0] as unknown as [{ model: string }])[0].model).toBe(
      "stub-reader-model",
    );
  });

  it("sends nothing without a key", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const { create, claude } = stub(done("{}"));
    expect(await readBill(pdf(), { claude })).toEqual({ kind: "unavailable" });
    expect(create).not.toHaveBeenCalled();
  });

  it("sends nothing while Claude is switched off", async () => {
    vi.stubEnv("KILL_CLAUDE", "1");
    const { create, claude } = stub(done("{}"));
    expect(await readBill(pdf(), { claude })).toEqual({ kind: "unavailable" });
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    [429, true],
    [500, true],
    [529, true],
    [400, false],
    [401, false],
    [413, false],
  ])("an API error %i is worth another try: %s", async (status, again) => {
    const { claude } = stub(new Anthropic.APIError(status, undefined, "nope", undefined));
    expect(await readBill(pdf(), { claude })).toEqual({
      kind: "failed",
      reason: `api_${status}`,
      again,
    });
  });

  it("a dropped connection is worth another try", async () => {
    const { claude } = stub(new Error("socket hang up"));
    expect(await readBill(pdf(), { claude })).toEqual({
      kind: "failed",
      reason: "error",
      again: true,
    });
  });

  it("an answer cut off for length is too long, and asking again would not help", async () => {
    const { claude } = stub({ stop_reason: "max_tokens", content: [{ type: "text", text: "{" }] });
    expect(await readBill(pdf(), { claude })).toEqual({
      kind: "failed",
      reason: "too_long",
      again: false,
    });
    const refused = stub({ stop_reason: "refusal", content: [] });
    expect(await readBill(pdf(), { claude: refused.claude })).toMatchObject({ reason: "too_long" });
  });

  it.each(["not json", "[1,2]", "null", '"text"'])(
    "an answer of %s is not JSON the form needs",
    async (text) => {
      const { claude } = stub(done(text));
      expect(await readBill(pdf(), { claude })).toEqual({
        kind: "failed",
        reason: "not_json",
        again: true,
      });
    },
  );

  it("never puts the file or the answer in an error", async () => {
    const { claude } = stub(new Anthropic.APIError(500, undefined, "SECRET-BILL-TEXT", undefined));
    expect(JSON.stringify(await readBill(pdf(), { claude }))).not.toContain("SECRET-BILL-TEXT");
  });
});
