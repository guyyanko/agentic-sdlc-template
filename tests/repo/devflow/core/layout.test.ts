import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { GIT_READS, STEPS } from "../../../../scripts/devflow/flow/run.ts";

const DEVFLOW = join(import.meta.dirname, "../../../../scripts/devflow");
const files = (readdirSync(DEVFLOW, { recursive: true }) as string[]).filter((f) =>
  f.endsWith(".ts"),
);
const read = (file: string) => readFileSync(join(DEVFLOW, file), "utf8");

/** A string that starts a GraphQL operation or fragment. */
const hasGraphQl = (source: string) =>
  /["'`]\s*(?:query|mutation|subscription)\b[\s\w]*(?:\([^)]*\))?\s*\{/.test(source) ||
  /["'`]\s*fragment\s+\w+\s+on\s+\w+/.test(source) ||
  /["'`]\s*\{\s*[a-z]\w*\s*[({]/.test(source);

/** Imports that are neither a node: built-in nor a .ts file inside the folder. */
function strayImports(file: string, source: string): string[] {
  const found = source.matchAll(
    /(?:\bfrom\s+|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g,
  );
  return [...found]
    .map((m) => m[1] as string)
    .filter((spec) => {
      if (spec.startsWith("node:")) return false;
      if (!spec.startsWith(".") || !spec.endsWith(".ts")) return true;
      const target = resolve(DEVFLOW, dirname(file), spec);
      return relative(DEVFLOW, target).split(sep)[0] === "..";
    });
}

const startsPrograms = (source: string) =>
  /(?:\bfrom\s+|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'](?:node:)?child_process["']/.test(source);

/** Imports of a file that lead into flow/. */
function intoFlow(file: string, source: string): string[] {
  const found = source.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)["'](\.[^"']*)["']/g);
  return [...found]
    .map((m) => m[1] as string)
    .filter((spec) => {
      const target = resolve(DEVFLOW, dirname(file), spec);
      return relative(DEVFLOW, target).split(sep)[0] === "flow";
    });
}

const namesTheFlow = (source: string) => /request\.sh|build\//.test(source);
const below = (folder: string) => files.filter((f) => f.startsWith(folder + sep));

describe("the lifecycle commands' place in the folder", () => {
  it("starts programs in flow/run.ts and nowhere else", () => {
    expect(files.filter((f) => startsPrograms(read(f)))).toEqual([join("flow", "run.ts")]);
  });

  it("would see another file that starts programs", () => {
    for (const bad of [
      'import { spawn } from "node:child_process";',
      'const c = await import("node:child_process");',
      'const d = require("child_process");',
    ]) {
      expect(startsPrograms(bad), bad).toBe(true);
    }
    expect(startsPrograms('// no child_process here\nimport "node:fs";')).toBe(false);
  });

  it("has nothing in linear/ or core/ that imports from flow/", () => {
    const lower = [...below("linear"), ...below("core")];
    expect(lower.length).toBeGreaterThan(15);
    expect(lower.flatMap((f) => intoFlow(f, read(f)))).toEqual([]);
  });

  it("would see an import from flow/", () => {
    const bad = 'import { a } from "../../flow/run.ts";\nawait import("../../flow/linear.ts");';
    expect(intoFlow(join("linear", "commands", "x.ts"), bad)).toEqual([
      "../../flow/run.ts",
      "../../flow/linear.ts",
    ]);
  });

  it("has nothing in linear/ that names request.sh or a build/ branch", () => {
    expect(below("linear").length).toBeGreaterThan(15);
    expect(below("linear").filter((f) => namesTheFlow(read(f)))).toEqual([]);
  });

  it("would see such a name", () => {
    expect(namesTheFlow("bash scripts/team/request.sh pr")).toBe(true);
    expect(namesTheFlow("origin build/20260105-demo")).toBe(true);
    expect(namesTheFlow("rebuild the request")).toBe(false);
  });

  it("runs five request.sh commands and eight reading git commands, and no others", () => {
    expect([...STEPS]).toEqual(["overlap", "new", "pr", "next", "close"]);
    expect([...GIT_READS]).toEqual([
      "status",
      "rev-parse",
      "symbolic-ref",
      "worktree list",
      "remote get-url",
      "rev-list",
      "merge-tree",
      "diff-tree",
    ]);
  });
});

describe("the devflow folder", () => {
  it("keeps every GraphQL text in linear/gql/", () => {
    const outside = files.filter((f) => !f.startsWith(join("linear", "gql") + sep));
    expect(outside.length).toBeGreaterThan(10);
    expect(outside.filter((f) => hasGraphQl(read(f)))).toEqual([]);
  });

  it("would see a GraphQL text elsewhere", () => {
    for (const bad of [
      'const a = "query Me { viewer { id } }";',
      "const b = `\n  mutation Save($id: String!) {\n }`;",
      "const c = `fragment F on Issue { id }`;",
      "const d = '{ viewer { id } }';",
    ]) {
      expect(hasGraphQl(bad), bad).toBe(true);
    }
    expect(hasGraphQl('throw new Failure("query failed"); const u = "{id}";')).toBe(false);
  });

  it("imports only node: built-ins and its own .ts files", () => {
    expect(files.flatMap((f) => strayImports(f, read(f)))).toEqual([]);
  });

  it("would see an import that leaves the folder or needs a package", () => {
    const bad = [
      'import a from "graphql";',
      'import { b } from "../../team/x.ts";',
      'const c = await import("fs");',
      'export { d } from "./d.js";',
    ].join("\n");
    expect(strayImports("core/x.ts", bad)).toEqual(["graphql", "../../team/x.ts", "fs", "./d.js"]);
  });
});
