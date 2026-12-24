import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Graph } from "../../scripts/team/codegraph/common.ts";
import {
  callTool,
  cap,
  indexGraph,
  MAX_LINES,
  normFile,
  TOOLS,
  toolList,
} from "../../scripts/team/codegraph/tools.ts";
import { cleanupTemps, enterTempCache, smallGraph } from "./codegraph-helpers.ts";
import { brokenGraph, CASES, GRAPHS, hubGraph } from "./codegraph-tools-graphs.ts";

const SHA = "a".repeat(40);
const HUB = { file: "packages/hub/src/index.ts" };

// Expected answers, written out from the reference server's code and checked against its output
// for the same graph and arguments. The hub and bulk cases are checked by shape below.
const EXPECT: Record<string, string> = {
  "refs resolve is case-insensitive":
    "## Square (class, exported) at packages/a/src/shape.ts:2\n1 use(s) in 1 file(s):\npackages/a/src/shape.ts\n  3: new in makeSquare (function)",
  "find member of a class":
    "1 declaration(s):\n- Square.area (method) at packages/a/src/shape.ts:2\n    area(): number { return this.side * this.side; }",
  "find exact":
    "1 declaration(s):\n- makeSquare (function, exported) at packages/a/src/shape.ts:3\n    export function makeSquare(side: number): Shape { return new Square(side); }",
  "find member":
    "1 declaration(s):\n- Shape.area (method) at packages/a/src/shape.ts:1\n    area(): number",
  "find similar":
    "2 declaration(s) with a similar name:\n- Square (class, exported) at packages/a/src/shape.ts:2\n    export class Square implements Shape { constructor(readonly side: number) {} area(): number { return this.side * this.side; } }\n- makeSquare (function, exported) at packages/a/src/shape.ts:3\n    export function makeSquare(side: number): Shape { return new Square(side); }",
  "find none": "No symbol matching nope.",
  "find case-insensitive":
    "1 declaration(s):\n- Square (class, exported) at packages/a/src/shape.ts:2\n    export class Square implements Shape { constructor(readonly side: number) {} area(): number { return this.side * this.side; } }",
  "find missing name": "No symbol matching undefined.",
  "find null args": "No symbol matching undefined.",
  "refs grouped":
    "## makeSquare (function, exported) at packages/a/src/shape.ts:3\n2 use(s) in 2 file(s):\npackages/a/src/index.ts\n  1: export in (top level of the file)\npackages/b/src/use.ts\n  3: call in run (function)",
  "refs type and heritage":
    "## Shape (interface, exported) at packages/a/src/shape.ts:1\n2 use(s) in 2 file(s):\npackages/a/src/shape.ts\n  2: heritage in Square (class)\npackages/b/src/use.ts\n  2: type in totalArea (function)",
  "refs jsx":
    "## Badge (function, exported) at apps/x/src/Badge.tsx:2\n1 use(s) in 1 file(s):\napps/x/src/Badge.tsx\n  3: jsx in page (variable)",
  "refs test-file symbol":
    "## shown (variable, exported) at apps/x/src/badge.test.ts:2 [test file]\n  (uses are not stored for symbols declared in test files)",
  "refs two declarations":
    "## Shape.area (method) at packages/a/src/shape.ts:1\n0 use(s) in 0 file(s):\n## Square.area (method) at packages/a/src/shape.ts:2\n0 use(s) in 0 file(s):",
  "refs file with line suffix":
    "## Shape.area (method) at packages/a/src/shape.ts:1\n0 use(s) in 0 file(s):\n## Square.area (method) at packages/a/src/shape.ts:2\n0 use(s) in 0 file(s):",
  "refs wrong file":
    "No declaration of area in packages/b/src/use.ts. Declarations:\n  Shape.area (method) at packages/a/src/shape.ts:1\n  Square.area (method) at packages/a/src/shape.ts:2",
  "refs no name": "Pass a name.",
  "refs unknown name": "No symbol named zzz.",
  "refs similar names":
    "No symbol named quare. Similar names:\n  Square (class, exported) at packages/a/src/shape.ts:2\n  makeSquare (function, exported) at packages/a/src/shape.ts:3",
  "refs six declarations":
    "6 declarations named Dup. Pass file to pick one:\n  Dup (type, exported) at packages/d/src/dup.ts:1\n  Dup (type, exported) at packages/d/src/dup.ts:2\n  Dup (type, exported) at packages/d/src/dup.ts:3\n  Dup (type, exported) at packages/e/src/dup.ts:1\n  Dup (type, exported) at packages/e/src/dup.ts:2\n  Dup (type, exported) at packages/e/src/dup.ts:3",
  "refs narrowed by file":
    "## Dup (type, exported) at packages/e/src/dup.ts:1\n0 use(s) in 0 file(s):\n## Dup (type, exported) at packages/e/src/dup.ts:2\n0 use(s) in 0 file(s):\n## Dup (type, exported) at packages/e/src/dup.ts:3\n0 use(s) in 0 file(s):",
  "refs via, value and import":
    "## f0 (function, exported) at packages/c/src/chain.ts:1\n5 use(s) in 3 file(s):\npackages/c/src/chain.test.ts  [test file]\n  3: call in testHelper (function)\npackages/c/src/chain.ts\n  11: call in f1 (function)\n  15: call in f4 (function) (via f2)\n  16: value in f4 (function)\npackages/d/src/dup.ts\n  1: import in (top level of the file)",
  "callers direct":
    "## Callers of makeSquare (function, exported) at packages/a/src/shape.ts:3\nLevel 1 (direct): 1 call site(s)\n  packages/b/src/use.ts:3  run (function)",
  "callers depth 3 small":
    "## Callers of Badge (function, exported) at apps/x/src/Badge.tsx:2\nLevel 1 (direct): 1 call site(s)\n  apps/x/src/Badge.tsx:3  page (variable)\nLevel 2: 0 call site(s)",
  "callers new":
    "## Callers of Square (class, exported) at packages/a/src/shape.ts:2\nLevel 1 (direct): 1 call site(s)\n  packages/a/src/shape.ts:3  makeSquare (function)",
  "callers depth 1":
    "## Callers of f0 (function, exported) at packages/c/src/chain.ts:1\nLevel 1 (direct): 3 call site(s)\n  packages/c/src/chain.test.ts:3 [test file]  testHelper (function)\n  packages/c/src/chain.ts:11  f1 (function)\n  packages/c/src/chain.ts:15  f4 (function) (via f2)",
  "callers depth 2":
    "## Callers of f0 (function, exported) at packages/c/src/chain.ts:1\nLevel 1 (direct): 3 call site(s)\n  packages/c/src/chain.test.ts:3 [test file]  testHelper (function)\n  packages/c/src/chain.ts:11  f1 (function)\n  packages/c/src/chain.ts:15  f4 (function) (via f2)\nLevel 2: 1 call site(s)\n  packages/c/src/chain.ts:12  f2 (function)  -> calls f1",
  "callers depth 3":
    "## Callers of f0 (function, exported) at packages/c/src/chain.ts:1\nLevel 1 (direct): 3 call site(s)\n  packages/c/src/chain.test.ts:3 [test file]  testHelper (function)\n  packages/c/src/chain.ts:11  f1 (function)\n  packages/c/src/chain.ts:15  f4 (function) (via f2)\nLevel 2: 1 call site(s)\n  packages/c/src/chain.ts:12  f2 (function)  -> calls f1\nLevel 3: 1 call site(s)\n  packages/c/src/chain.ts:13  f3 (function)  -> calls f2",
  "callers depth 99 clamps to 3":
    "## Callers of f0 (function, exported) at packages/c/src/chain.ts:1\nLevel 1 (direct): 3 call site(s)\n  packages/c/src/chain.test.ts:3 [test file]  testHelper (function)\n  packages/c/src/chain.ts:11  f1 (function)\n  packages/c/src/chain.ts:15  f4 (function) (via f2)\nLevel 2: 1 call site(s)\n  packages/c/src/chain.ts:12  f2 (function)  -> calls f1\nLevel 3: 1 call site(s)\n  packages/c/src/chain.ts:13  f3 (function)  -> calls f2",
  "callers depth 0 clamps to 1":
    "## Callers of f0 (function, exported) at packages/c/src/chain.ts:1\nLevel 1 (direct): 3 call site(s)\n  packages/c/src/chain.test.ts:3 [test file]  testHelper (function)\n  packages/c/src/chain.ts:11  f1 (function)\n  packages/c/src/chain.ts:15  f4 (function) (via f2)",
  "callers depth text clamps to 1":
    "## Callers of f0 (function, exported) at packages/c/src/chain.ts:1\nLevel 1 (direct): 3 call site(s)\n  packages/c/src/chain.test.ts:3 [test file]  testHelper (function)\n  packages/c/src/chain.ts:11  f1 (function)\n  packages/c/src/chain.ts:15  f4 (function) (via f2)",
  "callers test-file symbol":
    "## Callers of testHelper (function, exported) at packages/c/src/chain.test.ts:1 [test file]\n  (uses are not stored for symbols declared in test files)",
  callees:
    "## run (function, exported) at packages/b/src/use.ts:3 calls 1 symbol use(s) (repo symbols only):\n  line 3: makeSquare (function, exported) at packages/a/src/shape.ts:3",
  "callees none":
    "## Badge (function, exported) at apps/x/src/Badge.tsx:2 calls 0 symbol use(s) (repo symbols only):",
  "callees in order of the calls":
    "## f4 (function, exported) at packages/c/src/chain.ts:5 calls 2 symbol use(s) (repo symbols only):\n  line 14: f3 (function, exported) at packages/c/src/chain.ts:4\n  line 15: f0 (function, exported) at packages/c/src/chain.ts:1",
  "implementations of an interface":
    "## Implementations of Shape (interface, exported) at packages/a/src/shape.ts:1: 1\n  packages/a/src/shape.ts:2  in Square (class)",
  "implementations of a member":
    "## Implementations of Shape.area (method) at packages/a/src/shape.ts:1: 0\n  (stored only for module-level interfaces, types and classes)\n## Implementations of Square.area (method) at packages/a/src/shape.ts:2: 0\n  (stored only for module-level interfaces, types and classes)",
  "implementations none":
    "## Implementations of Square (class, exported) at packages/a/src/shape.ts:2: 0",
  "implementations sorted":
    "## Implementations of Base (class, exported) at packages/d/src/dup.ts:10: 3\n  packages/c/src/chain.test.ts:7 [test file]  in testHelper (function)\n  packages/d/src/dup.ts:20  (top level of the file)\n  packages/e/src/dup.ts:10  in Impl (class)",
  "implementations of a property":
    "## Implementations of Base.size (property) at packages/d/src/dup.ts:11: 0\n  (stored only for module-level interfaces, types and classes)",
  file_imports:
    "## packages/a/src/index.ts\nImports from 1 file(s):\n  packages/a/src/shape.ts  (re-export)\nImported or re-exported by 1 file(s):\n  packages/b/src/use.ts",
  "file_imports by suffix":
    "## packages/b/src/use.ts\nImports from 1 file(s):\n  packages/a/src/index.ts\nImported or re-exported by 1 file(s):\n  apps/x/src/Badge.tsx",
  "file_imports absolute path with position":
    "## apps/x/src/Badge.tsx\nImports from 1 file(s):\n  packages/b/src/use.ts\nImported or re-exported by 1 file(s):\n  apps/x/src/badge.test.ts  [test file]",
  "file_imports unknown": "No file nope.ts in packages/ or apps/.",
  "unknown tool": "Unknown tool nope",
  "a tool that throws": "Error: Cannot read properties of undefined (reading 'localeCompare')",
};

