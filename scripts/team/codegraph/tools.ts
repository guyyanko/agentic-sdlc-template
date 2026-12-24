// The six code-graph tools: a port of the reference server's indexes and tool bodies.
// Pure code: no imports but types, no file access, no processes.
import type { Graph, GraphSymbol } from "./common.ts";

export const MAX_LINES = 250;
const CALLS = new Set(["call", "new", "jsx"]);

type Ref = { sym: number; file: number; line: number; kind: string; enc: number; via: number };
type Impl = { file: number; line: number; impl: number; kind: string };

export type GraphIndex = {
  G: Graph;
  S: GraphSymbol[];
  byName: Map<string, GraphSymbol[]>;
  refsOf: Map<number, Ref[]>;
  refsIn: Map<number, Ref[]>;
  implsOf: Map<number, Impl[]>;
  fileIdx: Map<string, number>;
};

type Args = Record<string, unknown>;
type Resolved = { err: string; list?: undefined } | { list: GraphSymbol[]; err?: undefined };

export type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ix: GraphIndex, args: Args) => string;
};

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
}

export function indexGraph(G: Graph): GraphIndex {
  const S = G.symbols;
  const byName = new Map<string, GraphSymbol[]>();
  for (const s of S) {
    for (const k of [s.name, s.container ? `${s.container}.${s.name}` : null]) {
      if (!k) continue;
      push(byName, k, s);
    }
  }
  const refsOf = new Map<number, Ref[]>(); // symbol id -> refs
  const refsIn = new Map<number, Ref[]>(); // enclosing symbol id -> refs made from inside it
  for (const [sym, file, line, kind, enc, via] of G.refs) {
    const r: Ref = { sym, file, line, kind, enc, via };
    push(refsOf, sym, r);
    if (enc >= 0) push(refsIn, enc, r);
  }
  const implsOf = new Map<number, Impl[]>();
  for (const [sym, file, line, impl, kind] of G.impls) {
    push(implsOf, sym, { file, line, impl, kind });
  }
  const fileIdx = new Map(G.files.map((f, i) => [f, i] as const));
  return { G, S, byName, refsOf, refsIn, implsOf, fileIdx };
}

const isTest = (f: string): boolean =>
  /\.(test|spec)\.tsx?$/.test(f) || /(^|\/)(tests|e2e|__tests__)\//.test(f);

export const normFile = (f: unknown): string | null => {
  if (!f) return null;
  const m = String(f).match(/(?:^|\/)((?:packages|apps)\/.+)$/);
  return (m ? (m[1] as string) : String(f)).replace(/:\d+(:\d+)?$/, "");
};

const fileOf = (ix: GraphIndex, i: number): string => ix.G.files[i] as string;
const symOf = (ix: GraphIndex, id: number): GraphSymbol => ix.S[id] as GraphSymbol;
const qual = (s: GraphSymbol): string => (s.container ? `${s.container}.${s.name}` : s.name);
const where = (ix: GraphIndex, s: GraphSymbol): string => `${fileOf(ix, s.file)}:${s.line}`;
export const label = (ix: GraphIndex, s: GraphSymbol): string =>
  `${qual(s)} (${s.kind}${s.exported ? ", exported" : ""}) at ${where(ix, s)}${s.test ? " [test file]" : ""}`;
const encLabel = (ix: GraphIndex, id: number): string =>
  id < 0 ? "(top level of the file)" : `${qual(symOf(ix, id))} (${symOf(ix, id).kind})`;
const fileTag = (ix: GraphIndex, fi: number): string =>
  `${fileOf(ix, fi)}${isTest(fileOf(ix, fi)) ? "  [test file]" : ""}`;

export function cap(lines: string[]): string {
  if (lines.length <= MAX_LINES) return lines.join("\n");
  return [
    ...lines.slice(0, MAX_LINES),
    `... ${lines.length - MAX_LINES} more lines cut. Narrow the question (pass file, or a smaller depth).`,
  ].join("\n");
}

