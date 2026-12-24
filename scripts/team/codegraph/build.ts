// Builds the code graph: what the TypeScript language service reports for one commit, computed
// once and stored in the cache folder, so the graph tools only look things up.
//   node scripts/team/codegraph/build.ts [<rev>]                 foreground; takes the lock itself
//   node scripts/team/codegraph/build.ts --lock-held <40-hex sha>  the background child of `ensure`
// A port of the eval's codegraph-build.mjs: the same walk, the same symbols, refs, impls and
// imports in the same order. It builds in a temp clone, never in a registered worktree, links the
// main checkout's installed dependencies into it, and loads the main checkout's own TypeScript.
// It calls no model and changes no repo file. Run with Node 24.
//
// What is stored, for every .ts/.tsx file under packages/ and apps/:
//   symbols  module-level declarations (functions, classes, interfaces, types, enums, variables)
//            plus the members of classes, interfaces, type literals and module-level objects;
//   refs     for every symbol not declared in a test file, the language service's
//            findReferences, each classified (call, new, jsx, import, export, type, heritage,
//            value) with the symbol it sits in;
//   impls    for interfaces, type aliases and classes, getImplementationAtPosition;
//   imports  file-to-file import and re-export edges, as the compiler resolves them.
//
// No signal handlers are installed: the build is synchronous, so Node would run a handler only
// after the build ended. A signal kills the build at once; the next `ensure` takes over its lock.
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { setPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type * as TS from "typescript";
import type { Graph, GraphImpl, GraphImport, GraphRef, GraphSymbol, RepoInfo } from "./common.ts";
import {
  cacheDir,
  git,
  graphPath,
  hasSources,
  installedLockfileMatches,
  NO_SOURCES,
  repoInfo,
  resolveRev,
  resultLine,
  SHA_RE,
  short,
} from "./common.ts";
import {
  isTestFile,
  linkDependencies,
  nodeAt,
  openProgram,
  type TsModule,
  unlinkDependencies,
} from "./program.ts";
import { acquireLock, pruneGraphs, releaseLock, writeGraphAtomic } from "./store.ts";

type Sym = GraphSymbol & { pos: number };

const KIND_NAMES: ReadonlyArray<[keyof typeof TS.SyntaxKind, string]> = [
  ["FunctionDeclaration", "function"],
  ["ClassDeclaration", "class"],
  ["InterfaceDeclaration", "interface"],
  ["TypeAliasDeclaration", "type"],
  ["EnumDeclaration", "enum"],
  ["MethodDeclaration", "method"],
  ["MethodSignature", "method"],
  ["PropertyDeclaration", "property"],
  ["PropertySignature", "property"],
  ["GetAccessor", "getter"],
  ["SetAccessor", "setter"],
  ["PropertyAssignment", "property"],
  ["ShorthandPropertyAssignment", "property"],
];

/** A value the eval would have dereferenced: throws the way its TypeError would. */
function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`missing ${what}`);
  return value;
}

type Log = (line: string) => void;
const stdoutLine: Log = (line) => {
  process.stdout.write(`${line}\n`);
};

