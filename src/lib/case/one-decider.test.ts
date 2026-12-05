import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// One place decides what a case becomes: no code outside src/lib/case writes an action's status or
// agent state. Everything else says what happened (moveCase, setStatus, handOff) and the table
// answers. Read from the source, so a new write fails here.

const WRITES = new Set(["update", "updateMany", "updateManyAndReturn", "upsert"]);
const DECIDED = new Set(["status", "agentState"]);
const ALLOWED = new Set(["src/lib/case/log.ts"]);

const sources = readdirSync("src", { recursive: true, encoding: "utf8" })
  .map((file) => path.join("src", file))
  .filter(
    (file) =>
      /\.tsx?$/.test(file) &&
      !/\.test\.tsx?$|__fixtures__|^src\/(generated|test-setup|security\/access-proof)\//.test(
        file,
      ),
  );

// Every property name written anywhere inside an expression, spreads and conditions included.
function names(node: ts.Node): string[] {
  const found: string[] = [];
  const visit = (n: ts.Node) => {
    if (
      (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) &&
      ts.isIdentifier(n.name)
    ) {
      found.push(n.name.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

// `x.action.updateMany({ data: ... })` and `x.actions.update(...)`, with the columns each sets.
function actionWrites(file: string, code: string) {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      WRITES.has(node.expression.name.text) &&
      ts.isPropertyAccessExpression(node.expression.expression) &&
      /^actions?$/.test(node.expression.expression.name.text)
    ) {
      const argument = node.arguments[0];
      if (argument && ts.isObjectLiteralExpression(argument)) {
        for (const property of argument.properties) {
          const name = property.name && ts.isIdentifier(property.name) ? property.name.text : "";
          if (!["data", "update"].includes(name)) continue;
          const columns = names(property).filter((n) => DECIDED.has(n));
          if (columns.length > 0) {
            const { line } = source.getLineAndCharacterOfPosition(node.getStart());
            found.push(`${file}:${line + 1} writes ${[...new Set(columns)].join(", ")}`);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("what a case becomes", () => {
  it("is decided in one place: nothing else writes an action's status or agent state", () => {
    expect(sources.length).toBeGreaterThan(500);
    const found = sources
      .filter((file) => !ALLOWED.has(file))
      .flatMap((file) => actionWrites(file, readFileSync(file, "utf8")));
    expect(found).toEqual([]);
  });

  it("would see such a write", () => {
    const code = `
      db.actions.updateMany({ where: { id }, data: { agentState: "finished" } });
      tx.action.update({ where: { id }, data: { ...(done ? { status } : {}) } });
      db.actions.updateMany({ where: { status: "done" }, data: { savingHeldAt: now } });
    `;
    expect(actionWrites("sample.ts", code)).toEqual([
      "sample.ts:2 writes agentState",
      "sample.ts:3 writes status",
    ]);
  });
});