/** Declarations for a name, optionally narrowed to the declaring file. */
function resolve(ix: GraphIndex, name: unknown, file: unknown): Resolved {
  const { S, byName } = ix;
  if (!name) return { err: "Pass a name." };
  const want = normFile(file);
  let list = byName.get(name as string) ?? [];
  if (!list.length) list = S.filter((s) => s.name.toLowerCase() === String(name).toLowerCase());
  if (want) {
    const narrowed = list.filter(
      (s) => fileOf(ix, s.file) === want || fileOf(ix, s.file).endsWith(want),
    );
    if (narrowed.length) list = narrowed;
    else if (list.length) {
      return {
        err: `No declaration of ${name} in ${want}. Declarations:\n${list
          .slice(0, 30)
          .map((s) => `  ${label(ix, s)}`)
          .join("\n")}`,
      };
    }
  }
  if (!list.length) {
    const near = S.filter((s) => s.name.toLowerCase().includes(String(name).toLowerCase())).slice(
      0,
      30,
    );
    return {
      err: `No symbol named ${name}.${near.length ? ` Similar names:\n${near.map((s) => `  ${label(ix, s)}`).join("\n")}` : ""}`,
    };
  }
  if (list.length > 5) {
    return {
      err: `${list.length} declarations named ${name}. Pass file to pick one:\n${list
        .slice(0, 40)
        .map((s) => `  ${label(ix, s)}`)
        .join("\n")}`,
    };
  }
  return { list };
}
const noRefs = (s: GraphSymbol): string | null =>
  s.test ? "  (uses are not stored for symbols declared in test files)" : null;