let restore: () => void;
beforeAll(() => {
  restore = enterTempCache();
});
afterAll(() => {
  restore();
  cleanupTemps();
});

const indexes = new Map<string, ReturnType<typeof indexGraph>>();
const indexFor = (name: string) => {
  let ix = indexes.get(name);
  if (!ix) {
    ix = indexGraph((GRAPHS[name] as (sha: string) => Graph)(SHA));
    indexes.set(name, ix);
  }
  return ix;
};
const lineCount = (text: string) => text.split("\n").length;

describe("the six tools: answers on hand-made graphs", () => {
  for (const c of CASES.filter((x) => EXPECT[x.id] !== undefined)) {
    it(`${c.id}: ${c.tool} ${JSON.stringify(c.args)}`, () => {
      const r = callTool(indexFor(c.graph), c.tool, c.args);
      expect(r.text).toBe(EXPECT[c.id]);
      expect(r.isError).toBe(c.tool === "nope" || c.graph === "broken");
    });
  }

  it("has an expected text for every case except the four long answers checked by shape", () => {
    const missing = CASES.filter((c) => EXPECT[c.id] === undefined).map((c) => c.id);
    expect(missing).toEqual([
      "file_imports 247 importers is not cut",
      "file_imports 248 importers is cut by one",
      "file_imports 300 importers is cut",
      "find_symbol 300 similar names is cut",
    ]);
  });
});

