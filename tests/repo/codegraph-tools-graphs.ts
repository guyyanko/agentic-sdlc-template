import type { Graph, GraphSymbol } from "../../scripts/team/codegraph/common.ts";
import { smallGraph } from "./codegraph-helpers.ts";

// Hand-made graphs and the tool calls the tool tests make on them. This file imports nothing
// from vitest, so a plain node script can load it to compare the answers with the reference
// server's.

const SHA = "a".repeat(40);

type Parts = Pick<Graph, "files" | "symbols" | "refs" | "impls" | "imports">;

function wrap(parts: Parts, sha: string): Graph {
  return {
    meta: {
      ref: sha,
      typescript: "6.0.3",
      built: "2026-11-29T07:44:55.000Z",
      files: parts.files.length,
      symbols: parts.symbols.length,
      refs: parts.refs.length,
      impls: parts.impls.length,
      imports: parts.imports.length,
      unresolvedExternal: 0,
      unresolvedInternal: [],
      limit: null,
      seconds: 0,
    },
    ...parts,
  };
}

const sym = (
  id: number,
  name: string,
  kind: string,
  container: string | null,
  file: number,
  line: number,
  extra: Partial<GraphSymbol> = {},
): GraphSymbol => ({
  id,
  name,
  kind,
  container,
  file,
  line,
  exported: true,
  test: false,
  sig: `${kind} ${name}`,
  ...extra,
});

/** A call chain f0 <- f1 <- f2 <- f3 <- f4, a test file, six declarations of one name, and implementers. */
export function richGraph(sha: string = SHA): Graph {
  const files = [
    "packages/c/src/chain.ts", // 0
    "packages/c/src/chain.test.ts", // 1
    "packages/d/src/dup.ts", // 2
    "packages/e/src/dup.ts", // 3
  ];
  const symbols: GraphSymbol[] = [
    sym(0, "f0", "function", null, 0, 1),
    sym(1, "f1", "function", null, 0, 2),
    sym(2, "f2", "function", null, 0, 3),
    sym(3, "f3", "function", null, 0, 4),
    sym(4, "f4", "function", null, 0, 5),
    sym(5, "testHelper", "function", null, 1, 1, { test: true }),
    sym(6, "Dup", "type", null, 2, 1),
    sym(7, "Dup", "type", null, 2, 2),
    sym(8, "Dup", "type", null, 2, 3),
    sym(9, "Dup", "type", null, 3, 1),
    sym(10, "Dup", "type", null, 3, 2),
    sym(11, "Dup", "type", null, 3, 3),
    sym(12, "Base", "class", null, 2, 10),
    sym(13, "Impl", "class", null, 3, 10),
    sym(14, "size", "property", "Base", 2, 11, { exported: false }),
  ];
  const refs: Graph["refs"] = [
    ...symbols.map((s): Graph["refs"][number] => [s.id, s.file, s.line, "def", -1, -1]),
    [0, 0, 11, "call", 1, -1],
    [1, 0, 12, "call", 2, -1],
    [2, 0, 13, "call", 3, -1],
    [3, 0, 14, "call", 4, -1],
    [0, 1, 3, "call", 5, -1],
    [0, 0, 15, "call", 4, 2],
    [0, 0, 16, "value", 4, -1],
    [0, 2, 1, "import", -1, -1],
  ];
  const impls: Graph["impls"] = [
    [12, 3, 10, 13, "class"],
    [12, 2, 20, -1, "class"],
    [12, 1, 7, 5, "function"],
  ];
  return wrap({ files, symbols, refs, impls, imports: [] }, sha);
}

/** `count` importers of one file: every fifth is a re-export, every seventh sits in a test file. */
export function hubGraph(count: number, sha: string = SHA): Graph {
  const files = ["packages/hub/src/index.ts"];
  const imports: Graph["imports"] = [];
  for (let i = 1; i <= count; i++) {
    const n = String(i).padStart(3, "0");
    files.push(i % 7 === 0 ? `packages/user/src/i${n}.test.ts` : `packages/user/src/i${n}.ts`);
    imports.push([i, 0, i % 5 === 0 ? "export" : "import"]);
  }
  return wrap({ files, symbols: [], refs: [], impls: [], imports }, sha);
}

/** The small graph plus a reference that points at a file index no file has, so a tool throws. */
export function brokenGraph(sha: string = SHA): Graph {
  const g = smallGraph(sha);
  g.refs.push([7, 99, 5, "call", 9, -1]);
  g.meta.refs = g.refs.length;
  return g;
}

/** The rich graph plus 300 functions named bulk0 to bulk299, for a long find_symbol answer. */
export function bulkGraph(sha: string = SHA): Graph {
  const g = richGraph(sha);
  for (let i = 0; i < 300; i++) {
    g.symbols.push(sym(g.symbols.length, `bulk${i}`, "function", null, 0, i + 1));
  }
  g.meta.symbols = g.symbols.length;
  return g;
}