/** The graph of the checkout at `root`, whose dependencies are already linked, as commit `sha`. */
export function buildGraph(root: string, ts: TsModule, sha: string, log: Log = stdoutLine): Graph {
  const P = openProgram(root, ts);
  const { files, options, ls, program, rel } = P;
  const fileIdx = new Map(files.map((f, i) => [f, i]));
  const t0 = Date.now();

  // ---------- symbols ----------
  const symbols: Sym[] = [];
  const declId = new Map<TS.Node, number | undefined>(); // declaration node -> symbol id
  const posId = new Map<string, number>(); // `${file}:${namePos}` -> symbol id
  const KIND: Record<number, string> = {};
  for (const [name, kind] of KIND_NAMES) KIND[ts.SyntaxKind[name]] = kind;

  const isExported = (st: TS.Node): boolean =>
    !!(st as { modifiers?: readonly TS.Node[] }).modifiers?.some(
      (m) => m.kind === ts.SyntaxKind.ExportKeyword,
    );
  const sigOf = (sf: TS.SourceFile, node: TS.Node): string => {
    const text = sf.text.slice(node.getStart(sf), node.getEnd());
    const first = (text.split("\n")[0] as string).trim();
    return first.length > 160 ? `${first.slice(0, 157)}...` : first;
  };
  const nameOf = (node: TS.Node): TS.Node | undefined => (node as { name?: TS.Node }).name;

  function add(
    sf: TS.SourceFile,
    node: TS.Node,
    nameNode: TS.Node | undefined,
    kind: string,
    container: string | null,
    exported: boolean,
  ): void {
    if (
      !nameNode ||
      !(
        ts.isIdentifier(nameNode) ||
        ts.isStringLiteral(nameNode) ||
        ts.isPrivateIdentifier(nameNode)
      )
    ) {
      return;
    }
    const id = symbols.length;
    const pos = nameNode.getStart(sf);
    const f = rel(sf.fileName);
    symbols.push({
      id,
      name: nameNode.text,
      kind,
      container,
      file: fileIdx.get(sf.fileName) as number,
      line: sf.getLineAndCharacterOfPosition(pos).line + 1,
      exported,
      test: isTestFile(f),
      sig: sigOf(sf, node),
      pos,
    });
    declId.set(node, id);
    posId.set(`${sf.fileName}:${pos}`, id);
  }
  function members(
    sf: TS.SourceFile,
    list: readonly TS.Node[] | undefined,
    container: string,
  ): void {
    for (const m of list ?? []) {
      const k = KIND[m.kind];
      if (k) add(sf, m, nameOf(m), k, container, false);
      if (
        ts.isPropertyAssignment(m) &&
        m.initializer &&
        (ts.isArrowFunction(m.initializer) || ts.isFunctionExpression(m.initializer))
      ) {
        declId.set(m.initializer, declId.get(m));
      }
    }
  }
  for (const f of files) {
    const sf = need(program.getSourceFile(f), `source file ${f}`);
    for (const st of sf.statements) {
      const k = KIND[st.kind];
      const stName = nameOf(st);
      if (k && stName) {
        add(sf, st, stName, k, null, isExported(st));
        const stText = (stName as TS.Identifier).text;
        if (ts.isClassDeclaration(st) || ts.isInterfaceDeclaration(st)) {
          members(sf, st.members, stText);
        }
        if (ts.isTypeAliasDeclaration(st) && ts.isTypeLiteralNode(st.type)) {
          members(sf, st.type.members, stText);
        }
      } else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name)) continue;
          const init = d.initializer;
          const fn = init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
          add(sf, d, d.name, fn ? "function" : "variable", null, isExported(st));
          let obj: TS.Expression | undefined = init;
          while (
            obj &&
            (ts.isAsExpression(obj) ||
              ts.isSatisfiesExpression(obj) ||
              ts.isParenthesizedExpression(obj))
          ) {
            obj = obj.expression;
          }
          if (obj && ts.isObjectLiteralExpression(obj)) members(sf, obj.properties, d.name.text);
        }
      }
    }
  }
  log(
    `${files.length} files, ${symbols.length} symbols (${Math.round((Date.now() - t0) / 1000)}s)`,
  );

  // ---------- references ----------
  function classify(id: TS.Node): string {
    let n = id;
    const par = n.parent;
    if (
      par &&
      ((ts.isPropertyAccessExpression(par) && par.name === n) ||
        (ts.isQualifiedName(par) && par.right === n))
    ) {
      n = par;
    }
    const p = n.parent;
    if (!p) return "value";
    if (
      ts.isImportSpecifier(p) ||
      ts.isImportClause(p) ||
      ts.isNamespaceImport(p) ||
      ts.isImportEqualsDeclaration(p)
    ) {
      return "import";
    }
    if (ts.isExportSpecifier(p) || ts.isExportAssignment(p)) return "export";
    if (ts.isCallExpression(p) && p.expression === n) return "call";
    if (ts.isTaggedTemplateExpression(p) && p.tag === n) return "call";
    if (ts.isNewExpression(p) && p.expression === n) return "new";
    if ((ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p)) && p.tagName === n) {
      return "jsx";
    }
    if (ts.isJsxClosingElement(p)) return "jsx-close";
    if (ts.isExpressionWithTypeArguments(p) && p.parent && ts.isHeritageClause(p.parent)) {
      return "heritage";
    }
    for (
      let q: TS.Node | undefined = p;
      q && !ts.isStatement(q) && !ts.isSourceFile(q);
      q = q.parent
    ) {
      if (ts.isTypeNode(q) || ts.isTypeQueryNode(q)) return "type";
      if (ts.isExpression(q) && !ts.isExpressionWithTypeArguments(q)) break;
    }
    return "value";
  }
  function enclosing(node: TS.Node, selfId: number | undefined): number {
    for (let q: TS.Node | undefined = node.parent; q; q = q.parent) {
      const id = declId.get(q);
      if (id != null && id !== selfId) return id;
    }
    return -1;
  }
  const refs: GraphRef[] = []; // [symbolId, fileIdx, line, kind, enclosingId, viaId]
  let done = 0;
  const todo = symbols.filter((s) => !s.test);
  for (const s of todo) {
    const file = files[s.file] as string;
    let groups: readonly TS.ReferencedSymbol[] = [];
    try {
      groups = ls.findReferences(file, s.pos) ?? [];
    } catch (e) {
      s.error = String((e as Error).message).slice(0, 120);
    }
    const seen = new Set<string>();
    for (const g of groups) {
      const via = posId.get(`${g.definition.fileName}:${g.definition.textSpan.start}`) ?? -1;
      for (const r of g.references) {
        const fi = fileIdx.get(r.fileName);
        if (fi == null) continue;
        const key = `${fi}:${r.textSpan.start}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const sf = need(program.getSourceFile(r.fileName), `source file ${r.fileName}`);
        const node = nodeAt(ts, sf, r.textSpan.start);
        const kind = r.isDefinition ? "def" : node ? classify(node) : "value";
        if (kind === "jsx-close") continue;
        refs.push([
          s.id,
          fi,
          sf.getLineAndCharacterOfPosition(r.textSpan.start).line + 1,
          kind,
          node ? enclosing(node, r.isDefinition ? declId.get(node.parent) : -1) : -1,
          via === s.id ? -1 : via,
        ]);
      }
    }
    if (++done % 500 === 0) {
      log(`  refs: ${done}/${todo.length} symbols (${Math.round((Date.now() - t0) / 1000)}s)`);
    }
  }

  // ---------- implementations ----------
  const impls: GraphImpl[] = []; // [symbolId, fileIdx, line, implSymbolId, kindText]
  for (const s of symbols) {
    if (s.test || !["interface", "type", "class"].includes(s.kind) || s.container) continue;
    let locs: readonly TS.ImplementationLocation[] = [];
    try {
      locs = ls.getImplementationAtPosition(files[s.file] as string, s.pos) ?? [];
    } catch (e) {
      s.implError = String((e as Error).message).slice(0, 120);
    }
    for (const l of locs) {
      const fi = fileIdx.get(l.fileName);
      if (fi == null) continue;
      const sf = need(program.getSourceFile(l.fileName), `source file ${l.fileName}`);
      const node = nodeAt(ts, sf, l.textSpan.start);
      let implId = -1;
      for (let q: TS.Node | undefined = node; q && implId === -1; q = q.parent) {
        implId = declId.get(q) ?? -1;
      }
      if (implId === s.id) continue;
      impls.push([
        s.id,
        fi,
        sf.getLineAndCharacterOfPosition(l.textSpan.start).line + 1,
        implId,
        l.kind,
      ]);
    }
  }

  // ---------- imports ----------
  const imports: GraphImport[] = []; // [fromFileIdx, toFileIdx, "import" | "export"]
  for (const f of files) {
    const sf = need(program.getSourceFile(f), `source file ${f}`);
    for (const st of sf.statements) {
      const spec =
        (ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) &&
        st.moduleSpecifier &&
        ts.isStringLiteral(st.moduleSpecifier)
          ? st.moduleSpecifier.text
          : null;
      if (!spec) continue;
      const r = ts.resolveModuleName(spec, f, options, ts.sys).resolvedModule;
      const to = r && fileIdx.get(r.resolvedFileName);
      if (to != null) {
        imports.push([
          fileIdx.get(f) as number,
          to,
          ts.isImportDeclaration(st) ? "import" : "export",
        ]);
      }
    }
  }

  // Unresolved imports, as a record of how complete the program is.
  let unresolvedExternal = 0;
  const unresolvedInternal = new Set<string>();
  for (const f of files) {
    for (const d of program.getSemanticDiagnostics(program.getSourceFile(f))) {
      if (d.code === 2307) {
        const m =
          ts.flattenDiagnosticMessageText(d.messageText, "\n").match(/'([^']+)'/)?.[1] ?? "";
        if (m.startsWith(".") || m.startsWith("@sf/")) unresolvedInternal.add(`${rel(f)} -> ${m}`);
        else unresolvedExternal++;
      }
    }
  }

  return {
    meta: {
      ref: sha,
      typescript: ts.version,
      built: new Date().toISOString(),
      files: files.length,
      symbols: symbols.length,
      refs: refs.length,
      impls: impls.length,
      imports: imports.length,
      unresolvedExternal,
      unresolvedInternal: [...unresolvedInternal],
      limit: null,
      seconds: Math.round((Date.now() - t0) / 1000),
    },
    files: files.map(rel),
    symbols: symbols.map((s): GraphSymbol => {
      const { pos: _pos, ...rest } = s;
      return rest;
    }),
    refs,
    impls,
    imports,
  };
}

// ---------- command line ----------

const USAGE = "usage: build.ts [<rev>] | build.ts --lock-held <40-hex sha>";

const oneLine = (text: string): string => text.replace(/[\r\n]+/g, " ").trim();

/** The graph of `sha`, built in a temp clone of the repo's git common dir. */
function buildInTempClone(info: RepoInfo, sha: string, log: Log): Graph {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "codegraph-build-")));
  try {
    git(info.top, ["clone", "--quiet", "--no-checkout", "--no-hardlinks", info.commonDir, tmp]);
    git(tmp, ["checkout", "--quiet", "--detach", sha]);
    git(tmp, ["remote", "remove", "origin"]);
    linkDependencies(info.mainRoot, tmp);
    const ts = createRequire(join(info.mainRoot, "package.json"))("typescript") as TsModule;
    return buildGraph(tmp, ts, sha, log);
  } finally {
    // Unlink first, so clearing the clone can never reach the main checkout's folders.
    unlinkDependencies(tmp);
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function main(argv: string[], out: Log = stdoutLine): number {
  try {
    setPriority(19);
  } catch {
    // lowering our own priority is a courtesy, never a requirement
  }
  const lockHeld = argv[0] === "--lock-held";
  const args = lockHeld ? argv.slice(1) : argv;
  if (args.length > 1 || (lockHeld && args.length !== 1) || args[0]?.startsWith("--")) {
    process.stderr.write(`${USAGE}\n`);
    out(resultLine(null, "FAILED", USAGE));
    return 2;
  }
  const rev = args[0] ?? "main";
  let dir: string | null = null;
  let known: string | null = null;
  try {
    const info = repoInfo(process.cwd());
    dir = cacheDir(info.commonDir);
    const sha = lockHeld
      ? SHA_RE.test(rev)
        ? resolveRev(info.top, rev)
        : null
      : resolveRev(info.top, rev);
    if (sha === null) {
      out(resultLine(null, "BAD_REV", oneLine(rev)));
      return 1;
    }
    known = sha;
    if (existsSync(graphPath(dir, sha))) {
      out(resultLine(sha, "EXISTS", graphPath(dir, sha)));
      return 0;
    }
    if (!hasSources(info, sha)) {
      out(resultLine(sha, "NO_SOURCES", NO_SOURCES));
      return 0;
    }
    if (!installedLockfileMatches(info, sha)) {
      out(resultLine(sha, "LOCKFILE_DIFFERS"));
      return 1;
    }
    if (!lockHeld) {
      const got = acquireLock(dir, process.pid, sha);
      if (!got.ok) {
        const h = got.holder;
        out(
          resultLine(
            sha,
            "RUNNING",
            `building=${h.sha === null ? "-" : short(h.sha)} pid=${h.pid === null ? "-" : h.pid}`,
          ),
        );
        return 1;
      }
    }
    const started = Date.now();
    const graph = buildInTempClone(info, sha, out);
    const path = writeGraphAtomic(dir, sha, JSON.stringify(graph));
    pruneGraphs(dir, sha);
    releaseLock(dir, process.pid);
    out(resultLine(sha, "BUILT", `${path} ${Math.round((Date.now() - started) / 1000)}s`));
    return 0;
  } catch (e) {
    const message = oneLine(String((e as Error)?.message ?? e).split("\n")[0] ?? "");
    out(resultLine(known, "FAILED", message === "" ? "build failed" : message));
    return 1;
  } finally {
    // The lock is ours only if it names this process. In --lock-held mode every way out lets go of
    // the lock `ensure` handed over; a foreground run lets go of its own after a failure.
    if (dir !== null) releaseLock(dir, process.pid);
  }
}

if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  process.exitCode = main(process.argv.slice(2));
}