describe("the 250-line cap", () => {
  it("keeps 247 importers whole: 3 headings plus 247 lines is exactly 250 lines and no cut notice", () => {
    const text = callTool(indexFor("hub247"), "file_imports", HUB).text;
    expect(lineCount(text)).toBe(MAX_LINES);
    expect(text).not.toContain("more lines cut");
    expect(text.split("\n").at(-1)).toBe("  packages/user/src/i247.ts");
  });

  it("cuts 248 importers to 250 lines plus one notice that says 1 more line was cut", () => {
    const text = callTool(indexFor("hub248"), "file_imports", HUB).text;
    const lines = text.split("\n");
    expect(lines).toHaveLength(MAX_LINES + 1);
    expect(lines.at(-1)).toBe(
      "... 1 more lines cut. Narrow the question (pass file, or a smaller depth).",
    );
    expect(lines.at(-2)).toBe("  packages/user/src/i247.ts");
    expect(text).not.toContain("i248.ts");
  });

  it("cuts 300 importers to 250 lines and counts the 53 cut ones", () => {
    const text = callTool(indexFor("hub300"), "file_imports", HUB).text;
    const lines = text.split("\n");
    expect(lines).toHaveLength(MAX_LINES + 1);
    expect(lines.slice(0, 3)).toEqual([
      "## packages/hub/src/index.ts",
      "Imports from 0 file(s):",
      "Imported or re-exported by 300 file(s):",
    ]);
    expect(lines.at(-1)).toBe(
      "... 53 more lines cut. Narrow the question (pass file, or a smaller depth).",
    );
  });

  it("marks test-file importers and re-exports in the hub listing", () => {
    const lines = callTool(indexFor("hub300"), "file_imports", HUB).text.split("\n");
    expect(lines).toContain("  packages/user/src/i007.test.ts  [test file]");
    expect(lines).toContain("  packages/user/src/i005.ts  (re-export)");
    expect(lines).toContain("  packages/user/src/i035.test.ts  [test file]  (re-export)");
  });

  it("cap() leaves a list of exactly MAX_LINES alone and cuts one more (positive control)", () => {
    const exact = Array.from({ length: MAX_LINES }, (_, i) => `l${i}`);
    expect(cap(exact)).toBe(exact.join("\n"));
    const over = cap([...exact, "extra"]);
    expect(
      over.endsWith("... 1 more lines cut. Narrow the question (pass file, or a smaller depth)."),
    ).toBe(true);
    expect(over).not.toContain("extra\n");
  });

  it("cuts a long find_symbol list as well: the cap is shared by every tool", () => {
    const text = callTool(indexFor("bulk"), "find_symbol", { name: "bulk" }).text;
    // The cap counts list entries, not text lines: each declaration is an entry of two lines.
    // 301 entries (heading plus 300) are cut to 250 entries, so 249 declarations of two lines each.
    expect(lineCount(text)).toBe(1 + 249 * 2 + 1);
    expect(text.split("\n")[0]).toBe("300 declaration(s) with a similar name:");
    expect(text.split("\n").at(-1)).toBe(
      "... 51 more lines cut. Narrow the question (pass file, or a smaller depth).",
    );
  });
});

