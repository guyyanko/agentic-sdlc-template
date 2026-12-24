import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildGraph } from "../../scripts/team/codegraph/build.ts";
import type { Graph } from "../../scripts/team/codegraph/common.ts";
import {
  cacheDir,
  isAlive,
  listGraphs,
  lockPath,
  readLock,
  resolveRev,
  short,
} from "../../scripts/team/codegraph/common.ts";
import {
  isTestFile,
  linkDependencies,
  type TsModule,
  unlinkDependencies,
} from "../../scripts/team/codegraph/program.ts";
import { acquireLock, setLockPid } from "../../scripts/team/codegraph/store.ts";
import {
  cleanupTemps,
  commitFile,
  enterTempCache,
  makeFixtureRepo,
  remoteOnlyCommit,
  smallGraph,
  tempDir,
  testEnv,
  writeGraphFile,
} from "./codegraph-helpers.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const BUILD = join(import.meta.dirname, "..", "..", "scripts", "team", "codegraph", "build.ts");
const BUILD_SOURCE = readFileSync(BUILD, "utf8");

let restoreEnv: () => void;
beforeAll(() => {
  restoreEnv = enterTempCache();
});
afterAll(() => {
  restoreEnv();
  cleanupTemps();
});

type Run = { status: number | null; stdout: string; stderr: string; last: string };

const lastLine = (stdout: string): string => stdout.trimEnd().split("\n").at(-1) ?? "";

