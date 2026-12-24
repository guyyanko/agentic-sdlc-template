// Shared test helpers for the code graph: a fixture TypeScript project in a temp git repo,
// a temp cache folder, and a hand-made graph that describes the fixture.
// Imports nothing from vitest, so a plain `node` script can load it too.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Graph } from "../../scripts/team/codegraph/common.ts";
import { graphPath } from "../../scripts/team/codegraph/common.ts";

// ---------- temp folders ----------

const temps: string[] = [];

/** A new empty folder under the OS temp folder, as a real path. Removed by cleanupTemps(). */
export function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

export function cleanupTemps(): void {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** The checkout that runs the tests: the folder above this one that holds pnpm-workspace.yaml. */
export function testsRepoRoot(): string {
  let dir = import.meta.dirname;
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    const up = dirname(dir);
    if (up === dir) throw new Error("no pnpm-workspace.yaml above the tests folder");
    dir = up;
  }
}

// ---------- environment ----------

/** Point XDG_CACHE_HOME and HOME at temp folders. Returns the function that puts them back. */
export function enterTempCache(): () => void {
  const before = { xdg: process.env.XDG_CACHE_HOME, home: process.env.HOME };
  process.env.XDG_CACHE_HOME = tempDir("cg-xdg-");
  process.env.HOME = tempDir("cg-home-");
  return () => {
    for (const [name, value] of [
      ["XDG_CACHE_HOME", before.xdg],
      ["HOME", before.home],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

/** A child environment: no GIT_* variables, a temp HOME, no global git config, a test identity. */
export function testEnv(xdg: string, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("GIT_")) env[k] = v;
  }
  return {
    ...env,
    XDG_CACHE_HOME: xdg,
    HOME: tempDir("cg-home-"),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
    ...extra,
  };
}

function run(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: testEnv(join(tmpdir(), "cg-unused-xdg")),
  }).trim();
}

// ---------- the fixture project ----------

const SHAPE = [
  "export interface Shape { area(): number }",
  "export class Square implements Shape { constructor(readonly side: number) {} area(): number { return this.side * this.side; } }",
  "export function makeSquare(side: number): Shape { return new Square(side); }",
];
const INDEX = [
  'export { makeSquare, Square } from "./shape.ts";',
  'export type { Shape } from "./shape.ts";',
];
const USE = [
  'import { makeSquare, type Shape } from "@fx/a";',
  "export function totalArea(shapes: Shape[]): number { return shapes.reduce((sum, s) => sum + s.area(), 0); }",
  "export function run(): number { return totalArea([makeSquare(2), makeSquare(3)]); }",
  "export const maker = makeSquare;",
];
const BADGE = [
  'import { run } from "@fx/b";',
  "export function Badge(): string { return String(run()); }",
  "export const page = <Badge />;",
];
const BADGE_TEST = ['import { Badge } from "./Badge.tsx";', "export const shown = Badge();"];

const LOCKFILE = "lockfileVersion: '9.0'\n# codegraph fixture\n";

const lines = (l: string[]) => `${l.join("\n")}\n`;

/** The fixture's committed files: path to text. */
export const FIXTURE_FILES: Record<string, string> = {
  ".gitignore": "node_modules/\n",
  "package.json": '{"name":"fixture","private":true,"type":"module"}\n',
  "pnpm-lock.yaml": LOCKFILE,
  "packages/a/package.json": '{"name":"@fx/a","exports":{".":"./src/index.ts"}}\n',
  "packages/a/src/shape.ts": lines(SHAPE),
  "packages/a/src/index.ts": lines(INDEX),
  "packages/b/package.json": '{"name":"@fx/b","exports":{".":"./src/use.ts"}}\n',
  "packages/b/src/use.ts": lines(USE),
  "apps/x/package.json": '{"name":"@fx/x","private":true}\n',
  "apps/x/src/Badge.tsx": lines(BADGE),
  "apps/x/src/badge.test.ts": lines(BADGE_TEST),
};

