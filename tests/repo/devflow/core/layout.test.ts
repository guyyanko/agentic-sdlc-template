import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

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
