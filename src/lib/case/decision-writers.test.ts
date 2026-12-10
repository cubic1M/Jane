import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { isChoiceEvent } from "./decisions";

// An event that is a choice is never written without its decision. Read from the source with the
// type checker: every call that writes a case event says what kind of event it writes, and one that
// can be a choice (EVENT_KIND) must pass `decision` along. A new way of choosing that forgets its
// record fails here. (handOff and planSend only ever write choices, so their types require it.)

const NOT_APP_CODE = /\.test\.tsx?$|\.d\.ts$|__fixtures__|^src\/(generated|test-setup)\//;

// Each writer: where it is declared, which argument is the event, and which holds the decision.
const WRITERS: Record<string, { file: string; event: number; options: number }> = {
  moveCase: { file: "src/lib/case/log.ts", event: 2, options: 3 },
  advanceCase: { file: "src/lib/case/log.ts", event: 2, options: 3 },
  appendCaseEvent: { file: "src/lib/case/log.ts", event: 2, options: 3 },
  setStatus: { file: "src/lib/agent/action.ts", event: 2, options: 5 },
  // Its last argument holds both: { event, decision }.
  record: { file: "src/lib/agent/action.ts", event: 5, options: 5 },
};
// advanceCase hands its caller's options straight to moveCase; its own callers are checked.
const PASSES_ON = "src/lib/case/log.ts";

const property = (node: ts.Expression | undefined, name: string) =>
  node && ts.isObjectLiteralExpression(node)
    ? node.properties.find((p) => p.name && ts.isIdentifier(p.name) && p.name.text === name)
    : undefined;

// The `type` strings an event expression can have; a function gives what it returns.
function eventTypes(checker: ts.TypeChecker, node: ts.Node): string[] {
  let type = checker.getTypeAtLocation(node);
  const call = type.getCallSignatures()[0];
  if (call) type = call.getReturnType();
  const members = type.isUnion() ? type.types : [type];
  return members.flatMap((member) => {
    const symbol = member.getProperty("type");
    if (!symbol) return [];
    const of = checker.getTypeOfSymbolAtLocation(symbol, node);
    return (of.isUnion() ? of.types : [of]).flatMap((t) => (t.isStringLiteral() ? [t.value] : []));
  });
}

function missing(program: ts.Program, files: readonly string[]) {
  const checker = program.getTypeChecker();
  const found: string[] = [];
  let seen = 0;
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (!source) continue;
    const here = path.relative(process.cwd(), file);
    const visit = (node: ts.Node) => {
      ts.forEachChild(node, visit);
      if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return;
      const writer = WRITERS[node.expression.text];
      if (!writer) return;
      let symbol = checker.getSymbolAtLocation(node.expression);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      const declared = symbol?.declarations?.[0]?.getSourceFile().fileName;
      if (!declared?.endsWith(writer.file)) return;
      const options = node.arguments[writer.options];
      let event: ts.Node | undefined = node.arguments[writer.event];
      if (node.expression.text === "record") {
        const logged = property(node.arguments[writer.event], "event");
        event = logged && ts.isPropertyAssignment(logged) ? logged.initializer : undefined;
      }
      if (!event) return;
      const types = eventTypes(checker, event);
      seen += 1;
      const { line } = source.getLineAndCharacterOfPosition(node.getStart());
      const at = `${here}:${line + 1} ${node.expression.text}`;
      if (types.length === 0) found.push(`${at}: can't tell what it writes`);
      if (!types.some(isChoiceEvent) || property(options, "decision")) return;
      if (here === PASSES_ON && options && ts.isIdentifier(options)) return;
      found.push(`${at}: ${types.filter(isChoiceEvent).slice(0, 3).join(", ")} without a decision`);
    };
    visit(source);
  }
  return { found, seen };
}

const config = ts.parseJsonConfigFileContent(
  ts.readConfigFile("tsconfig.json", ts.sys.readFile).config,
  ts.sys,
  process.cwd(),
);
const sources = readdirSync("src", { recursive: true, encoding: "utf8" })
  .map((file) => path.join("src", file))
  .filter((file) => /\.tsx?$/.test(file) && !NOT_APP_CODE.test(file));
// Only the files that could be calling a writer.
const callers = sources.filter((file) =>
  new RegExp(`\\b(${Object.keys(WRITERS).join("|")})\\(`).test(readFileSync(file, "utf8")),
);

describe("an event that is a choice", { timeout: 120_000 }, () => {
  it("is written with its decision everywhere it is written", () => {
    const program = ts.createProgram(
      callers.map((f) => path.resolve(f)),
      config.options,
    );
    const { found, seen } = missing(
      program,
      callers.map((f) => path.resolve(f)),
    );
    expect(seen).toBeGreaterThan(25);
    expect(found).toEqual([]);
  });

  it("would be caught without one", () => {
    const sample = path.resolve("src/lib/__undecided_sample__.ts");
    const code = `
      import { advanceCase } from "@/lib/case/log";
      import { setStatus, record, type LoadedAction } from "@/lib/agent/action";
      declare const action: LoadedAction;
      declare const how: never;
      export const all = [
        advanceCase("u", "a", { type: "reply_kept", at: new Date(), messageId: "m", why: "taken" }),
        advanceCase("u", "a", { type: "reply_released", at: new Date() }),
        setStatus("u", action, { type: "switch_bound" }, {}, how),
        setStatus("u", action, { type: "finished" }, {}, how),
        record("u", "a", how, null, how, {
          event: (messageId) => ({ type: "reply_kept", at: new Date(), messageId, why: "taken" }),
        }),
      ];
    `;
    const host = ts.createCompilerHost(config.options);
    const read = host.getSourceFile.bind(host);
    host.getSourceFile = (file, language, ...rest) =>
      file === sample
        ? ts.createSourceFile(file, code, language, true)
        : read(file, language, ...rest);
    const exists = host.fileExists.bind(host);
    host.fileExists = (file) => file === sample || exists(file);
    const { found } = missing(ts.createProgram([sample], config.options, host), [sample]);
    expect(found.map((f) => f.split(": ")[1])).toEqual([
      "reply_kept without a decision",
      "switch_bound without a decision",
      "reply_kept without a decision",
    ]);
  });
});

describe("the decision record", () => {
  it("is written in one place", () => {
    const writes = sources.filter((file) =>
      /\bcaseDecisions?\s*\.\s*(create|createMany|upsert|update|updateMany|delete|deleteMany)\b|const decisions = [^;]*\.caseDecision\b/.test(
        readFileSync(file, "utf8"),
      ),
    );
    expect(writes).toEqual(["src/lib/case/log.ts"]);
  });
});