export const TOOLS: Tool[] = [
  {
    name: "find_symbol",
    description:
      "Find where a name is declared in packages/ and apps/ (TypeScript index of this commit). Exact name, or Container.member for a member of a class, interface, type or object. Returns each declaration's kind, file:line, whether it is exported, and its first line.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    run: (ix, args) => {
      const { name } = args as { name: string };
      const { S, byName } = ix;
      const exact =
        byName.get(name) ?? S.filter((s) => s.name.toLowerCase() === String(name).toLowerCase());
      const list = exact.length
        ? exact
        : S.filter((s) => s.name.toLowerCase().includes(String(name).toLowerCase()));
      if (!list.length) return `No symbol matching ${name}.`;
      return cap([
        `${list.length} declaration(s)${exact.length ? "" : " with a similar name"}:`,
        ...list.map((s) => `- ${label(ix, s)}\n    ${s.sig}`),
      ]);
    },
  },
  {
    name: "references",
    description:
      "Every use of a symbol, as TypeScript's find-all-references reports it: grouped by file, each with its line, how it is used (call, new, jsx, import, export, type, heritage, value) and the function or method it is in. Test files are marked. If several declarations share the name, pass file (the declaring file).",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        file: { type: "string", description: "declaring file, to pick one declaration" },
      },
      required: ["name"],
    },
    run: (ix, args) => {
      const { name, file } = args;
      const r = resolve(ix, name, file);
      if (r.err !== undefined) return r.err;
      const out: string[] = [];
      for (const s of r.list) {
        out.push(`## ${label(ix, s)}`);
        const nr = noRefs(s);
        if (nr) {
          out.push(nr);
          continue;
        }
        const refs = (ix.refsOf.get(s.id) ?? []).filter((x) => x.kind !== "def");
        const byFile = new Map<number, Ref[]>();
        for (const x of refs) {
          push(byFile, x.file, x);
        }
        out.push(`${refs.length} use(s) in ${byFile.size} file(s):`);
        for (const [fi, xs] of [...byFile].sort((a, b) =>
          fileOf(ix, a[0]).localeCompare(fileOf(ix, b[0])),
        )) {
          out.push(fileTag(ix, fi));
          for (const x of xs.sort((a, b) => a.line - b.line)) {
            out.push(
              `  ${x.line}: ${x.kind} in ${encLabel(ix, x.enc)}${x.via >= 0 ? ` (via ${qual(symOf(ix, x.via))})` : ""}`,
            );
          }
        }
      }
      return cap(out);
    },
  },
  {
    name: "callers",
    description:
      "Functions and methods that call a symbol (call, new or JSX use), with file:line. depth 2 or 3 also lists the callers of those callers, for what a change would affect. Uses passed as values (callbacks, handler tables) are not calls; references lists those. Test files are marked.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        file: { type: "string", description: "declaring file, to pick one declaration" },
        depth: { type: "integer", minimum: 1, maximum: 3, default: 1 },
      },
      required: ["name"],
    },
    run: (ix, args) => {
      const { name, file, depth = 1 } = args;
      const r = resolve(ix, name, file);
      if (r.err !== undefined) return r.err;
      const d = Math.max(1, Math.min(3, Number(depth) || 1));
      const out: string[] = [];
      for (const s of r.list) {
        out.push(`## Callers of ${label(ix, s)}`);
        const nr = noRefs(s);
        if (nr) {
          out.push(nr);
          continue;
        }
        const seen = new Set<number>([s.id]);
        let frontier = [s.id];
        for (let level = 1; level <= d && frontier.length; level++) {
          const next: number[] = [];
          const lines: string[] = [];
          for (const target of frontier) {
            const calls = (ix.refsOf.get(target) ?? []).filter((x) => CALLS.has(x.kind));
            for (const x of calls.sort(
              (a, b) => fileOf(ix, a.file).localeCompare(fileOf(ix, b.file)) || a.line - b.line,
            )) {
              lines.push(
                `  ${fileOf(ix, x.file)}:${x.line}${isTest(fileOf(ix, x.file)) ? " [test file]" : ""}  ${encLabel(ix, x.enc)}${level > 1 ? `  -> calls ${qual(symOf(ix, target))}` : ""}${x.via >= 0 ? ` (via ${qual(symOf(ix, x.via))})` : ""}`,
              );
              if (x.enc >= 0 && !seen.has(x.enc)) {
                seen.add(x.enc);
                next.push(x.enc);
              }
            }
          }
          out.push(
            `Level ${level}${level === 1 ? " (direct)" : ""}: ${lines.length} call site(s)`,
            ...lines,
          );
          frontier = next;
        }
      }
      return cap(out);
    },
  },
  {
    name: "callees",
    description:
      "What a function or method calls (call, new or JSX use): each called symbol with its declaring file, in the order of the calls. If several declarations share the name, pass file.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, file: { type: "string" } },
      required: ["name"],
    },
    run: (ix, args) => {
      const { name, file } = args;
      const r = resolve(ix, name, file);
      if (r.err !== undefined) return r.err;
      const out: string[] = [];
      for (const s of r.list) {
        const calls = (ix.refsIn.get(s.id) ?? [])
          .filter((x) => CALLS.has(x.kind))
          .sort((a, b) => a.line - b.line);
        out.push(`## ${label(ix, s)} calls ${calls.length} symbol use(s) (repo symbols only):`);
        for (const x of calls) out.push(`  line ${x.line}: ${label(ix, symOf(ix, x.sym))}`);
      }
      return cap(out);
    },
  },
  {
    name: "implementations",
    description:
      "Classes and objects that implement an interface, type or class, as TypeScript's go-to-implementation reports them: file:line and the implementing symbol. Test files are marked. If several declarations share the name, pass file.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, file: { type: "string" } },
      required: ["name"],
    },
    run: (ix, args) => {
      const { name, file } = args;
      const r = resolve(ix, name, file);
      if (r.err !== undefined) return r.err;
      const out: string[] = [];
      for (const s of r.list) {
        const xs = ix.implsOf.get(s.id) ?? [];
        out.push(`## Implementations of ${label(ix, s)}: ${xs.length}`);
        if (!["interface", "type", "class"].includes(s.kind) || s.container) {
          out.push("  (stored only for module-level interfaces, types and classes)");
        }
        for (const x of xs.sort(
          (a, b) => fileOf(ix, a.file).localeCompare(fileOf(ix, b.file)) || a.line - b.line,
        )) {
          out.push(
            `  ${fileOf(ix, x.file)}:${x.line}${isTest(fileOf(ix, x.file)) ? " [test file]" : ""}  ${x.impl >= 0 ? `in ${qual(symOf(ix, x.impl))} (${symOf(ix, x.impl).kind})` : "(top level of the file)"}`,
          );
        }
      }
      return cap(out);
    },
  },
  {
    name: "file_imports",
    description:
      "A file's imports, and its importers (files that import or re-export from it), as the compiler resolves them, including through package names such as @sf/core. Path relative to the repository root.",
    inputSchema: { type: "object", properties: { file: { type: "string" } }, required: ["file"] },
    run: (ix, args) => {
      const f = normFile(args.file) as string;
      const fi = ix.fileIdx.get(f) ?? ix.G.files.findIndex((x) => x.endsWith(f));
      if (fi == null || fi < 0) return `No file ${f} in packages/ or apps/.`;
      const imps = ix.G.imports.filter((e) => e[0] === fi);
      const by = ix.G.imports.filter((e) => e[1] === fi);
      return cap([
        `## ${fileOf(ix, fi)}`,
        `Imports from ${imps.length} file(s):`,
        ...imps.map((e) => `  ${fileOf(ix, e[1])}${e[2] === "export" ? "  (re-export)" : ""}`),
        `Imported or re-exported by ${by.length} file(s):`,
        ...by.map((e) => `  ${fileTag(ix, e[0])}${e[2] === "export" ? "  (re-export)" : ""}`),
      ]);
    },
  },
];

/** The tool objects without `run`, as `tools/list` returns them. */
export function toolList(): Omit<Tool, "run">[] {
  return TOOLS.map(({ run: _run, ...t }) => t);
}

export function callTool(
  ix: GraphIndex,
  name: unknown,
  args: unknown,
): { text: string; isError: boolean } {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return { isError: true, text: `Unknown tool ${name}` };
  try {
    return { isError: false, text: t.run(ix, (args ?? {}) as Args) };
  } catch (e) {
    return { isError: true, text: `Error: ${(e as Error).message}` };
  }
}
