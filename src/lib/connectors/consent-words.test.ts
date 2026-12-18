import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXACT_TEXT_SCOPES } from "@/config/connectors";
import {
  isCodeFile,
  isTestCode,
  splitCode,
} from "../../../.github/scripts/gates/money-switches.mjs";
import { consentWords } from "./consent";
import { allConnectors } from "./registry";

// A legal scope (EXACT_TEXT_SCOPES) can be agreed to only in wording the partner and counsel
// approved, with its version. Jane writes none of it: until Cameron and counsel supply the words,
// no adapter in the app carries any, so no such scope can be granted.

describe("a legal scope's words", () => {
  const LEGAL = EXACT_TEXT_SCOPES[0]!;
  // Test only: stands in for wording nobody has approved.
  const stand = (text: string, version: string) =>
    consentWords({ name: "Fake Bank", consentText: { [LEGAL]: { text, version } } }, [LEGAL]);

  it("need the approved text and its version, both", () => {
    expect(consentWords({ name: "Fake Bank" }, [LEGAL])).toBeNull();
    expect(stand("", "v1")).toBeNull();
    expect(stand("   ", "v1")).toBeNull();
    expect(stand("TEST ONLY wording", "")).toBeNull();
    expect(stand("TEST ONLY wording", "  ")).toBeNull();
    expect(stand(" TEST ONLY wording ", " v1 ")).toBe(
      "Fake Bank may:\n- TEST ONLY wording (version v1)",
    );
  });

  // The words reach an adapter through `consentText`, however they are attached: an object written
  // out, a named constant (`consentText: ACH_WORDS`) or shorthand (`{ consentText }`). So the
  // tripwire is the name itself: in the app's code, comments aside, only the adapter's type and
  // the code that reads it name it. A file that carries words has to be added here, which is the
  // moment to ask whose words they are.
  describe("are carried by no adapter in the app yet", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : [path];
      });
    const mentions = (text: string) =>
      text.includes("consentText")
        ? (splitCode(text).code.match(/\bconsentText\b/g)?.length ?? 0)
        : 0;
    const naming = (source: { path: string; text: string }[]) =>
      Object.fromEntries(
        source
          .map(({ path, text }) => [path, mentions(text)] as const)
          .filter(([, count]) => count > 0),
      );
    const TYPES = "src/lib/connectors/types.ts";
    const CONSENT = "src/lib/connectors/consent.ts";

    it("in the source: only its type and the code that reads it name consentText", () => {
      // Every file the switch gate reads as code, whatever its extension; tests, fixtures and
      // generated code aside.
      const source = files("src")
        .filter((path) => isCodeFile(path) && !isTestCode(path))
        .filter((path) => !path.startsWith("src/generated/"))
        .map((path) => ({ path, text: readFileSync(path, "utf8") }));
      expect(source.length).toBeGreaterThan(1000);
      // The type (Connector.consentText), and scopeWords and consentWords, which read it: once
      // where it is read, and twice in the types of what they are given.
      expect(naming(source)).toEqual({ [TYPES]: 1, [CONSENT]: 3 });
      const consent = splitCode(readFileSync(CONSENT, "utf8")).code;
      expect(consent.match(/\bconnector\.consentText\?\.\[scope\]/g)).toHaveLength(1);
      expect(consent.match(/"consentText">/g)).toHaveLength(2);
      expect(splitCode(readFileSync(TYPES, "utf8")).code).toMatch(/^ {2}consentText\?: Partial</m);
    });

    it("sees the words however a file attaches them, and not a comment about them", () => {
      const count = (text: string) => naming([{ path: "src/lib/connectors/x.ts", text }]);
      const carried = { "src/lib/connectors/x.ts": 1 };
      for (const text of [
        'export const x = { consentText: { ach_debit_authorization: { version: "1", text: "…" } } };',
        "export const x = { consentText: ACH_WORDS };",
        "export const x = { consentText };",
        "x.consentText = ACH_WORDS;",
        'const { consentText: words } = require("./words");',
      ]) {
        expect(count(text), text).toEqual(carried);
      }
      expect(count("const consentText = WORDS;\nexport const x = { consentText };")).toEqual({
        "src/lib/connectors/x.ts": 2,
      });
      expect(count("// consentText comes from Cameron and counsel\nexport const x = {};")).toEqual(
        {},
      );
    });

    it("in the registry: no registered adapter carries any", () => {
      expect(
        allConnectors()
          .filter((connector) => connector.consentText !== undefined)
          .map((connector) => connector.id),
      ).toEqual([]);
    });
  });
});
