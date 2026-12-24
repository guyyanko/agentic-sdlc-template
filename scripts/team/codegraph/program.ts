// The TypeScript program the code graph is built from: a language service over every .ts/.tsx
// file under packages/ and apps/ of a checkout, plus the helpers that link the main checkout's
// installed dependencies into that checkout and take the links out again.
// A port of the eval's codegraph-program.mjs. It checks out nothing and checks no lockfile:
// build.ts does both. TypeScript is passed in (loaded from the main checkout), never imported.
// Run with Node 24.
import { existsSync, lstatSync, readdirSync, readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { join, relative } from "node:path";
import type * as TS from "typescript";

export type TsModule = typeof TS;

/** A test file: a name ending .test.ts(x) or .spec.ts(x), or a file under tests/, e2e/ or __tests__/. */
export const isTestFile = (rel: string): boolean =>
  /\.(test|spec)\.tsx?$/.test(rel) || /(^|\/)(tests|e2e|__tests__)\//.test(rel);

const BASES = ["packages", "apps"] as const;

/** Where a checkout's dependency links go: its root node_modules and each packages/* and apps/* one. */
function linkPaths(root: string): string[] {
  return [
    join(root, "node_modules"),
    ...BASES.flatMap((b) =>
      existsSync(join(root, b))
        ? readdirSync(join(root, b)).map((n) => join(root, b, n, "node_modules"))
        : [],
    ),
  ];
}

/**
 * Link the main checkout's node_modules into `root`: the root one, and each packages/* and apps/*
 * one that exists in the main checkout and whose package folder exists in `root`.
 */
export function linkDependencies(mainRoot: string, root: string): void {
  symlinkSync(join(mainRoot, "node_modules"), join(root, "node_modules"));
  for (const base of BASES) {
    if (!existsSync(join(mainRoot, base))) continue;
    for (const n of readdirSync(join(mainRoot, base))) {
      const nm = join(mainRoot, base, n, "node_modules");
      if (existsSync(nm) && existsSync(join(root, base, n))) {
        symlinkSync(nm, join(root, base, n, "node_modules"));
      }
    }
  }
}

/** Remove only symlinks; a real node_modules folder in `root` is never touched. */
export function unlinkDependencies(root: string): void {
  for (const p of linkPaths(root)) {
    let isLink = false;
    try {
      isLink = lstatSync(p).isSymbolicLink();
    } catch {
      // nothing at this path
    }
    if (isLink) unlinkSync(p);
  }
}

export type OpenProgram = {
  root: string;
  files: string[];
  options: TS.CompilerOptions;
  ls: TS.LanguageService;
  program: TS.Program;
  rel: (file: string) => string;
};

/**
 * The language service over every .ts/.tsx file under packages/ and apps/ of `root`. Workspace
 * packages resolve to this checkout's sources through `paths`, never through node_modules.
 */
export function openProgram(root: string, ts: TsModule): OpenProgram {
  const files: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (["node_modules", ".git", "dist", ".next", "graphify-out"].includes(e.name)) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name)) files.push(p);
    }
  };
  for (const base of BASES) if (existsSync(join(root, base))) walk(join(root, base));
  files.sort();

  const paths: Record<string, string[]> = {};
  for (const base of BASES) {
    if (!existsSync(join(root, base))) continue;
    for (const n of readdirSync(join(root, base))) {
      const pj = join(root, base, n, "package.json");
      if (!existsSync(pj)) continue;
      const p = JSON.parse(readFileSync(pj, "utf8")) as { name?: string; exports?: unknown };
      for (const [k, v] of Object.entries((p.exports ?? {}) as Record<string, unknown>)) {
        if (typeof v === "string" && /\.tsx?$/.test(v))
          paths[`${p.name}${k.slice(1)}`] = [join(base, n, v)];
      }
    }
  }
  const options: TS.CompilerOptions = {
    target: ts.ScriptTarget.ES2024,
    lib: ["lib.es2024.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    allowImportingTsExtensions: true,
    resolveJsonModule: true,
    skipLibCheck: true,
    noEmit: true,
    types: ["node"],
    baseUrl: root,
    paths,
  };
  const host: TS.LanguageServiceHost = {
    getScriptFileNames: () => files,
    getScriptVersion: () => "1",
    getScriptSnapshot: (f) =>
      existsSync(f) ? ts.ScriptSnapshot.fromString(readFileSync(f, "utf8")) : undefined,
    getCurrentDirectory: () => root,
    getCompilationSettings: () => options,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    realpath: ts.sys.realpath,
  };
  const ls = ts.createLanguageService(host);
  const program = ls.getProgram();
  if (!program) throw new Error("the language service built no program");
  return { root, files, options, ls, program, rel: (f) => relative(root, f) };
}

/** The innermost node whose span holds `pos`. */
export function nodeAt(ts: TsModule, sf: TS.SourceFile, pos: number): TS.Node | undefined {
  let found: TS.Node | undefined;
  const visit = (n: TS.Node): void => {
    if (pos >= n.getStart(sf) && pos < n.getEnd()) {
      found = n;
      ts.forEachChild(n, visit);
    }
  };
  ts.forEachChild(sf, visit);
  return found;
}