describe("tool list and dispatch", () => {
  it("lists six tools in the reference's order", () => {
    expect(TOOLS.map((t) => t.name)).toEqual([
      "find_symbol",
      "references",
      "callers",
      "callees",
      "implementations",
      "file_imports",
    ]);
    expect(toolList().map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
  });

  it("toolList() has name, description and inputSchema only, and no run function", () => {
    for (const t of toolList()) {
      expect(Object.keys(t).sort()).toEqual(["description", "inputSchema", "name"]);
      expect(typeof t.description).toBe("string");
    }
    expect(JSON.parse(JSON.stringify(toolList()))).toEqual(toolList());
  });

  it("keeps the callers schema: depth is an integer from 1 to 3 with default 1, and only name is required", () => {
    const callers = toolList().find((t) => t.name === "callers");
    expect(callers?.inputSchema).toEqual({
      type: "object",
      properties: {
        name: { type: "string" },
        file: { type: "string", description: "declaring file, to pick one declaration" },
        depth: { type: "integer", minimum: 1, maximum: 3, default: 1 },
      },
      required: ["name"],
    });
  });

  it("keeps the reference's descriptions word for word", () => {
    const d = Object.fromEntries(toolList().map((t) => [t.name, t.description]));
    expect(d.find_symbol).toBe(
      "Find where a name is declared in packages/ and apps/ (TypeScript index of this commit). Exact name, or Container.member for a member of a class, interface, type or object. Returns each declaration's kind, file:line, whether it is exported, and its first line.",
    );
    expect(d.references).toBe(
      "Every use of a symbol, as TypeScript's find-all-references reports it: grouped by file, each with its line, how it is used (call, new, jsx, import, export, type, heritage, value) and the function or method it is in. Test files are marked. If several declarations share the name, pass file (the declaring file).",
    );
    expect(d.callers).toBe(
      "Functions and methods that call a symbol (call, new or JSX use), with file:line. depth 2 or 3 also lists the callers of those callers, for what a change would affect. Uses passed as values (callbacks, handler tables) are not calls; references lists those. Test files are marked.",
    );
    expect(d.callees).toBe(
      "What a function or method calls (call, new or JSX use): each called symbol with its declaring file, in the order of the calls. If several declarations share the name, pass file.",
    );
    expect(d.implementations).toBe(
      "Classes and objects that implement an interface, type or class, as TypeScript's go-to-implementation reports them: file:line and the implementing symbol. Test files are marked. If several declarations share the name, pass file.",
    );
    expect(d.file_imports).toBe(
      "A file's imports, and its importers (files that import or re-export from it), as the compiler resolves them, including through package names such as @sf/core. Path relative to the repository root.",
    );
  });

  it("answers an unknown tool with its name and isError true", () => {
    expect(callTool(indexFor("small"), "nope", {})).toEqual({
      isError: true,
      text: "Unknown tool nope",
    });
    expect(callTool(indexFor("small"), undefined, {})).toEqual({
      isError: true,
      text: "Unknown tool undefined",
    });
  });

  it("turns a thrown error into 'Error: <message>' with isError true, and a positive control without the bad ref is fine", () => {
    const bad = callTool(indexGraph(brokenGraph(SHA)), "callers", { name: "makeSquare" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toBe("Error: Cannot read properties of undefined (reading 'localeCompare')");
    const good = callTool(indexGraph(smallGraph(SHA)), "callers", { name: "makeSquare" });
    expect(good.isError).toBe(false);
  });

  it("treats null and missing arguments as an empty object", () => {
    expect(callTool(indexFor("small"), "references", null).text).toBe("Pass a name.");
    expect(callTool(indexFor("small"), "references", undefined).text).toBe("Pass a name.");
  });
});

describe("normFile", () => {
  it("cuts an absolute path to packages/ or apps/ and drops a :line:column suffix", () => {
    expect(normFile("/a/b/packages/x/src/y.ts:12:3")).toBe("packages/x/src/y.ts");
    expect(normFile("apps/x/src/z.tsx:9")).toBe("apps/x/src/z.tsx");
  });

  it("keeps other paths whole, and gives null for an empty one", () => {
    expect(normFile("../../etc/passwd")).toBe("../../etc/passwd");
    expect(normFile("")).toBeNull();
    expect(normFile(undefined)).toBeNull();
  });
});

describe("indexing", () => {
  it("builds the graph in the same index for both lookups: Name and Container.Name", () => {
    const text = callTool(indexFor("small"), "find_symbol", { name: "Square.area" }).text;
    expect(text.split("\n")[1]).toBe("- Square.area (method) at packages/a/src/shape.ts:2");
  });

  it("hubGraph points every importer at file 0, the hub, and adds one file per importer", () => {
    const g = hubGraph(3, SHA);
    expect(g.files).toHaveLength(4);
    expect(g.imports.every((e) => e[1] === 0)).toBe(true);
  });
});
