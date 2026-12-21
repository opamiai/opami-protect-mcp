import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import ts from "typescript";
import { ok } from "../src/tool-result.js";
import { detectPiiInput, detectPiiOutput } from "../src/tools/detect-pii.js";
import { protectFileInput, protectFileOutput } from "../src/tools/protect-file.js";
import { protectTextInput, protectTextOutput } from "../src/tools/protect-text.js";
import { restoreTextInput, restoreTextOutput } from "../src/tools/restore-text.js";

const ROOT = resolve(import.meta.dirname, "..");

// ---- compile-time checks (enforced by `npm run typecheck`) ----

expectTypeOf<z.infer<z.ZodObject<typeof protectTextInput>>>().toEqualTypeOf<{
  text: string;
  exclude?: string[] | undefined;
  output?: "placeholders" | "replace" | undefined;
  conversation?: string | undefined;
  return_map?: boolean | undefined;
}>();
expectTypeOf<z.infer<z.ZodObject<typeof protectFileInput>>>().toEqualTypeOf<{
  path: string;
  exclude?: string[] | undefined;
  conversation?: string | undefined;
}>();
expectTypeOf<z.infer<z.ZodObject<typeof detectPiiInput>>>().toEqualTypeOf<{
  text: string;
  exclude?: string[] | undefined;
}>();
expectTypeOf<z.infer<z.ZodObject<typeof restoreTextInput>>>().toEqualTypeOf<{
  text: string;
  map_id?: string | undefined;
  conversation?: string | undefined;
}>();

const usage = { characters: 1, cost_eur: "0.001" };
export const validOutputs = [
  ok(protectTextOutput, { output: "placeholders", placeholder_text: "[A_1]", map_id: "m", usage, request_id: "r" }),
  ok(protectFileOutput, { placeholder_text: "[A_1]", map_id: "m", placeholder_count: 1, usage, request_id: "r" }),
  ok(detectPiiOutput, {
    detections: [{ text: "a", type: "t", start: 0, end: 1, entity_id: "e", score: 1 }],
    usage,
    model_ms: null,
    request_id: "r",
  }),
  ok(restoreTextOutput, { restored_text: "a", restored_count: 1, not_found_count: 0 }),
];

/** Never called: it only has to fail to compile if a bad output is accepted. */
export function rejectsBadOutputs(): void {
  // @ts-expect-error -- missing required field (not_found_count)
  ok(restoreTextOutput, { restored_text: "a", restored_count: 1 });
  // @ts-expect-error -- extra field not in the schema
  ok(restoreTextOutput, { restored_text: "a", restored_count: 1, not_found_count: 0, extra: 1 });
  // @ts-expect-error -- value outside the enum
  ok(protectTextOutput, { output: "other", usage, request_id: "r" });
  // @ts-expect-error -- wrong field type (number instead of string)
  ok(restoreTextOutput, { restored_text: 5, restored_count: 1, not_found_count: 0 });
}

// ---- runtime checks ----

function listTs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts"))
    .map((e) => join(e.parentPath, e.name))
    .sort();
}

const srcFiles = listTs(join(ROOT, "src"));
const toolFiles = srcFiles.filter((f) => relative(join(ROOT, "src"), f).startsWith("tools/"));

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true);
}
function where(sf: ts.SourceFile, node: ts.Node): string {
  const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return `${relative(ROOT, sf.fileName)}:${line + 1}`;
}
function walk(node: ts.Node, visit: (n: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (c) => walk(c, visit));
}

describe("strict types", () => {
  it("tsconfig keeps strictness on and covers every src file", () => {
    const configPath = join(ROOT, "tsconfig.json");
    const read = ts.readConfigFile(configPath, ts.sys.readFile);
    expect(read.error).toBeUndefined();
    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, ROOT);
    const o = parsed.options;
    expect(o.strict).toBe(true);
    expect(o.noImplicitAny).not.toBe(false);
    expect(o.strictNullChecks).not.toBe(false);
    expect(o.strictFunctionTypes).not.toBe(false);
    expect(o.strictBindCallApply).not.toBe(false);
    expect(o.strictPropertyInitialization).not.toBe(false);
    expect(o.noImplicitThis).not.toBe(false);
    expect(o.useUnknownInCatchVariables).not.toBe(false);
    expect(o.alwaysStrict).not.toBe(false);
    expect(o.noEmit).toBe(true);
    expect(o.noUncheckedIndexedAccess).toBe(true);
    expect(o.exactOptionalPropertyTypes).toBe(true);
    expect(o.verbatimModuleSyntax).toBe(true);
    expect(o.isolatedModules).toBe(true);
    expect(o.skipLibCheck).toBe(true);
    const names = new Set(parsed.fileNames.map((f) => resolve(f)));
    const missing = srcFiles.filter((f) => !names.has(resolve(f)));
    expect(missing).toEqual([]);
  });

  it("typecheck script is tsc --noEmit", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["typecheck"]).toBe("tsc --noEmit");
  });

  it("src has no any type node", () => {
    const hits: string[] = [];
    for (const f of srcFiles) {
      const sf = parse(f);
      walk(sf, (n) => {
        if (n.kind === ts.SyntaxKind.AnyKeyword) hits.push(where(sf, n));
      });
    }
    expect(hits).toEqual([]);
  });

  it("src has no ts or eslint suppression comments", () => {
    const hits: string[] = [];
    const re = /@ts-ignore|@ts-nocheck|@ts-expect-error|eslint-disable[^\n]*(no-explicit-any|no-unsafe-)/;
    for (const f of srcFiles) {
      readFileSync(f, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (re.test(line)) hits.push(`${relative(ROOT, f)}:${i + 1}`);
        });
    }
    expect(hits).toEqual([]);
  });

  it("every ok() call in src/tools passes an …Output schema first", () => {
    const hits: string[] = [];
    let calls = 0;
    for (const f of toolFiles) {
      const sf = parse(f);
      walk(sf, (n) => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "ok") {
          calls++;
          const first = n.arguments[0];
          if (!first || !ts.isIdentifier(first) || !first.text.endsWith("Output")) hits.push(where(sf, n));
        }
      });
    }
    expect(calls).toBeGreaterThanOrEqual(5);
    expect(hits).toEqual([]);
  });

  it("registerTool handlers have no parameter type annotations", () => {
    const hits: string[] = [];
    for (const f of toolFiles) {
      const sf = parse(f);
      let found = 0;
      walk(sf, (n) => {
        if (
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          n.expression.name.text === "registerTool"
        ) {
          found++;
          const last = n.arguments[n.arguments.length - 1];
          if (!last || !(ts.isArrowFunction(last) || ts.isFunctionExpression(last))) {
            hits.push(`${where(sf, n)} (last argument is not a function)`);
            return;
          }
          for (const p of last.parameters) {
            if (p.type !== undefined) hits.push(where(sf, p));
          }
        }
      });
      if (found === 0) hits.push(`${relative(ROOT, f)} has no registerTool call`);
    }
    expect(hits).toEqual([]);
  });
});