export const GRAPHS: Record<string, (sha: string) => Graph> = {
  small: smallGraph,
  rich: richGraph,
  hub247: (sha) => hubGraph(247, sha),
  hub248: (sha) => hubGraph(248, sha),
  hub300: (sha) => hubGraph(300, sha),
  bulk: bulkGraph,
  broken: brokenGraph,
};

export type Case = {
  id: string;
  graph: string;
  tool: string;
  args: Record<string, unknown> | null;
};

const c = (
  id: string,
  graph: string,
  tool: string,
  args: Record<string, unknown> | null,
): Case => ({ id, graph, tool, args });

export const CASES: Case[] = [
  c("find exact", "small", "find_symbol", { name: "makeSquare" }),
  c("find member", "small", "find_symbol", { name: "Shape.area" }),
  c("find member of a class", "small", "find_symbol", { name: "Square.area" }),
  c("find similar", "small", "find_symbol", { name: "squ" }),
  c("find none", "small", "find_symbol", { name: "nope" }),
  c("find case-insensitive", "small", "find_symbol", { name: "SQUARE" }),
  c("find missing name", "small", "find_symbol", {}),
  c("find null args", "small", "find_symbol", null),
  c("refs grouped", "small", "references", { name: "makeSquare" }),
  c("refs type and heritage", "small", "references", { name: "Shape" }),
  c("refs resolve is case-insensitive", "small", "references", { name: "SQUARE" }),
  c("refs jsx", "small", "references", { name: "Badge" }),
  c("refs test-file symbol", "small", "references", { name: "shown" }),
  c("refs two declarations", "small", "references", { name: "area" }),
  c("refs file with line suffix", "small", "references", {
    name: "area",
    file: "packages/a/src/shape.ts:2",
  }),
  c("refs wrong file", "small", "references", { name: "area", file: "packages/b/src/use.ts" }),
  c("refs no name", "small", "references", {}),
  c("refs unknown name", "small", "references", { name: "zzz" }),
  c("refs similar names", "small", "references", { name: "quare" }),
  c("refs six declarations", "rich", "references", { name: "Dup" }),
  c("refs narrowed by file", "rich", "references", { name: "Dup", file: "packages/e/src/dup.ts" }),
  c("refs via, value and import", "rich", "references", { name: "f0" }),
  c("callers direct", "small", "callers", { name: "makeSquare" }),
  c("callers depth 3 small", "small", "callers", { name: "Badge", depth: 3 }),
  c("callers new", "small", "callers", { name: "Square" }),
  c("callers depth 1", "rich", "callers", { name: "f0" }),
  c("callers depth 2", "rich", "callers", { name: "f0", depth: 2 }),
  c("callers depth 3", "rich", "callers", { name: "f0", depth: 3 }),
  c("callers depth 99 clamps to 3", "rich", "callers", { name: "f0", depth: 99 }),
  c("callers depth 0 clamps to 1", "rich", "callers", { name: "f0", depth: 0 }),
  c("callers depth text clamps to 1", "rich", "callers", { name: "f0", depth: "x" }),
  c("callers test-file symbol", "rich", "callers", { name: "testHelper" }),
  c("callees", "small", "callees", { name: "run" }),
  c("callees none", "small", "callees", { name: "Badge" }),
  c("callees in order of the calls", "rich", "callees", { name: "f4" }),
  c("implementations of an interface", "small", "implementations", { name: "Shape" }),
  c("implementations of a member", "small", "implementations", { name: "area" }),
  c("implementations none", "small", "implementations", { name: "Square" }),
  c("implementations sorted", "rich", "implementations", { name: "Base" }),
  c("implementations of a property", "rich", "implementations", { name: "size" }),
  c("file_imports", "small", "file_imports", { file: "packages/a/src/index.ts" }),
  c("file_imports by suffix", "small", "file_imports", { file: "use.ts" }),
  c("file_imports absolute path with position", "small", "file_imports", {
    file: "/x/y/apps/x/src/Badge.tsx:3:1",
  }),
  c("file_imports unknown", "small", "file_imports", { file: "nope.ts" }),
  c("file_imports 247 importers is not cut", "hub247", "file_imports", {
    file: "packages/hub/src/index.ts",
  }),
  c("file_imports 248 importers is cut by one", "hub248", "file_imports", {
    file: "packages/hub/src/index.ts",
  }),
  c("file_imports 300 importers is cut", "hub300", "file_imports", {
    file: "packages/hub/src/index.ts",
  }),
  c("find_symbol 300 similar names is cut", "bulk", "find_symbol", { name: "bulk" }),
  c("unknown tool", "small", "nope", {}),
  c("a tool that throws", "broken", "callers", { name: "makeSquare" }),
];