/** The build CLI in `cwd`, with its own cache folder `xdg` and its own TMPDIR `tmp`. */
function runBuild(
  cwd: string,
  args: string[],
  xdg: string,
  tmp: string,
  extra: Record<string, string> = {},
): Run {
  const r = spawnSync(process.execPath, [BUILD, ...args], {
    cwd,
    env: testEnv(xdg, { TMPDIR: tmp, TZ: "UTC", ...extra }),
    encoding: "utf8",
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, last: lastLine(r.stdout) };
}

const children: ChildProcess[] = [];
const startedTmps: string[] = [];
type Exit = { code: number | null; signal: NodeJS.Signals | null; stdout: string };

function startBuild(cwd: string, args: string[], xdg: string, tmp: string) {
  const child = spawn(process.execPath, [BUILD, ...args], {
    cwd,
    env: testEnv(xdg, { TMPDIR: tmp, TZ: "UTC" }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  startedTmps.push(tmp);
  let stdout = "";
  child.stdout?.on("data", (d: Buffer) => {
    stdout += d.toString();
  });
  const done = new Promise<Exit>((resolve) => {
    child.on("exit", (code, signal) => resolve({ code, signal, stdout }));
  });
  return { child, done };
}

const buildFolders = (tmp: string): string[] =>
  readdirSync(tmp).filter((n) => n.startsWith("codegraph-build-"));

async function waitFor(what: string, pred: () => boolean, ms = 30_000): Promise<void> {
  const until = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

afterEach(() => {
  for (const c of children.splice(0)) {
    if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  }
  // A killed build cannot clean its own clone.
  for (const tmp of startedTmps.splice(0)) {
    for (const name of buildFolders(tmp)) rmSync(join(tmp, name), { recursive: true, force: true });
  }
});

const head = (repo: string): string => resolveRev(repo, "main") as string;
const dirOf = (repo: string, xdg: string): string =>
  cacheDir(join(repo, ".git"), { XDG_CACHE_HOME: xdg });
const readGraph = (path: string): Graph => JSON.parse(readFileSync(path, "utf8")) as Graph;

// ---------- the fixture built once through the CLI ----------

describe("the graph of the fixture, built by the command", () => {
  let repo: string;
  let xdg: string;
  let tmp: string;
  let sha: string;
  let dir: string;
  let run: Run;
  let graph: Graph;
  let worktreesBefore: string;

  const symbol = (name: string, container: string | null = null) => {
    const found = graph.symbols.filter((s) => s.name === name && s.container === container);
    expect(found, `symbol ${name} in ${container}`).toHaveLength(1);
    return found[0] as Graph["symbols"][number];
  };
  const idx = (file: string): number => {
    const i = graph.files.indexOf(file);
    expect(i, `file ${file}`).toBeGreaterThanOrEqual(0);
    return i;
  };
  const refsTo = (symId: number, kind: string) =>
    graph.refs.filter((r) => r[0] === symId && r[3] === kind);

  beforeAll(() => {
    repo = makeFixtureRepo();
    xdg = tempDir("cg-xdg-");
    tmp = tempDir("cg-tmp-");
    sha = head(repo);
    dir = dirOf(repo, xdg);
    worktreesBefore = git(repo, ["worktree", "list"]);
    run = runBuild(repo, [], xdg, tmp);
    graph = readGraph(join(dir, `${sha}.json`));
  });

  it("exits 0 and prints the BUILT line last, naming the graph file and the seconds", () => {
    expect(run.status).toBe(0);
    expect(run.last).toMatch(
      new RegExp(`^RESULT codegraph/${short(sha)} BUILT ${join(dir, `${sha}.json`)} \\d+s$`),
    );
    expect(run.stdout).toContain("5 files, 11 symbols");
  });

  it("stores the full sha in meta.ref, a null limit, and counts that match the arrays", () => {
    expect(graph.meta.ref).toBe(sha);
    expect(graph.meta.limit).toBeNull();
    expect(graph.meta).toMatchObject({
      files: 5,
      symbols: graph.symbols.length,
      refs: graph.refs.length,
      impls: graph.impls.length,
      imports: graph.imports.length,
      unresolvedExternal: 0,
      unresolvedInternal: [],
    });
    expect(Object.keys(graph).sort()).toEqual(
      ["files", "imports", "impls", "meta", "refs", "symbols"].sort(),
    );
  });

  it("lists the files sorted, relative to the clone's root", () => {
    expect(graph.files).toEqual([
      "apps/x/src/Badge.tsx",
      "apps/x/src/badge.test.ts",
      "packages/a/src/index.ts",
      "packages/a/src/shape.ts",
      "packages/b/src/use.ts",
    ]);
  });

  it("records Shape as an exported interface with no container", () => {
    expect(symbol("Shape")).toMatchObject({ kind: "interface", container: null, exported: true });
  });

  it("records area twice, once in Shape and once in Square, both as methods", () => {
    expect(
      graph.symbols.filter((s) => s.name === "area").map((s) => [s.container, s.kind]),
    ).toEqual([
      ["Shape", "method"],
      ["Square", "method"],
    ]);
  });

  it("records the kinds of Square, the functions and the variables", () => {
    expect(symbol("Square").kind).toBe("class");
    for (const f of ["makeSquare", "totalArea", "run", "Badge"]) {
      expect(symbol(f).kind, f).toBe("function");
    }
    for (const v of ["maker", "page", "shown"]) expect(symbol(v).kind, v).toBe("variable");
  });

  it("marks only the symbol in badge.test.ts as a test", () => {
    expect(graph.symbols.filter((s) => s.test).map((s) => s.name)).toEqual(["shown"]);
    expect(symbol("shown").test).toBe(true);
  });

  it("keeps the first line of the declaration as sig", () => {
    expect(symbol("makeSquare").sig).toMatch(/^export function makeSquare\(side: number\): Shape/);
  });

  it("writes symbols without pos, and without error fields when the service did not fail", () => {
    for (const s of graph.symbols) {
      expect(Object.keys(s)).toEqual([
        "id",
        "name",
        "kind",
        "container",
        "file",
        "line",
        "exported",
        "test",
        "sig",
      ]);
    }
  });

  it("has one def ref for every symbol outside test files, and none for the test symbol", () => {
    const defs = graph.refs.filter((r) => r[3] === "def");
    for (const s of graph.symbols) {
      const own = defs.filter((r) => r[0] === s.id);
      expect(own.length, s.name).toBe(s.test ? 0 : 1);
    }
  });

  it("records a call to makeSquare in use.ts enclosed by run", () => {
    const use = idx("packages/b/src/use.ts");
    const calls = refsTo(symbol("makeSquare").id, "call").filter((r) => r[1] === use);
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c[4]).toBe(symbol("run").id);
  });

  it("records new Square enclosed by makeSquare", () => {
    const news = refsTo(symbol("Square").id, "new");
    expect(news).toHaveLength(1);
    expect(news[0]?.[4]).toBe(symbol("makeSquare").id);
  });

  it("records the implements clause as a heritage ref to Shape in shape.ts", () => {
    const refs = refsTo(symbol("Shape").id, "heritage");
    expect(refs).toHaveLength(1);
    expect(refs[0]?.[1]).toBe(idx("packages/a/src/shape.ts"));
  });

  it("records the Shape[] parameter in use.ts as a type ref enclosed by totalArea", () => {
    const refs = refsTo(symbol("Shape").id, "type").filter(
      (r) => r[1] === idx("packages/b/src/use.ts"),
    );
    expect(refs.map((r) => r[4])).toContain(symbol("totalArea").id);
  });

  it("records <Badge /> in Badge.tsx as a jsx ref enclosed by page", () => {
    const refs = refsTo(symbol("Badge").id, "jsx");
    expect(refs).toHaveLength(1);
    expect(refs[0]?.[1]).toBe(idx("apps/x/src/Badge.tsx"));
    expect(refs[0]?.[4]).toBe(symbol("page").id);
  });

  it("records the re-export of makeSquare in index.ts as an export ref", () => {
    const refs = refsTo(symbol("makeSquare").id, "export");
    expect(refs.map((r) => r[1])).toEqual([idx("packages/a/src/index.ts")]);
  });

  it("records the import specifier of makeSquare in use.ts as an import ref", () => {
    const refs = refsTo(symbol("makeSquare").id, "import");
    expect(refs.map((r) => r[1])).toEqual([idx("packages/b/src/use.ts")]);
  });

  it("stores a reference found through the other area member under via, never a via equal to the symbol", () => {
    // Shape.area and Square.area share references: the eval stores the other member's id as `via`.
    const areaShape = symbol("area", "Shape").id;
    const areaSquare = symbol("area", "Square").id;
    const viaRefs = graph.refs.filter((r) => r[0] === areaShape && r[5] === areaSquare);
    expect(viaRefs.length).toBeGreaterThan(0);
    for (const r of graph.refs) expect(r[5] === r[0]).toBe(false);
  });

  it("records Shape implemented by Square", () => {
    expect(graph.impls).toEqual([
      [symbol("Shape").id, idx("packages/a/src/shape.ts"), 2, symbol("Square").id, "class"],
    ]);
  });

  it("records the import and export edges between files, resolved through @fx/* and paths", () => {
    const edge = (from: string, to: string, kind: string) =>
      graph.imports.filter((e) => e[0] === idx(from) && e[1] === idx(to) && e[2] === kind);
    expect(edge("packages/b/src/use.ts", "packages/a/src/index.ts", "import")).toHaveLength(1);
    expect(edge("packages/a/src/index.ts", "packages/a/src/shape.ts", "export").length).toBe(2);
    expect(edge("apps/x/src/Badge.tsx", "packages/b/src/use.ts", "import")).toHaveLength(1);
    expect(edge("apps/x/src/badge.test.ts", "apps/x/src/Badge.tsx", "import")).toHaveLength(1);
    expect(graph.imports).toHaveLength(5);
    expect(graph.meta.unresolvedInternal).toEqual([]);
  });

  it("leaves no codegraph-build folder in TMPDIR and no extra git worktree", () => {
    expect(buildFolders(tmp)).toEqual([]);
    expect(git(repo, ["worktree", "list"])).toBe(worktreesBefore);
    expect(worktreesBefore.trim().split("\n")).toHaveLength(1);
  });

  it("leaves the fixture's node_modules, the sentinel and no lock behind", () => {
    expect(existsSync(join(repo, "node_modules", "typescript", "package.json"))).toBe(true);
    expect(lstatSync(join(repo, "node_modules")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(repo, "packages/a/node_modules/sentinel.txt"), "utf8")).toBe(
      "sentinel\n",
    );
    expect(existsSync(lockPath(dir))).toBe(false);
  });

  it("prints EXISTS on a second run and leaves the graph file untouched", () => {
    const path = join(dir, `${sha}.json`);
    const before = statSync(path).mtimeMs;
    const again = runBuild(repo, [], xdg, tmp);
    expect(again.status).toBe(0);
    expect(again.last).toBe(`RESULT codegraph/${short(sha)} EXISTS ${path}`);
    expect(statSync(path).mtimeMs).toBe(before);
    expect(buildFolders(tmp)).toEqual([]);
    expect(existsSync(lockPath(dir))).toBe(false);
  });

  it("gives, through buildGraph, the same graph as the command, apart from time and seconds", () => {
    const ts = createRequire(join(repo, "package.json"))("typescript") as TsModule;
    const direct = buildGraph(repo, ts, sha, () => {});
    const strip = (g: Graph) => ({ ...g, meta: { ...g.meta, built: "", seconds: 0 } });
    expect(strip(direct)).toEqual(strip(graph));
    expect(direct.meta.typescript).toBe(ts.version);
  });
});

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: testEnv(tempDir("cg-xdg-")),
  });
}

// ---------- what the walk, the sig cut and the symbol rules keep and leave out ----------

describe("the port's walk and symbol rules", () => {
  let graph: Graph;

  const sym = (name: string, container: string | null = null) => {
    const found = graph.symbols.filter((s) => s.name === name && s.container === container);
    expect(found, `symbol ${name} in ${container}`).toHaveLength(1);
    return found[0] as Graph["symbols"][number];
  };

  const lineOf = (n: number, name: string): string => {
    const prefix = `export function ${name}() { return "`;
    const tail = `"; }`;
    return `${prefix}${"x".repeat(n - prefix.length - tail.length)}${tail}`;
  };

  const RICH = [
    'import { makeSquare } from "./shape.ts";',
    "export enum Color { Red, Green }",
    "export class Box {",
    "  size = 1;",
    "  #secret = 2;",
    '  get label(): string { return "b"; }',
    "  set label(v: string) {}",
    "  open(): void {}",
    '  "quoted"(): void {}',
    "}",
    "export type Opts = { depth: number; run(): void };",
    "const short = 1;",
    'export const handlers = { go: () => makeSquare(1), stop() {}, name: "x", short } as const;',
    "export default function () {}",
    "export const arrow = (n: number) => makeSquare(n);",
    "export function mix<T>(base: T): T { return base; }",
    "export class Derived extends mix(Box) {}",
    "",
  ].join("\n");

  beforeAll(() => {
    const repo = makeFixtureRepo();
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    commitFile(repo, "packages/a/src/rich.ts", RICH, "rich");
    commitFile(repo, "packages/a/src/extra.ts", "export const extra = 1;\n", "extra");
    // A .d.ts the walk leaves out, but which a source imports, so the program holds it and
    // findReferences reports a reference to Shape from a file that is not in `files`.
    commitFile(
      repo,
      "packages/a/src/types.d.ts",
      'import type { Shape } from "./shape.ts";\nexport declare const t: Shape;\n',
      "d.ts",
    );
    commitFile(
      repo,
      "packages/a/src/unres.ts",
      [
        'import type { t } from "./types";',
        'import { z } from "./missing.ts";',
        'import { w } from "not-a-package";',
        "export const u = [z, w] as unknown as typeof t;",
        "",
      ].join("\n"),
      "unresolved",
    );
    // A function exported by default and by name, then re-exported under another name: the
    // language service reports the re-export's location in two groups; the build keeps it once.
    commitFile(
      repo,
      "packages/a/src/dflt.ts",
      "function dflt() {}\nexport default dflt;\nexport { dflt };\n",
      "dflt",
    );
    commitFile(
      repo,
      "packages/a/src/again.ts",
      'export { dflt as again } from "./dflt.ts";\n',
      "again",
    );
    commitFile(
      repo,
      "apps/x/src/Close.tsx",
      'import { Badge } from "./Badge.tsx";\nexport const closed = <Badge></Badge>;\n',
      "closing tag",
    );
    commitFile(
      repo,
      "packages/a/src/own.test.ts",
      [
        "export interface TShape { x(): void }",
        "export class TImpl implements TShape { x(): void {} }",
        "",
      ].join("\n"),
      "test-file interface",
    );
    commitFile(repo, "packages/a/dist/skip.ts", "export const inDist = 1;\n", "dist");
    commitFile(repo, "packages/a/.next/skip.ts", "export const inNext = 1;\n", "next");
    commitFile(repo, "apps/x/graphify-out/skip.ts", "export const inGraphify = 1;\n", "gout");
    commitFile(repo, "packages/a/src/at160.ts", `${lineOf(160, "at160")}\n`, "160");
    commitFile(repo, "packages/a/src/at161.ts", `${lineOf(161, "at161")}\n`, "161");
    const run = runBuild(repo, [], xdg, tmp);
    expect(run.status, run.stdout + run.stderr).toBe(0);
    graph = readGraph(join(dirOf(repo, xdg), `${head(repo)}.json`));
  });

  it("counts an unresolved relative import as internal and an unresolved package as external", () => {
    expect(graph.meta.unresolvedInternal).toEqual(["packages/a/src/unres.ts -> ./missing.ts"]);
    expect(graph.meta.unresolvedExternal).toBe(1);
  });

  it("stores a re-exported name's references from two groups without repeating the third copy", () => {
    const again = graph.files.indexOf("packages/a/src/again.ts");
    const rows = graph.refs
      .filter((r) => r[0] === sym("dflt").id && r[1] === again)
      .map((r) => [r[2], r[3]]);
    expect(rows).toEqual([
      [1, "export"],
      [1, "export"],
    ]);
  });

  it("stores one jsx ref for <Badge></Badge>, never one for the closing tag", () => {
    const badge = sym("Badge").id;
    const close = graph.files.indexOf("apps/x/src/Close.tsx");
    expect(
      graph.refs.filter((r) => r[0] === badge && r[1] === close && r[3] === "jsx"),
    ).toHaveLength(1);
    expect(graph.refs.some((r) => r[3] === "jsx-close")).toBe(false);
  });

  it("stores no reference located in a file outside the file list", () => {
    // types.d.ts refers to Shape but is not in `files`: its reference is left out, not stored as null.
    for (const r of graph.refs) {
      expect(Number.isInteger(r[1]) && r[1] >= 0 && r[1] < graph.files.length, String(r)).toBe(
        true,
      );
    }
    expect(graph.refs.filter((r) => r[0] === sym("Shape").id)).not.toHaveLength(0);
  });

  it("records no implementation for an interface declared in a test file, and keeps one for a non-test interface", () => {
    expect(graph.symbols.find((s) => s.name === "TShape")?.test).toBe(true);
    const tShape = sym("TShape").id;
    expect(graph.impls.filter((i) => i[0] === tShape)).toEqual([]);
    expect(graph.impls.filter((i) => i[0] === sym("Shape").id).length).toBeGreaterThan(0);
  });

  it("skips .d.ts files and the dist, .next and graphify-out folders, and keeps a normal file", () => {
    expect(graph.files).toContain("packages/a/src/extra.ts");
    expect(graph.files).toContain("packages/a/src/rich.ts");
    for (const skipped of [
      "packages/a/src/types.d.ts",
      "packages/a/dist/skip.ts",
      "packages/a/.next/skip.ts",
      "apps/x/graphify-out/skip.ts",
    ]) {
      expect(graph.files, skipped).not.toContain(skipped);
    }
    expect([...graph.files].sort()).toEqual(graph.files);
  });

  it("keeps a first line of 160 characters whole and cuts one of 161 to 157 plus three dots", () => {
    expect(sym("at160").sig).toBe(lineOf(160, "at160"));
    expect(sym("at160").sig).toHaveLength(160);
    expect(sym("at161").sig).toBe(`${lineOf(161, "at161").slice(0, 157)}...`);
    expect(sym("at161").sig).toHaveLength(160);
  });

  it("records enums as symbols but not their members", () => {
    expect(sym("Color")).toMatchObject({ kind: "enum", container: null, exported: true });
    expect(graph.symbols.some((s) => s.name === "Red" || s.name === "Green")).toBe(false);
  });

  it("records class members with the eval's kinds: property, private name, getter, setter, method, string name", () => {
    expect(
      graph.symbols.filter((s) => s.container === "Box").map((s) => [s.name, s.kind, s.exported]),
    ).toEqual([
      ["size", "property", false],
      ["#secret", "property", false],
      ["label", "getter", false],
      ["label", "setter", false],
      ["open", "method", false],
      ["quoted", "method", false],
    ]);
  });

  it("records the members of a type literal alias under the alias name", () => {
    expect(
      graph.symbols.filter((s) => s.container === "Opts").map((s) => [s.name, s.kind]),
    ).toEqual([
      ["depth", "property"],
      ["run", "method"],
    ]);
  });

  it("looks through `as const` to the members of a module-level object", () => {
    expect(
      graph.symbols.filter((s) => s.container === "handlers").map((s) => [s.name, s.kind]),
    ).toEqual([
      ["go", "property"],
      ["stop", "method"],
      ["name", "property"],
      ["short", "property"],
    ]);
  });

  it("classifies a class passed as a call argument inside an extends clause as value, not type", () => {
    const rich = graph.files.indexOf("packages/a/src/rich.ts");
    const uses = graph.refs.filter(
      (r) => r[0] === sym("Box").id && r[1] === rich && r[3] !== "def",
    );
    expect(uses.map((r) => [r[3], r[4]])).toEqual([["value", sym("Derived").id]]);
  });

  it("records an arrow-function variable as a function and skips an unnamed default export", () => {
    expect(sym("arrow").kind).toBe("function");
    expect(sym("short").kind).toBe("variable");
    expect(graph.symbols.some((s) => s.name === "default")).toBe(false);
  });

  it("encloses a call inside an object's arrow property by that property, and one in an arrow variable by the variable", () => {
    const makeSquare = sym("makeSquare").id;
    const rich = graph.files.indexOf("packages/a/src/rich.ts");
    const enclosers = graph.refs
      .filter((r) => r[0] === makeSquare && r[3] === "call" && r[1] === rich)
      .map((r) => r[4]);
    expect(enclosers.sort()).toEqual([sym("go", "handlers").id, sym("arrow").id].sort());
  });
});

// ---------- the command's other states ----------

describe("the command's refusals", () => {
  it("prints LOCKFILE_DIFFERS last, exits 1 and creates no cache folder when one byte of the installed lock differs", () => {
    const repo = makeFixtureRepo();
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    appendFileSync(join(repo, "node_modules", ".pnpm", "lock.yaml"), "x");
    const run = runBuild(repo, [], xdg, tmp);
    expect(run.status).toBe(1);
    expect(run.last).toBe(`RESULT codegraph/${short(head(repo))} LOCKFILE_DIFFERS`);
    expect(existsSync(join(xdg, "codegraph"))).toBe(false);
    expect(buildFolders(tmp)).toEqual([]);
  });

  it("prints BAD_REV with the rev for a name that is no commit and for one starting with a dash", () => {
    const repo = makeFixtureRepo();
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    for (const rev of ["nope", "-x"]) {
      const run = runBuild(repo, [rev], xdg, tmp);
      expect(run.status, rev).toBe(1);
      expect(run.last, rev).toBe(`RESULT codegraph/- BAD_REV ${rev}`);
    }
    expect(existsSync(join(xdg, "codegraph"))).toBe(false);
  });

  it("keeps the BAD_REV line to one line when the rev holds a line break", () => {
    const repo = makeFixtureRepo();
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    const run = runBuild(repo, ["a\nb"], xdg, tmp);
    expect(run.status).toBe(1);
    expect(run.last).toBe("RESULT codegraph/- BAD_REV a b");
    expect(run.stdout.trimEnd().split("\n")).toEqual(["RESULT codegraph/- BAD_REV a b"]);
  });

  it("treats --lock-held with a branch name or an unknown sha as BAD_REV, never as a rev to resolve", () => {
    const repo = makeFixtureRepo();
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    for (const arg of ["main", "a".repeat(40)]) {
      const run = runBuild(repo, ["--lock-held", arg], xdg, tmp);
      expect(run.status, arg).toBe(1);
      expect(run.last, arg).toBe(`RESULT codegraph/- BAD_REV ${arg}`);
    }
  });

  it("exits 2 with a FAILED usage line for an unknown option, extra arguments, or --lock-held without a sha", () => {
    const repo = makeFixtureRepo();
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    for (const args of [["--bogus"], ["main", "extra"], ["--lock-held"]]) {
      const run = runBuild(repo, args, xdg, tmp);
      expect(run.status, args.join(" ")).toBe(2);
      expect(run.last, args.join(" ")).toMatch(/^RESULT codegraph\/- FAILED usage: /);
    }
    expect(existsSync(join(xdg, "codegraph"))).toBe(false);
  });

  it("prints RUNNING with the holder's sha and pid, exits 1 and leaves the lock and the clone folder alone", () => {
    const repo = makeFixtureRepo();
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    const sha = head(repo);
    const dir = dirOf(repo, xdg);
    expect(acquireLock(dir, process.pid, sha)).toEqual({ ok: true });
    const lockBefore = readFileSync(lockPath(dir), "utf8");
    const run = runBuild(repo, [], xdg, tmp);
    expect(run.status).toBe(1);
    expect(run.last).toBe(
      `RESULT codegraph/${short(sha)} RUNNING building=${short(sha)} pid=${process.pid}`,
    );
    expect(readFileSync(lockPath(dir), "utf8")).toBe(lockBefore);
    expect(buildFolders(tmp)).toEqual([]);
    expect(listGraphs(dir)).toEqual([]);
  });

  it("prints FAILED with the first line of the error, last, releases its lock and leaves no clone when the build throws", () => {
    // No node_modules/typescript in the main checkout: the lockfile matches, so the build starts,
    // clones, links, and then cannot load TypeScript.
    const repo = makeFixtureRepo({ install: false });
    mkdirSync(join(repo, "node_modules", ".pnpm"), { recursive: true });
    copyFileSync(join(repo, "pnpm-lock.yaml"), join(repo, "node_modules", ".pnpm", "lock.yaml"));
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    const dir = dirOf(repo, xdg);
    const run = runBuild(repo, [], xdg, tmp);
    expect(run.status).toBe(1);
    expect(run.last).toBe(
      `RESULT codegraph/${short(head(repo))} FAILED Cannot find module 'typescript'`,
    );
    expect(run.last.split("\n")).toHaveLength(1);
    expect(existsSync(lockPath(dir))).toBe(false);
    expect(buildFolders(tmp)).toEqual([]);
    expect(listGraphs(dir)).toEqual([]);
    expect(existsSync(join(repo, "node_modules", ".pnpm", "lock.yaml"))).toBe(true);
  });
});

// ---------- other commits, keep-3 ----------

describe("which commit is built, and what is kept", () => {
  it("builds a commit reachable only from origin/main, which proves the temp clone has the object", () => {
    const repo = makeFixtureRepo();
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    const sha = remoteOnlyCommit(repo, "packages/a/src/remote.ts", "export const remote = 1;\n");
    expect(head(repo)).not.toBe(sha);
    const run = runBuild(repo, ["origin/main"], xdg, tmp);
    expect(run.status, run.stdout).toBe(0);
    const path = join(dirOf(repo, xdg), `${sha}.json`);
    expect(run.last).toMatch(new RegExp(`^RESULT codegraph/${short(sha)} BUILT ${path} \\d+s$`));
    const graph = readGraph(path);
    expect(graph.files).toContain("packages/a/src/remote.ts");
    expect(graph.meta.ref).toBe(sha);
    expect(buildFolders(tmp)).toEqual([]);
  });

  it("builds main, not HEAD, when no rev is given and another branch is checked out", () => {
    const repo = makeFixtureRepo();
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    const mainSha = head(repo);
    git(repo, ["switch", "--quiet", "--create", "feature"]);
    const featureSha = commitFile(repo, "packages/a/src/feature.ts", "export const f = 1;\n", "f");
    expect(featureSha).not.toBe(mainSha);
    const run = runBuild(repo, [], xdg, tmp);
    expect(run.status, run.stdout).toBe(0);
    const dir = dirOf(repo, xdg);
    expect(run.last).toMatch(new RegExp(`^RESULT codegraph/${short(mainSha)} BUILT `));
    expect(listGraphs(dir).map((g) => g.sha)).toEqual([mainSha]);
    expect(readGraph(join(dir, `${mainSha}.json`)).files).not.toContain(
      "packages/a/src/feature.ts",
    );
  });

  it("keeps exactly the new graph and the two newest older ones", () => {
    const repo = makeFixtureRepo();
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    const sha = head(repo);
    const dir = dirOf(repo, xdg);
    const base = Date.parse("2026-01-01T12:00:00Z");
    const hour = 3_600_000;
    const old3 = "3".repeat(40);
    const old2 = "2".repeat(40);
    const old1 = "1".repeat(40);
    writeGraphFile(dir, old3, smallGraph(old3), base - 3 * hour);
    writeGraphFile(dir, old2, smallGraph(old2), base - 2 * hour);
    writeGraphFile(dir, old1, smallGraph(old1), base - 1 * hour);
    const run = runBuild(repo, [], xdg, tmp);
    expect(run.status, run.stdout).toBe(0);
    expect(
      readdirSync(dir)
        .filter((n) => n.endsWith(".json"))
        .sort(),
    ).toEqual([`${old1}.json`, `${old2}.json`, `${sha}.json`].sort());
  });
});

// ---------- --lock-held ----------

describe("--lock-held", () => {
  it("builds without creating a lock when there is none, and still ends with no lock", async () => {
    const repo = makeFixtureRepo();
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    const sha = head(repo);
    const dir = dirOf(repo, xdg);
    const { done } = startBuild(repo, ["--lock-held", sha], xdg, tmp);
    await waitFor("the clone folder", () => buildFolders(tmp).length > 0);
    expect(existsSync(lockPath(dir))).toBe(false);
    const exit = await done;
    expect(exit.code).toBe(0);
    expect(lastLine(exit.stdout)).toMatch(
      new RegExp(`^RESULT codegraph/${short(sha)} BUILT ${join(dir, `${sha}.json`)} \\d+s$`),
    );
    expect(existsSync(lockPath(dir))).toBe(false);
    expect(existsSync(join(dir, `${sha}.json`))).toBe(true);
  });

  it("builds and leaves a lock that names another live process in place", () => {
    const repo = makeFixtureRepo();
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    const sha = head(repo);
    const dir = dirOf(repo, xdg);
    expect(acquireLock(dir, process.pid, sha)).toEqual({ ok: true });
    const lockBefore = readFileSync(lockPath(dir), "utf8");
    const run = runBuild(repo, ["--lock-held", sha], xdg, tmp);
    expect(run.status, run.stdout).toBe(0);
    expect(run.last).toMatch(/^RESULT codegraph\/[0-9a-f]{12} BUILT /);
    expect(readFileSync(lockPath(dir), "utf8")).toBe(lockBefore);
  });

  it("lets go of the lock that ensure handed to it, once the graph is written", async () => {
    const repo = makeFixtureRepo();
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    const sha = head(repo);
    const dir = dirOf(repo, xdg);
    expect(acquireLock(dir, process.pid, sha)).toEqual({ ok: true });
    const { child, done } = startBuild(repo, ["--lock-held", sha], xdg, tmp);
    expect(setLockPid(dir, process.pid, child.pid as number, sha)).toBe(true);
    expect(readLock(dir)?.pid).toBe(child.pid);
    const exit = await done;
    expect(exit.code).toBe(0);
    expect(existsSync(lockPath(dir))).toBe(false);
    expect(existsSync(join(dir, `${sha}.json`))).toBe(true);
  });

  it("leaves a lock that names a different, dead process alone even when the graph already exists", () => {
    const repo = makeFixtureRepo();
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    const sha = head(repo);
    const dir = dirOf(repo, xdg);
    writeGraphFile(dir, sha, smallGraph(sha));
    // Release is by pid: a lock naming any other process is not the build's to remove.
    writeFileSync(lockPath(dir), `4194303 ${sha} 2026-01-01T12:00:00Z\n`);
    const run = runBuild(repo, ["--lock-held", sha], xdg, tmp);
    expect(run.status).toBe(0);
    expect(run.last).toBe(`RESULT codegraph/${short(sha)} EXISTS ${join(dir, `${sha}.json`)}`);
    expect(readFileSync(lockPath(dir), "utf8")).toBe(`4194303 ${sha} 2026-01-01T12:00:00Z\n`);
  });
});

// ---------- priority, and a build that is killed ----------

describe("a foreground build, its priority and a kill", () => {
  it("runs at nice 19, holds the lock under its own pid, and leaves a dead pid's lock and no graph when killed", async () => {
    const repo = makeFixtureRepo();
    const xdg = tempDir("cg-xdg-");
    const tmp = tempDir("cg-tmp-");
    const sha = head(repo);
    const dir = dirOf(repo, xdg);
    const first = startBuild(repo, [], xdg, tmp);
    const pid = first.child.pid as number;
    await waitFor("the clone folder", () => buildFolders(tmp).length > 0);
    const nice = execFileSync("ps", ["-o", "ni=", "-p", String(pid)], { encoding: "utf8" }).trim();
    expect(nice).toBe("19");
    expect(readLock(dir)?.pid).toBe(pid);
    expect(readLock(dir)?.sha).toBe(sha);

    // Once the clone's node_modules link exists, checkout and remote removal are done: the clone
    // has no remote, and its objects are copies, not hard links to the repo's.
    const clone = join(tmp, buildFolders(tmp)[0] as string);
    await waitFor("the clone's node_modules link", () => {
      try {
        return lstatSync(join(clone, "node_modules")).isSymbolicLink();
      } catch {
        return false;
      }
    });
    expect(git(clone, ["remote"])).toBe("");
    const objects = join(clone, ".git", "objects");
    const loose = readdirSync(objects)
      .filter((d) => /^[0-9a-f]{2}$/.test(d))
      .flatMap((d) => readdirSync(join(objects, d)).map((f) => join(objects, d, f)));
    expect(loose.length).toBeGreaterThan(0);
    for (const f of loose) expect(statSync(f).nlink, f).toBe(1);

    first.child.kill("SIGKILL");
    const exit = await first.done;
    expect(exit.signal).toBe("SIGKILL");
    expect(readLock(dir)?.pid).toBe(pid);
    expect(isAlive(pid)).toBe(false);
    expect(existsSync(join(dir, `${sha}.json`))).toBe(false);
    expect(listGraphs(dir)).toEqual([]);

    // The next build takes the dead build's lock over, finishes, and does not touch the sentinel.
    const second = runBuild(repo, [], xdg, tmp);
    expect(second.status, second.stdout).toBe(0);
    expect(second.last).toMatch(/^RESULT codegraph\/[0-9a-f]{12} BUILT /);
    expect(existsSync(lockPath(dir))).toBe(false);
    expect(readFileSync(join(repo, "packages/a/node_modules/sentinel.txt"), "utf8")).toBe(
      "sentinel\n",
    );
    expect(lstatSync(join(repo, "node_modules")).isSymbolicLink()).toBe(false);
  });

  it("installs no signal handler: a handler would only run after the synchronous build ended", () => {
    const handler = /process\s*\.\s*on(?:ce)?\s*\(\s*["'`]SIG/;
    expect(handler.test(BUILD_SOURCE)).toBe(false);
    expect(BUILD_SOURCE).not.toContain('process.on("SIG');
    // Positive control: the check fires on a source that does install one.
    expect(handler.test('process.on("SIGTERM", () => {});')).toBe(true);
  });

  it("writes the graph only through writeGraphAtomic, never with a direct file write", () => {
    const direct = /\bwriteFileSync\s*\(|\bappendFileSync\s*\(|\bcreateWriteStream\s*\(/;
    expect(BUILD_SOURCE).toContain("writeGraphAtomic(");
    expect(direct.test(BUILD_SOURCE)).toBe(false);
    // Positive control: the check fires on a source that writes the graph directly.
    expect(direct.test("writeFileSync(graphPath(dir, sha), json);")).toBe(true);
  });
});

// ---------- program.ts ----------

describe("isTestFile", () => {
  it("is true for .test and .spec files and for files under tests/, e2e/ and __tests__/", () => {
    for (const p of [
      "a.test.ts",
      "src/a.spec.tsx",
      "packages/x/tests/a.ts",
      "tests/a.ts",
      "apps/web/e2e/login.ts",
      "src/__tests__/a.tsx",
    ]) {
      expect(isTestFile(p), p).toBe(true);
    }
  });

  it("is false for names that only look like tests", () => {
    for (const p of [
      "src/contest.ts",
      "src/tests.ts",
      "src/mytests/a.ts",
      "src/a.test.js",
      "src/test.ts",
      "src/e2e.ts",
      "src/a.testing.ts",
    ]) {
      expect(isTestFile(p), p).toBe(false);
    }
  });
});

describe("linkDependencies and unlinkDependencies", () => {
  function layout() {
    const main = tempDir("cg-main-");
    const clone = tempDir("cg-clone-");
    mkdirSync(join(main, "node_modules"));
    mkdirSync(join(main, "packages/a/node_modules"), { recursive: true });
    writeFileSync(join(main, "packages/a/node_modules/dep.txt"), "dep\n");
    mkdirSync(join(main, "packages/b"), { recursive: true });
    mkdirSync(join(main, "packages/c/node_modules"), { recursive: true });
    mkdirSync(join(main, "apps/x/node_modules"), { recursive: true });
    for (const d of ["packages/a", "packages/b", "apps/x"])
      mkdirSync(join(clone, d), { recursive: true });
    return { main, clone };
  }
  const isLink = (p: string): boolean => {
    try {
      return lstatSync(p).isSymbolicLink();
    } catch {
      return false;
    }
  };

  it("links the root node_modules and each package's that exists in both trees, and only those", () => {
    const { main, clone } = layout();
    linkDependencies(main, clone);
    expect(isLink(join(clone, "node_modules"))).toBe(true);
    expect(isLink(join(clone, "packages/a/node_modules"))).toBe(true);
    expect(isLink(join(clone, "apps/x/node_modules"))).toBe(true);
    expect(existsSync(join(clone, "packages/a/node_modules/dep.txt"))).toBe(true);
    // b has no node_modules in the main tree, c has no folder in the clone.
    expect(existsSync(join(clone, "packages/b/node_modules"))).toBe(false);
    expect(existsSync(join(clone, "packages/c"))).toBe(false);
  });

  it("removes the links and leaves the folders they pointed at", () => {
    const { main, clone } = layout();
    linkDependencies(main, clone);
    unlinkDependencies(clone);
    for (const p of ["node_modules", "packages/a/node_modules", "apps/x/node_modules"]) {
      expect(existsSync(join(clone, p)), p).toBe(false);
    }
    expect(readFileSync(join(main, "packages/a/node_modules/dep.txt"), "utf8")).toBe("dep\n");
    expect(existsSync(join(main, "node_modules"))).toBe(true);
  });

  it("removes a dangling link but never a real node_modules folder", () => {
    const { clone } = layout();
    symlinkSync(join(clone, "does-not-exist"), join(clone, "node_modules"));
    mkdirSync(join(clone, "packages/b/node_modules"));
    writeFileSync(join(clone, "packages/b/node_modules/keep.txt"), "keep\n");
    unlinkDependencies(clone);
    expect(isLink(join(clone, "node_modules"))).toBe(false);
    expect(() => lstatSync(join(clone, "node_modules"))).toThrow();
    expect(readFileSync(join(clone, "packages/b/node_modules/keep.txt"), "utf8")).toBe("keep\n");
  });
});