function put(root: string, rel: string, text: string): void {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** A temp git repo on `main` with one commit "fixture". `install` adds the git-ignored node_modules. */
export function makeFixtureRepo(opts: { install?: boolean } = {}): string {
  const install = opts.install ?? true;
  const root = tempDir("cg-fixture-");
  for (const [rel, text] of Object.entries(FIXTURE_FILES)) put(root, rel, text);
  run(root, ["init", "--quiet", "--initial-branch=main"]);
  run(root, ["add", "."]);
  run(root, ["commit", "--quiet", "-m", "fixture"]);
  if (install) {
    mkdirSync(join(root, "node_modules", ".pnpm"), { recursive: true });
    copyFileSync(join(root, "pnpm-lock.yaml"), join(root, "node_modules", ".pnpm", "lock.yaml"));
    const here = testsRepoRoot();
    mkdirSync(join(root, "node_modules", "@types"), { recursive: true });
    symlinkSync(
      realpathSync(join(here, "node_modules", "typescript")),
      join(root, "node_modules", "typescript"),
    );
    symlinkSync(
      realpathSync(join(here, "node_modules", "@types", "node")),
      join(root, "node_modules", "@types", "node"),
    );
    put(root, "packages/a/node_modules/sentinel.txt", "sentinel\n");
  }
  return root;
}

/** Write a file, commit it, and return the new HEAD sha. */
export function commitFile(root: string, rel: string, text: string, msg: string): string {
  put(root, rel, text);
  run(root, ["add", "--", rel]);
  run(root, ["commit", "--quiet", "-m", msg]);
  return run(root, ["rev-parse", "HEAD"]);
}

/** A commit reachable only from refs/remotes/origin/main. Returns its sha; the checkout is unchanged. */
export function remoteOnlyCommit(root: string, rel: string, text: string): string {
  const branch = "cg-remote-only";
  run(root, ["switch", "--quiet", "--create", branch]);
  const sha = commitFile(root, rel, text, "remote only");
  run(root, ["update-ref", "refs/remotes/origin/main", sha]);
  run(root, ["switch", "--quiet", "main"]);
  run(root, ["branch", "--quiet", "-D", branch]);
  return sha;
}

// ---------- graphs ----------

/** Write `<sha>.json` into a cache folder, optionally setting its file time. */
export function writeGraphFile(dir: string, sha: string, graph: Graph, mtimeMs?: number): string {
  mkdirSync(dir, { recursive: true });
  const path = graphPath(dir, sha);
  writeFileSync(path, JSON.stringify(graph));
  if (mtimeMs !== undefined) utimesSync(path, mtimeMs / 1000, mtimeMs / 1000);
  return path;
}

/** A hand-made graph in the reference's shape that describes the fixture's code. */
export function smallGraph(sha: string): Graph {
  const files = [
    "apps/x/src/Badge.tsx", // 0
    "apps/x/src/badge.test.ts", // 1
    "packages/a/src/index.ts", // 2
    "packages/a/src/shape.ts", // 3
    "packages/b/src/use.ts", // 4
  ];
  const sym = (
    id: number,
    name: string,
    kind: string,
    container: string | null,
    file: number,
    line: number,
    exported: boolean,
    sig: string,
  ) => ({
    id,
    name,
    kind,
    container,
    file,
    line,
    exported,
    test: file === 1,
    sig,
  });
  const rawSymbols = [
    sym(0, "Badge", "function", null, 0, 2, true, "export function Badge(): string {"),
    sym(1, "page", "variable", null, 0, 3, true, "page = <Badge />"),
    sym(2, "shown", "variable", null, 1, 2, true, "shown = Badge()"),
    sym(3, "Shape", "interface", null, 3, 1, true, "export interface Shape { area(): number }"),
    sym(4, "area", "method", "Shape", 3, 1, false, "area(): number"),
    sym(5, "Square", "class", null, 3, 2, true, "export class Square implements Shape {"),
    sym(6, "area", "method", "Square", 3, 2, false, "area(): number {"),
    sym(
      7,
      "makeSquare",
      "function",
      null,
      3,
      3,
      true,
      "export function makeSquare(side: number): Shape {",
    ),
    sym(
      8,
      "totalArea",
      "function",
      null,
      4,
      2,
      true,
      "export function totalArea(shapes: Shape[]): number {",
    ),
    sym(9, "run", "function", null, 4, 3, true, "export function run(): number {"),
    sym(10, "maker", "variable", null, 4, 4, true, "maker = makeSquare"),
  ];
  // The eval's sig is the first line of the declaration's text. A top-level function, class or
  // interface in the fixture is one whole line, so its sig is that line.
  const wholeLine = new Set([0, 3, 5, 7, 8, 9]);
  const symbols = rawSymbols.map((s) => ({
    ...s,
    sig: wholeLine.has(s.id)
      ? (
          (FIXTURE_FILES[files[s.file] as string] as string).split("\n")[s.line - 1] as string
        ).trim()
      : s.id === 6
        ? "area(): number { return this.side * this.side; }"
        : s.sig,
  }));
  const refs: Graph["refs"] = [
    ...symbols.map((s): Graph["refs"][number] => [
      s.id,
      s.file,
      s.line,
      "def",
      s.container === null
        ? -1
        : (symbols.find((c) => c.name === s.container && c.file === s.file)?.id ?? -1),
      -1,
    ]),
    [7, 4, 3, "call", 9, -1],
    [5, 3, 3, "new", 7, -1],
    [3, 4, 2, "type", 8, -1],
    [3, 3, 2, "heritage", 5, -1],
    [0, 0, 3, "jsx", 1, -1],
    [7, 2, 1, "export", -1, -1],
  ];
  const impls: Graph["impls"] = [[3, 3, 2, 5, "class"]];
  const imports: Graph["imports"] = [
    [4, 2, "import"],
    [2, 3, "export"],
    [0, 4, "import"],
    [1, 0, "import"],
  ];
  return {
    meta: {
      ref: sha,
      typescript: "6.0.3",
      built: "2026-11-29T07:44:55.000Z",
      files: files.length,
      symbols: symbols.length,
      refs: refs.length,
      impls: impls.length,
      imports: imports.length,
      unresolvedExternal: 0,
      unresolvedInternal: [],
      limit: null,
      seconds: 0,
    },
    files,
    symbols,
    refs,
    impls,
    imports,
  };
}
