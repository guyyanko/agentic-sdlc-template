import { type ChildProcess, execFileSync, execSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cacheDir, cacheRoot } from "../../scripts/team/codegraph/common.ts";
import { callTool, indexGraph, toolList } from "../../scripts/team/codegraph/tools.ts";
import {
  cleanupTemps,
  commitFile,
  enterTempCache,
  makeFixtureRepo,
  remoteOnlyCommit,
  smallGraph,
  tempDir,
  testEnv,
  testsRepoRoot,
  writeGraphFile,
} from "./codegraph-helpers.ts";

const SERVER = join(testsRepoRoot(), "scripts", "team", "codegraph", "server.ts");
const SRC_DIR = join(testsRepoRoot(), "scripts", "team", "codegraph");

const INSTRUCTIONS =
  "Code graph of packages/ and apps/ from the TypeScript language service, built at a recent commit of main. Each answer names that commit and the files changed since in the main checkout. Paths are relative to the repository root.";
const NOT_BUILT =
  "Code graph not built yet: no stored graph is at a commit in the main checkout's history. Build one in the background with `bash scripts/team/codegraph.sh ensure` (about 7 minutes; the next answer picks it up), or in the foreground with `pnpm codegraph`.";
const NOTE = "Edits in a developer's own worktree are not listed.";
const CALLS_LINE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z [a-z_]+ \d+ ([0-9a-f]{12}|-)$/;
const RPC_TIMEOUT_MS = 20_000;

// Each test starts node and runs git many times; the default 5 s is too tight on a loaded machine.
vi.setConfig({ testTimeout: 60_000 });

const clean = (sha: string) =>
  `Graph at commit ${sha.slice(0, 12)}. No files under packages/ or apps/ differ from it in the main checkout. ${NOTE}`;
const changed = (sha: string, n: number, list: string) =>
  `Graph at commit ${sha.slice(0, 12)}. Files under packages/ and apps/ that differ from it in the main checkout, uncommitted ones included (${n}): ${list}. ${NOTE}`;

type Msg = {
  id?: number | null;
  result?: {
    protocolVersion?: string;
    capabilities?: unknown;
    serverInfo?: unknown;
    instructions?: string;
    tools?: unknown[];
    content?: { type: string; text: string }[];
    isError?: boolean;
  };
  error?: { code: number; message: string };
};

/** A small stdio driver: one JSON line out, one JSON line back, with a timeout on every wait. */
class Driver {
  readonly child: ChildProcess;
  readonly stdoutLines: string[] = [];
  stderr = "";
  private queue: Msg[] = [];
  private waiter: ((m: Msg) => void) | null = null;
  private buf = "";
  private nextId = 0;
  private exited: Promise<number | null>;

  readonly cwd: string;
  readonly home: string;

  constructor(env: Record<string, string>, cwd: string) {
    this.cwd = cwd;
    this.home = env.HOME as string;
    this.child = spawn(process.execPath, [SERVER], { env, cwd, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout?.setEncoding("utf8");
    this.child.stderr?.setEncoding("utf8");
    this.child.stderr?.on("data", (d: string) => {
      this.stderr += d;
    });
    this.child.stdout?.on("data", (d: string) => {
      this.buf += d;
      for (let i = this.buf.indexOf("\n"); i >= 0; i = this.buf.indexOf("\n")) {
        const line = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        this.stdoutLines.push(line);
        const m = JSON.parse(line) as Msg;
        if (this.waiter) {
          const w = this.waiter;
          this.waiter = null;
          w(m);
        } else this.queue.push(m);
      }
    });
    this.exited = new Promise((resolve) => this.child.on("exit", (code) => resolve(code)));
    drivers.push(this);
  }

  next(): Promise<Msg> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        reject(new Error(`no reply within ${RPC_TIMEOUT_MS} ms. stderr: ${this.stderr}`));
      }, RPC_TIMEOUT_MS);
      this.waiter = (m) => {
        clearTimeout(timer);
        resolve(m);
      };
    });
  }

  send(m: unknown): void {
    this.child.stdin?.write(`${JSON.stringify(m)}\n`);
  }

  async rpc(method: string, params?: unknown): Promise<Msg> {
    const id = ++this.nextId;
    this.send({ jsonrpc: "2.0", id, method, params });
    const m = await this.next();
    expect(m.id).toBe(id);
    return m;
  }

  async init(): Promise<Msg> {
    const r = await this.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
    this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return r;
  }

  async call(name: string, args?: unknown): Promise<{ text: string; isError: boolean }> {
    const m = await this.rpc("tools/call", { name, arguments: args });
    const content = m.result?.content;
    expect(content).toHaveLength(1);
    expect(content?.[0]?.type).toBe("text");
    return { text: content?.[0]?.text as string, isError: m.result?.isError as boolean };
  }

  async close(): Promise<number | null> {
    this.child.stdin?.end();
    const timer = setTimeout(() => this.child.kill("SIGKILL"), RPC_TIMEOUT_MS);
    const code = await this.exited;
    clearTimeout(timer);
    return code;
  }
}

const drivers: Driver[] = [];

let restore: () => void;
beforeAll(() => {
  restore = enterTempCache();
});
afterEach(() => {
  for (const d of drivers.splice(0)) if (d.child.exitCode === null) d.child.kill("SIGKILL");
});
afterAll(() => {
  restore();
  cleanupTemps();
});

function git(root: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: testEnv(tempDir("cg-gitxdg-")),
  }).trim();
}

type Scenario = { root: string; xdg: string; dir: string; head: string };

/** A fixture repo with its own temp cache root. `dir` is the folder the server keeps graphs in. */
function scenario(): Scenario {
  const root = makeFixtureRepo({ install: false });
  const xdg = tempDir("cg-xdg-");
  const dir = cacheDir(join(root, ".git"), { XDG_CACHE_HOME: xdg });
  return { root, xdg, dir, head: git(root, "rev-parse", "HEAD") };
}

const graphAt = (s: Scenario, sha: string, mtimeMs?: number) =>
  writeGraphFile(s.dir, sha, smallGraph(sha), mtimeMs);

function start(
  s: Scenario,
  opts: { project?: string | null; cwd?: string; extra?: Record<string, string> } = {},
): Driver {
  const extra: Record<string, string> = { ...opts.extra };
  if (opts.project !== null) extra.CLAUDE_PROJECT_DIR = opts.project ?? s.root;
  return new Driver(testEnv(s.xdg, extra), opts.cwd ?? tempDir("cg-cwd-"));
}

/** The expected text of one tool on the small graph, from the pure tools module. */
const smallAnswer = (sha: string, tool: string, args: unknown) =>
  callTool(indexGraph(smallGraph(sha)), tool, args).text;

describe("initialize, tools/list and the other JSON-RPC methods", () => {
  it("answers initialize with the server info, the tools capability, the echoed protocol version and the exact instructions", async () => {
    const s = scenario();
    const d = start(s);
    const r = await d.rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {} });
    expect(r.result).toEqual({
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "codegraph", version: "1.0.0" },
      instructions: INSTRUCTIONS,
    });
    expect(await d.close()).toBe(0);
  });

  it("defaults the protocol version to 2025-06-18 when the client sends none", async () => {
    const d = start(scenario());
    const r = await d.rpc("initialize");
    expect(r.result?.protocolVersion).toBe("2025-06-18");
  });

  it("lists the six tools exactly as toolList() does, descriptions and schemas included", async () => {
    const d = start(scenario());
    await d.init();
    const r = await d.rpc("tools/list", {});
    expect(r.result?.tools).toEqual(JSON.parse(JSON.stringify(toolList())));
    expect(((r.result?.tools ?? []) as { name: string }[]).map((t) => t.name)).toEqual([
      "find_symbol",
      "references",
      "callers",
      "callees",
      "implementations",
      "file_imports",
    ]);
  });

  it("answers ping with an empty result, gives -32601 for an unknown method, and stays silent for notifications", async () => {
    const d = start(scenario());
    await d.init();
    expect((await d.rpc("ping")).result).toEqual({});
    const bad = await d.rpc("resources/list", {});
    expect(bad.error).toEqual({ code: -32601, message: "method not found: resources/list" });
    d.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: {} });
    d.send({ jsonrpc: "2.0", method: "something/else" });
    const after = await d.rpc("ping");
    expect(after.result).toEqual({});
    expect(d.stdoutLines).toHaveLength(4);
  });

  it("answers a line that is not JSON with a -32700 parse error and an id of null, then carries on", async () => {
    const d = start(scenario());
    d.child.stdin?.write("this is not json\n");
    const e = await d.next();
    expect(e).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "parse error" },
    });
    d.child.stdin?.write("null\n");
    expect((await d.next()).error?.code).toBe(-32700);
    d.child.stdin?.write("\n   \n");
    expect((await d.rpc("ping")).result).toEqual({});
  });
});

describe("lazy start: nothing is read and no git runs until a tool call needs it", () => {
  it("runs no git and creates no cache folder for initialize, tools/list and ping, even with no graph", async () => {
    const s = scenario();
    const shim = tempDir("cg-shim-");
    const log = join(tempDir("cg-shimlog-"), "git-runs.txt");
    const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    writeFileSync(join(shim, "git"), `#!/bin/sh\necho "$@" >> "$SHIM_LOG"\nexec "${real}" "$@"\n`);
    chmodSync(join(shim, "git"), 0o755);
    const d = start(s, {
      extra: { PATH: `${shim}:${process.env.PATH ?? ""}`, SHIM_LOG: log },
    });
    await d.init();
    await d.rpc("tools/list", {});
    await d.rpc("ping");
    expect(existsSync(log)).toBe(false);
    expect(existsSync(cacheRoot({ XDG_CACHE_HOME: s.xdg }))).toBe(false);
    // Positive control: the first tool call does run git through the shim.
    await d.call("find_symbol", { name: "x" });
    expect(readFileSync(log, "utf8")).toContain("rev-parse");
  });

  it("answers initialize and tools/list when an unreadable graph file is present, and does not touch it", async () => {
    const s = scenario();
    const path = writeGraphFile(s.dir, s.head, smallGraph(s.head));
    writeFileSync(path, '{"meta": ');
    const before = readFileSync(path, "utf8");
    const d = start(s);
    expect((await d.init()).result?.instructions).toBe(INSTRUCTIONS);
    expect((await d.rpc("tools/list", {})).result?.tools).toHaveLength(6);
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(existsSync(join(s.dir, "calls.log"))).toBe(false);
  });

  it("starts in a folder that is no git repository without failing", async () => {
    const d = start(scenario(), { project: tempDir("cg-nogit-") });
    expect((await d.init()).result?.serverInfo).toEqual({ name: "codegraph", version: "1.0.0" });
  });
});

describe("answers when there is no usable graph", () => {
  it("says the graph is not built, with isError false, when the cache folder does not exist", async () => {
    const s = scenario();
    const d = start(s);
    await d.init();
    expect(await d.call("find_symbol", { name: "Shape" })).toEqual({
      text: NOT_BUILT,
      isError: false,
    });
    expect(await d.close()).toBe(0);
  });

  it("says not built when the only graph is at a commit on another branch, not in HEAD's history", async () => {
    const s = scenario();
    const other = remoteOnlyCommit(s.root, "packages/a/src/other.ts", "export const other = 1;\n");
    graphAt(s, other);
    const d = start(s);
    await d.init();
    expect(await d.call("references", { name: "Shape" })).toEqual({
      text: NOT_BUILT,
      isError: false,
    });
  });

  it("ignores a graph named for a commit that is not in the repository at all", async () => {
    const s = scenario();
    graphAt(s, "c".repeat(40));
    const d = start(s);
    expect((await d.call("callers", { name: "run" })).text).toBe(NOT_BUILT);
  });

  it("says no git repository, with isError true, outside a repository", async () => {
    const s = scenario();
    const nogit = tempDir("cg-nogit-");
    const cwd = tempDir("cg-cwd-");
    const d = start(s, { project: nogit, cwd });
    await d.init();
    expect(await d.call("find_symbol", { name: "x" })).toEqual({
      text: `Code graph unavailable: no git repository at ${nogit}.`,
      isError: true,
    });
    // Nothing is written anywhere: no cache folder, and no calls.log in the cwd or the project folder.
    expect(readdirSync(s.xdg)).toEqual([]);
    expect(readdirSync(cwd)).toEqual([]);
    expect(readdirSync(nogit)).toEqual([]);
  });

  it("uses the working folder when CLAUDE_PROJECT_DIR is not set", async () => {
    const s = scenario();
    graphAt(s, s.head);
    const d = start(s, { project: null, cwd: s.root });
    expect((await d.call("find_symbol", { name: "makeSquare" })).text.split("\n")[0]).toBe(
      clean(s.head),
    );
  });

  it("reads the repo from the working folder when CLAUDE_PROJECT_DIR is empty", async () => {
    const s = scenario();
    graphAt(s, s.head);
    const d = start(s, { project: "", cwd: s.root });
    expect((await d.call("find_symbol", { name: "makeSquare" })).text.split("\n")[0]).toBe(
      clean(s.head),
    );
  });
});

describe("picking the graph", () => {
  it("uses the graph at an ancestor of HEAD and not the one on another branch, even when that one is newer", async () => {
    const s = scenario();
    const other = remoteOnlyCommit(s.root, "packages/a/src/other.ts", "export const other = 1;\n");
    graphAt(s, s.head, 1_700_000_000_000);
    graphAt(s, other, 1_750_000_000_000);
    const d = start(s);
    const r = await d.call("find_symbol", { name: "makeSquare" });
    expect(r.text.split("\n")[0]).toBe(clean(s.head));
  });

  it("uses the graph with fewer commits to HEAD even when the older graph's file is newer", async () => {
    const s = scenario();
    const c1 = commitFile(s.root, "packages/a/src/two.ts", "export const two = 2;\n", "two");
    const c2 = commitFile(s.root, "packages/a/src/three.ts", "export const three = 3;\n", "three");
    graphAt(s, s.head, 1_750_000_000_000);
    graphAt(s, c1, 1_700_000_000_000);
    const d = start(s);
    const first = (await d.call("find_symbol", { name: "makeSquare" })).text.split("\n")[0];
    expect(first).toBe(changed(c1, 1, "packages/a/src/three.ts"));
    expect(first).not.toContain(s.head.slice(0, 12));
    expect(c2).toBe(git(s.root, "rev-parse", "HEAD"));
  });

  for (const [sideNewer, label] of [
    [true, "the newer file wins at equal distance: side branch parent newer"],
    [false, "the newer file wins at equal distance: main parent newer"],
  ] as const) {
    it(label, async () => {
      const s = scenario();
      git(s.root, "switch", "--quiet", "--create", "side");
      const side = commitFile(s.root, "packages/a/src/side.ts", "export const side = 1;\n", "side");
      git(s.root, "switch", "--quiet", "main");
      const mainParent = commitFile(
        s.root,
        "packages/a/src/mainline.ts",
        "export const m = 1;\n",
        "m",
      );
      git(s.root, "merge", "--quiet", "--no-ff", "-m", "merge", "side");
      expect(git(s.root, "rev-list", "--count", `${side}..HEAD`)).toBe("2");
      expect(git(s.root, "rev-list", "--count", `${mainParent}..HEAD`)).toBe("2");
      graphAt(s, side, sideNewer ? 1_750_000_000_000 : 1_700_000_000_000);
      graphAt(s, mainParent, sideNewer ? 1_700_000_000_000 : 1_750_000_000_000);
      const d = start(s);
      const first = (await d.call("find_symbol", { name: "makeSquare" })).text.split(
        "\n",
      )[0] as string;
      const winner = sideNewer ? side : mainParent;
      expect(first.startsWith(`Graph at commit ${winner.slice(0, 12)}.`)).toBe(true);
    });
  }
});

describe("the first line", () => {
  it("is the 'No files' text on a clean checkout at the graph's commit, then a line break, then the tool's own text", async () => {
    const s = scenario();
    graphAt(s, s.head);
    const d = start(s);
    await d.init();
    const r = await d.call("find_symbol", { name: "makeSquare" });
    expect(r.isError).toBe(false);
    expect(r.text).toBe(
      `Graph at commit ${s.head.slice(0, 12)}. No files under packages/ or apps/ differ from it in the main checkout. Edits in a developer's own worktree are not listed.\n1 declaration(s):\n- makeSquare (function, exported) at packages/a/src/shape.ts:3\n    export function makeSquare(side: number): Shape { return new Square(side); }`,
    );
  });

  it("is the same line followed by the pure tool's text for every one of the six tools", async () => {
    const s = scenario();
    graphAt(s, s.head);
    const d = start(s);
    const cases: [string, Record<string, unknown>][] = [
      ["find_symbol", { name: "Shape" }],
      ["references", { name: "makeSquare" }],
      ["callers", { name: "makeSquare", depth: 2 }],
      ["callees", { name: "run" }],
      ["implementations", { name: "Shape" }],
      ["file_imports", { file: "packages/a/src/index.ts" }],
    ];
    for (const [tool, args] of cases) {
      const r = await d.call(tool, args);
      expect(r.text).toBe(`${clean(s.head)}\n${smallAnswer(s.head, tool, args)}`);
    }
  });

  it("lists a later commit, an uncommitted edit and an untracked file, sorted, with their count", async () => {
    const s = scenario();
    graphAt(s, s.head);
    commitFile(s.root, "packages/b/src/use.ts", "export const changed = 1;\n", "later");
    writeFileSync(
      join(s.root, "packages/a/src/shape.ts"),
      "export interface Shape { area(): number; extra: 1 }\n",
    );
    mkdirSync(join(s.root, "apps/x/src"), { recursive: true });
    writeFileSync(join(s.root, "apps/x/src/new.ts"), "export const n = 1;\n");
    // Not listed: a file outside packages/ and apps/, and an ignored file under packages/.
    writeFileSync(join(s.root, "README.md"), "changed\n");
    mkdirSync(join(s.root, "packages/a/node_modules"), { recursive: true });
    writeFileSync(join(s.root, "packages/a/node_modules/ignored.ts"), "x\n");
    const d = start(s);
    const first = (await d.call("find_symbol", { name: "makeSquare" })).text.split("\n")[0];
    expect(first).toBe(
      changed(s.head, 3, "apps/x/src/new.ts, packages/a/src/shape.ts, packages/b/src/use.ts"),
    );
  });

  it("lists the first 20 of 23 untracked files and then 'and 3 more'", async () => {
    const s = scenario();
    graphAt(s, s.head);
    mkdirSync(join(s.root, "packages/n"), { recursive: true });
    const names: string[] = [];
    for (let i = 1; i <= 23; i++) {
      const name = `f${String(i).padStart(2, "0")}.ts`;
      names.push(`packages/n/${name}`);
      writeFileSync(join(s.root, "packages/n", name), "x\n");
    }
    const d = start(s);
    const first = (await d.call("find_symbol", { name: "makeSquare" })).text.split("\n")[0];
    expect(first).toBe(`${changed(s.head, 23, `${names.slice(0, 20).join(", ")} and 3 more`)}`);
    expect(first).not.toContain("f21.ts");
  });

  it("lists exactly 20 files without any 'and N more'", async () => {
    const s = scenario();
    graphAt(s, s.head);
    mkdirSync(join(s.root, "packages/n"), { recursive: true });
    const names: string[] = [];
    for (let i = 1; i <= 20; i++) {
      const name = `f${String(i).padStart(2, "0")}.ts`;
      names.push(`packages/n/${name}`);
      writeFileSync(join(s.root, "packages/n", name), "x\n");
    }
    const d = start(s);
    const first = (await d.call("find_symbol", { name: "makeSquare" })).text.split("\n")[0];
    expect(first).toBe(changed(s.head, 20, names.join(", ")));
  });

  it("does not list a changed README.md at the repository root", async () => {
    const s = scenario();
    graphAt(s, s.head);
    writeFileSync(join(s.root, "README.md"), "hello\n");
    writeFileSync(join(s.root, "package.json"), '{"name":"changed"}\n');
    const d = start(s);
    expect((await d.call("find_symbol", { name: "makeSquare" })).text.split("\n")[0]).toBe(
      clean(s.head),
    );
  });

  it("says the changed files could not be read when git cannot diff, and still answers", async () => {
    const s = scenario();
    graphAt(s, s.head);
    writeFileSync(join(s.root, ".git", "index"), "this is not an index\n");
    const d = start(s);
    const r = await d.call("find_symbol", { name: "makeSquare" });
    const lines = r.text.split("\n");
    expect(lines[0]).toBe(
      `Graph at commit ${s.head.slice(0, 12)}. The files changed since could not be read from the main checkout. ${NOTE}`,
    );
    expect(lines[1]).toBe("1 declaration(s):");
    expect(r.isError).toBe(false);
  });

  it("also leads an error answer from a tool that throws, and keeps isError true", async () => {
    const s = scenario();
    const g = smallGraph(s.head);
    g.refs.push([7, 99, 5, "call", 9, -1]);
    writeGraphFile(s.dir, s.head, g);
    const d = start(s);
    const r = await d.call("callers", { name: "makeSquare" });
    expect(r.isError).toBe(true);
    expect(r.text).toBe(
      `${clean(s.head)}\nError: Cannot read properties of undefined (reading 'localeCompare')`,
    );
  });

  it("does not keep 'not built' once HEAD moves onto the commit a graph was stored for (HEAD is part of the pick)", async () => {
    const s = scenario();
    const ahead = remoteOnlyCommit(s.root, "packages/a/src/ahead.ts", "export const ahead = 1;\n");
    graphAt(s, ahead);
    const d = start(s);
    expect((await d.call("find_symbol", { name: "makeSquare" })).text).toBe(NOT_BUILT);
    git(s.root, "merge", "--quiet", "--ff-only", ahead);
    const r = await d.call("find_symbol", { name: "makeSquare" });
    expect(r.text.split("\n")[0]).toBe(clean(ahead));
  });

  it("names both the old and the new path of a renamed file, since renames are not folded", async () => {
    const s = scenario();
    graphAt(s, s.head);
    git(s.root, "mv", "packages/b/src/use.ts", "packages/b/src/use2.ts");
    const d = start(s);
    const first = (await d.call("find_symbol", { name: "makeSquare" })).text.split("\n")[0];
    expect(first).toBe(changed(s.head, 2, "packages/b/src/use.ts, packages/b/src/use2.ts"));
  });

  it("names a file once when it is in both the diff and the untracked list", async () => {
    const s = scenario();
    graphAt(s, s.head);
    git(s.root, "rm", "--quiet", "--cached", "packages/a/src/shape.ts");
    writeFileSync(
      join(s.root, "packages/a/src/shape.ts"),
      "export interface Shape { area(): number; two: 2 }\n",
    );
    expect(git(s.root, "ls-files", "--others", "--exclude-standard", "--", "packages")).toBe(
      "packages/a/src/shape.ts",
    );
    const d = start(s);
    const first = (await d.call("find_symbol", { name: "makeSquare" })).text.split("\n")[0];
    expect(first).toBe(changed(s.head, 1, "packages/a/src/shape.ts"));
  });

  it("with a linked worktree as the project: lists only the main checkout's changes and says worktree edits are not listed", async () => {
    const s = scenario();
    graphAt(s, s.head);
    const wt = join(tempDir("cg-wt-"), "wt");
    git(s.root, "worktree", "add", "--quiet", wt, "-b", "dev-branch");
    writeFileSync(
      join(wt, "packages/a/src/shape.ts"),
      "export interface Shape { area(): number; w: 1 }\n",
    );
    writeFileSync(join(wt, "packages/a/src/only-in-worktree.ts"), "x\n");
    writeFileSync(join(s.root, "packages/b/src/use.ts"), "export const mainEdit = 1;\n");
    const d = start(s, { project: wt });
    const first = (await d.call("find_symbol", { name: "makeSquare" })).text.split(
      "\n",
    )[0] as string;
    expect(first).toBe(changed(s.head, 1, "packages/b/src/use.ts"));
    expect(first).not.toContain("only-in-worktree");
    expect(first).not.toContain("shape.ts");
    expect(first.endsWith(NOTE)).toBe(true);
  });

  it("with a linked worktree whose HEAD differs from main's: picks by main's HEAD and reads the changes from the main checkout", async () => {
    const s = scenario();
    const wt = join(tempDir("cg-wt-"), "wt");
    git(s.root, "worktree", "add", "--quiet", wt, "-b", "dev-branch");
    commitFile(wt, "packages/a/src/wt-only.ts", "export const w = 1;\n", "worktree commit");
    const c1 = commitFile(s.root, "packages/a/src/two.ts", "export const two = 2;\n", "main moved");
    writeFileSync(join(s.root, "packages/b/src/use.ts"), "export const mainEdit = 1;\n");
    // The graph exists only at main's new HEAD, which is not in the worktree branch's history.
    graphAt(s, c1);
    const d = start(s, { project: wt });
    const first = (await d.call("find_symbol", { name: "makeSquare" })).text.split("\n")[0];
    expect(first).toBe(changed(c1, 1, "packages/b/src/use.ts"));
  });

  it("with a linked worktree as the project: stops serving a graph once main's HEAD is reset back past it, with no new graph file", async () => {
    const s = scenario();
    const wt = join(tempDir("cg-wt-"), "wt");
    git(s.root, "worktree", "add", "--quiet", wt, "-b", "dev-branch");
    const c1 = commitFile(s.root, "packages/a/src/two.ts", "export const two = 2;\n", "main moved");
    graphAt(s, c1);
    const d = start(s, { project: wt });
    const before = (await d.call("find_symbol", { name: "makeSquare" })).text;
    expect(before.startsWith(`Graph at commit ${c1.slice(0, 12)}`)).toBe(true);
    git(s.root, "reset", "--hard", "--quiet", s.head);
    const after = (await d.call("find_symbol", { name: "makeSquare" })).text;
    expect(after.startsWith("Code graph not built yet")).toBe(true);
  });

  it("with a linked worktree as the project and a clean main checkout: says no files differ", async () => {
    const s = scenario();
    graphAt(s, s.head);
    const wt = join(tempDir("cg-wt-"), "wt");
    git(s.root, "worktree", "add", "--quiet", wt, "-b", "dev-branch");
    writeFileSync(
      join(wt, "packages/a/src/shape.ts"),
      "export interface Shape { area(): number; w: 1 }\n",
    );
    const d = start(s, { project: wt });
    expect((await d.call("find_symbol", { name: "makeSquare" })).text.split("\n")[0]).toBe(
      clean(s.head),
    );
  });
});

describe("picking up a newer graph without restarting", () => {
  it("names a closer graph on the next answer, then a graph for a new commit, in one server process", async () => {
    const s = scenario();
    const c1 = commitFile(s.root, "packages/a/src/two.ts", "export const two = 2;\n", "two");
    graphAt(s, s.head);
    const d = start(s);
    const pid = d.child.pid;
    await d.init();
    const a = await d.call("find_symbol", { name: "makeSquare" });
    expect(a.text.split("\n")[0]).toBe(changed(s.head, 1, "packages/a/src/two.ts"));

    graphAt(s, c1);
    const b = await d.call("find_symbol", { name: "makeSquare" });
    expect(b.text.split("\n")[0]).toBe(clean(c1));

    const c2 = commitFile(s.root, "packages/a/src/three.ts", "export const three = 3;\n", "three");
    const c = await d.call("find_symbol", { name: "makeSquare" });
    expect(c.text.split("\n")[0]).toBe(changed(c1, 1, "packages/a/src/three.ts"));

    graphAt(s, c2);
    const e = await d.call("find_symbol", { name: "makeSquare" });
    expect(e.text.split("\n")[0]).toBe(clean(c2));
    expect(d.child.pid).toBe(pid);
    expect(d.child.exitCode).toBeNull();
  });

  it("goes from 'not built' to an answer when the first graph appears", async () => {
    const s = scenario();
    const d = start(s);
    expect((await d.call("find_symbol", { name: "makeSquare" })).text).toBe(NOT_BUILT);
    graphAt(s, s.head);
    expect((await d.call("find_symbol", { name: "makeSquare" })).text.split("\n")[0]).toBe(
      clean(s.head),
    );
  });

  it("reloads a graph file that is replaced under the same name", async () => {
    const s = scenario();
    graphAt(s, s.head, 1_700_000_000_000);
    const d = start(s);
    expect((await d.call("find_symbol", { name: "makeSquare" })).text).toContain(
      "1 declaration(s):",
    );
    const g = smallGraph(s.head);
    g.symbols = g.symbols.filter((x) => x.name !== "makeSquare");
    writeGraphFile(s.dir, s.head, g, 1_750_000_000_000);
    expect((await d.call("find_symbol", { name: "makeSquare" })).text).toContain(
      "No symbol matching makeSquare.",
    );
  });
});

describe("an unreadable graph", () => {
  it("answers 'could not be read' with isError true, then answers normally once the file is fixed", async () => {
    const s = scenario();
    const good = JSON.stringify(smallGraph(s.head));
    const path = join(s.dir, `${s.head}.json`);
    mkdirSync(s.dir, { recursive: true });
    writeFileSync(path, good.slice(0, 200));
    const d = start(s);
    await d.init();
    const bad = await d.call("find_symbol", { name: "makeSquare" });
    expect(bad.isError).toBe(true);
    expect(
      bad.text.startsWith(`Code graph at commit ${s.head.slice(0, 12)} could not be read: `),
    ).toBe(true);
    expect(bad.text).not.toContain("Graph at commit " + s.head.slice(0, 12) + ". ");
    // Tried again on the next call, still bad.
    expect((await d.call("find_symbol", { name: "makeSquare" })).isError).toBe(true);
    writeFileSync(path, good);
    const fixed = await d.call("find_symbol", { name: "makeSquare" });
    expect(fixed.isError).toBe(false);
    expect(fixed.text.split("\n")[0]).toBe(clean(s.head));
  });

  it("treats valid JSON of the wrong shape as unreadable too", async () => {
    const s = scenario();
    mkdirSync(s.dir, { recursive: true });
    writeFileSync(join(s.dir, `${s.head}.json`), '{"meta":{}}');
    const d = start(s);
    const r = await d.call("find_symbol", { name: "makeSquare" });
    expect(r.isError).toBe(true);
    expect(r.text.startsWith("Code graph at commit ")).toBe(true);
    expect(r.text).toContain(" could not be read: ");
  });
});

describe("an unknown tool", () => {
  it("answers 'Unknown tool nope' with isError true and no first line, and logs it by name", async () => {
    const s = scenario();
    graphAt(s, s.head);
    const d = start(s);
    expect(await d.call("nope", {})).toEqual({ text: "Unknown tool nope", isError: true });
    const lines = readFileSync(join(s.dir, "calls.log"), "utf8").split("\n").filter(Boolean);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\S+ nope \d+ -$/);
  });

  it("logs a name with other characters as 'unknown'", async () => {
    const s = scenario();
    const d = start(s);
    for (const name of ["No Pe!", "../../x", "UPPER", "a".repeat(41), "bad-name", ""]) {
      expect((await d.call(name, {})).isError).toBe(true);
    }
    const r = await d.rpc("tools/call", { arguments: {} });
    expect(r.result?.content?.[0]?.text).toBe("Unknown tool undefined");
    const lines = readFileSync(join(s.dir, "calls.log"), "utf8").split("\n").filter(Boolean);
    expect(lines).toHaveLength(7);
    for (const line of lines) expect(line).toMatch(/^\S+ unknown \d+ -$/);
  });
});

describe("calls.log", () => {
  it("gets exactly one well-formed line per tools/call and none for other methods", async () => {
    const s = scenario();
    graphAt(s, s.head);
    const d = start(s);
    const t0 = Date.now();
    await d.init();
    await d.rpc("tools/list", {});
    await d.rpc("ping");
    expect(existsSync(join(s.dir, "calls.log"))).toBe(false);
    await d.call("find_symbol", { name: "Shape" });
    await d.call("references", { name: "Shape" });
    await d.call("nope", {});
    const text = readFileSync(join(s.dir, "calls.log"), "utf8");
    expect(text.endsWith("\n")).toBe(true);
    const lines = text.split("\n").filter(Boolean);
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line).toMatch(CALLS_LINE);
    expect(lines.map((l) => l.split(" ")[1])).toEqual(["find_symbol", "references", "nope"]);
    expect(lines.map((l) => l.split(" ")[3])).toEqual([
      s.head.slice(0, 12),
      s.head.slice(0, 12),
      "-",
    ]);
    const stamp = Date.parse(`${(lines[0] as string).split(" ")[0]}`);
    expect(stamp).toBeGreaterThanOrEqual(t0 - 1500);
    expect(stamp).toBeLessThanOrEqual(Date.now() + 1500);
  });

  it("writes the time in UTC whatever the server's time zone is", async () => {
    const s = scenario();
    const d = start(s, { extra: { TZ: "Pacific/Auckland" } });
    const t0 = Date.now();
    await d.call("find_symbol", { name: "Shape" });
    const stamp = Date.parse(
      readFileSync(join(s.dir, "calls.log"), "utf8").split(" ")[0] as string,
    );
    expect(Math.abs(stamp - t0)).toBeLessThan(15_000);
  });

  it("logs '-' for a not-built answer and for an unreadable graph, and the sha for a good one", async () => {
    const s = scenario();
    const d = start(s);
    await d.call("find_symbol", { name: "Shape" });
    const path = join(s.dir, `${s.head}.json`);
    writeFileSync(path, "{");
    await d.call("callers", { name: "Shape" });
    writeFileSync(path, JSON.stringify(smallGraph(s.head)));
    await d.call("callees", { name: "run" });
    const lines = readFileSync(join(s.dir, "calls.log"), "utf8").split("\n").filter(Boolean);
    expect(lines.map((l) => l.split(" ")[3])).toEqual(["-", "-", s.head.slice(0, 12)]);
    expect(lines.map((l) => l.split(" ")[1])).toEqual(["find_symbol", "callers", "callees"]);
  });

  it("keeps answering when the log cannot be written: a folder sits where calls.log should be", async () => {
    const s = scenario();
    mkdirSync(s.dir, { recursive: true });
    mkdirSync(join(s.dir, "calls.log"));
    graphAt(s, s.head);
    const d = start(s);
    const r = await d.call("find_symbol", { name: "makeSquare" });
    expect(r.text.split("\n")[0]).toBe(clean(s.head));
    expect(lstatSync(join(s.dir, "calls.log")).isDirectory()).toBe(true);
  });
  it("still answers and keeps running when the cache folder cannot be created: a plain file sits where it should be", async () => {
    const s = scenario();
    mkdirSync(s.xdg, { recursive: true });
    writeFileSync(join(s.xdg, "codegraph"), "not a folder\n");
    const d = start(s);
    await d.init();
    expect(await d.call("find_symbol", { name: "makeSquare" })).toEqual({
      text: NOT_BUILT,
      isError: false,
    });
    expect((await d.rpc("ping")).result).toEqual({});
    expect(readFileSync(join(s.xdg, "codegraph"), "utf8")).toBe("not a folder\n");
    expect(await d.close()).toBe(0);
  });
});

describe("stdout carries JSON-RPC only", () => {
  it("writes only lines that parse as JSON objects with jsonrpc 2.0, through every kind of call and error", async () => {
    const s = scenario();
    graphAt(s, s.head);
    const d = start(s);
    await d.init();
    await d.rpc("tools/list", {});
    d.child.stdin?.write("garbage\n");
    await d.next();
    await d.rpc("nope/method");
    await d.call("find_symbol", { name: "Shape" });
    await d.call("nope");
    await d.call("file_imports", { file: "nope.ts" });
    expect(await d.close()).toBe(0);
    expect(d.stdoutLines.length).toBeGreaterThanOrEqual(7);
    for (const line of d.stdoutLines) {
      const m = JSON.parse(line) as { jsonrpc?: string };
      expect(m.jsonrpc).toBe("2.0");
    }
    expect(d.stderr).toBe("");
  });
});

// ---------------------------------------------------------------------------------------
// Owner check 1: the server writes nothing except its call log.
// ---------------------------------------------------------------------------------------

function walk(root: string, out: Map<string, string>): void {
  const st = lstatSync(root);
  if (st.isSymbolicLink()) out.set(root, `link ${readlinkSync(root)}`);
  else if (st.isDirectory()) {
    out.set(root, "dir");
    for (const name of readdirSync(root).sort()) walk(join(root, name), out);
  } else {
    const hash = createHash("sha256").update(readFileSync(root)).digest("hex");
    out.set(root, `file ${st.size} ${st.mtimeMs} ${hash}`);
  }
}

/** path to "size mtime sha256" for every file, link and folder under the roots. */
function snapshot(roots: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of roots) if (existsSync(r)) walk(r, out);
  return out;
}

function diff(before: Map<string, string>, after: Map<string, string>) {
  const added = [...after.keys()].filter((k) => !before.has(k)).sort();
  const removed = [...before.keys()].filter((k) => !after.has(k)).sort();
  const changedPaths = [...after.keys()]
    .filter((k) => before.has(k) && before.get(k) !== after.get(k))
    .sort();
  return { added, removed, changed: changedPaths };
}

/** Make the fixture dirty and give a tracked file a new mtime, so a plain `git diff` would rewrite the index. */
function dirty(s: Scenario): void {
  writeFileSync(
    join(s.root, "packages/a/src/shape.ts"),
    "export interface Shape { area(): number; z: 1 }\n",
  );
  mkdirSync(join(s.root, "apps/x/src"), { recursive: true });
  writeFileSync(join(s.root, "apps/x/src/new.ts"), "x\n");
  const when = new Date("2020-01-02T03:04:05Z");
  utimesSync(join(s.root, "packages/b/src/use.ts"), when, when);
}

describe("owner check: the server writes nothing but calls.log", () => {
  it("changes no file under the repository, .git included, nor under the cache root, except adding calls.log", async () => {
    const s = scenario();
    graphAt(s, s.head, 1_700_000_000_000);
    dirty(s);
    const d = start(s);
    const roots = [s.root, s.xdg, d.cwd, d.home];
    const before = snapshot(roots);
    await d.init();
    await d.rpc("tools/list", {});
    await d.call("find_symbol", { name: "Shape" });
    await d.call("references", { name: "makeSquare" });
    await d.call("callers", { name: "makeSquare", depth: 3 });
    await d.call("callees", { name: "run" });
    await d.call("implementations", { name: "Shape" });
    await d.call("file_imports", { file: "packages/a/src/index.ts" });
    await d.call("nope", {});
    expect(await d.close()).toBe(0);
    const after = snapshot(roots);
    expect(diff(before, after)).toEqual({
      added: [join(s.dir, "calls.log")],
      removed: [],
      changed: [],
    });
    expect(readFileSync(join(s.dir, "calls.log"), "utf8").split("\n").filter(Boolean)).toHaveLength(
      7,
    );
  });

  it("with no graph, a not-built answer and an unknown tool add only the cache folders and calls.log", async () => {
    const s = scenario();
    dirty(s);
    const d = start(s);
    const roots = [s.root, s.xdg, d.cwd, d.home];
    const before = snapshot(roots);
    await d.init();
    expect((await d.call("find_symbol", { name: "Shape" })).text).toBe(NOT_BUILT);
    await d.call("nope", {});
    expect(await d.close()).toBe(0);
    const after = snapshot(roots);
    const root = cacheRoot({ XDG_CACHE_HOME: s.xdg });
    expect(diff(before, after)).toEqual({
      added: [root, s.dir, join(s.dir, "calls.log")].sort(),
      removed: [],
      changed: [],
    });
  });

  it("leaves the git index byte for byte alone even when a tracked file only has a new mtime (positive control: plain git rewrites it)", async () => {
    const s = scenario();
    graphAt(s, s.head);
    dirty(s);
    const index = join(s.root, ".git", "index");
    const bytes = readFileSync(index);
    const d = start(s);
    await d.call("find_symbol", { name: "Shape" });
    expect(readFileSync(index).equals(bytes)).toBe(true);
    // Control: a plain `git status` rewrites the index for the same working tree.
    git(s.root, "status", "--porcelain");
    expect(readFileSync(index).equals(bytes)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------
// Owner check 2: tool input never reaches a shell.
// ---------------------------------------------------------------------------------------

function findNamed(root: string, name: string, found: string[] = []): string[] {
  for (const e of readdirSync(root, { withFileTypes: true })) {
    const p = join(root, e.name);
    if (e.name === name) found.push(p);
    if (e.isDirectory() && !e.isSymbolicLink()) findNamed(p, name, found);
  }
  return found;
}

const SHELL_PAYLOADS = ["$(touch M)", "`touch M`", "; touch M", "| touch M", "&& touch M"];
// Input that git would take as an option, or as a path to write: reaching git it would create M.
const OPTION_PAYLOADS = [
  "--output=M",
  "-oM",
  "--output=../M",
  "--upload-pack=touch M",
  "HEAD --output=M",
  "-c core.pager=touch M",
];
const PAYLOADS = [...SHELL_PAYLOADS, "../../etc/passwd", ...OPTION_PAYLOADS];

describe("owner check: tool input never reaches a shell", () => {
  it("control: the payloads do create the marker when they are given to a shell", () => {
    for (const p of SHELL_PAYLOADS) {
      const cwd = tempDir("cg-control-");
      execSync(`echo ${p}`, { cwd, stdio: "ignore" });
      expect(existsSync(join(cwd, "M"))).toBe(true);
    }
  });

  it("creates no marker M in the repository, cache, cwd or HOME and answers each payload with the tool's normal not-found text", async () => {
    const s = scenario();
    graphAt(s, s.head);
    mkdirSync(s.dir, { recursive: true });
    writeFileSync(join(s.dir, "$(touch M).json"), "{}");
    writeFileSync(join(s.dir, "`touch M`.json"), "{}");
    const d = start(s);
    const cwd = d.cwd;
    await d.init();
    for (const p of PAYLOADS) {
      const body = async (tool: string, args: Record<string, unknown>) =>
        (await d.call(tool, args)).text.split("\n").slice(1).join("\n");
      expect(await body("find_symbol", { name: p })).toBe(`No symbol matching ${p}.`);
      expect(await body("references", { name: p })).toBe(`No symbol named ${p}.`);
      expect(await body("callers", { name: p, depth: p })).toBe(`No symbol named ${p}.`);
      expect(await body("callees", { name: p })).toBe(`No symbol named ${p}.`);
      expect(await body("implementations", { name: p })).toBe(`No symbol named ${p}.`);
      expect(await body("file_imports", { file: p })).toBe(`No file ${p} in packages/ or apps/.`);
      expect(
        (await body("references", { name: "makeSquare", file: p })).startsWith(
          `No declaration of makeSquare in ${p}. Declarations:\n  makeSquare (function, exported)`,
        ),
      ).toBe(true);
      expect((await d.call(p, { name: p })).text).toBe(`Unknown tool ${p}`);
    }
    expect(await d.close()).toBe(0);
    for (const root of [s.root, s.xdg, cwd, d.home]) expect(findNamed(root, "M")).toEqual([]);
    expect(existsSync(join(cwd, "M"))).toBe(false);
    expect(existsSync(join(s.root, "M"))).toBe(false);
  }, 60_000);

  it("also creates no marker when no graph is stored and the answer is 'not built'", async () => {
    const s = scenario();
    const d = start(s);
    const cwd = d.cwd;
    for (const p of PAYLOADS)
      expect((await d.call("find_symbol", { name: p })).text).toBe(NOT_BUILT);
    await d.close();
    for (const root of [s.root, s.xdg, cwd, d.home]) expect(findNamed(root, "M")).toEqual([]);
  });

  it("does not take a graph from a file whose name is a shell command", async () => {
    const s = scenario();
    mkdirSync(s.dir, { recursive: true });
    writeFileSync(join(s.dir, "$(touch M).json"), JSON.stringify(smallGraph(s.head)));
    const d = start(s);
    expect((await d.call("find_symbol", { name: "makeSquare" })).text).toBe(NOT_BUILT);
    expect(findNamed(s.xdg, "M")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------
// Static guard on the sources.
// ---------------------------------------------------------------------------------------

const readSrc = (name: string) => readFileSync(join(SRC_DIR, name), "utf8");

/** The module names a source file imports (static imports, re-exports and side-effect imports). */
function importedModules(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/^\s*(?:import|export)\b[^;'"]*?\bfrom\s*["']([^"']+)["']/gm))
    out.push(m[1] as string);
  for (const m of text.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) out.push(m[1] as string);
  return out;
}

/** Import statements that are not `import type`. */
function valueImports(text: string): string[] {
  return [...text.matchAll(/^\s*import\b(?!\s+type\b)[^;]*;/gm)].map((m) => m[0].trim());
}

const SHELL_TOKENS = /\bexec\(|execSync|\bspawn|shell:|child_process/;
const FS_WRITES =
  /\b(?:writeFile\w*|writeSync|rm|rmSync|rmdir\w*|unlink\w*|rename\w*|open|openSync|copyFile\w*|cp|cpSync|symlink\w*|link\w*|truncate\w*|createWriteStream|chmod\w*|chown\w*|utimes\w*)\(/g;
// Ways to reach a module with no import line, and the safe process starter itself.
const BYPASS = /getBuiltinModule|process\.binding|dlopen|\bexecFile/;
const DYNAMIC_LOAD = /\bimport\(|\brequire\(/;

function serverViolations(text: string): string[] {
  const bad: string[] = [];
  const allowed = new Set(["node:fs", "node:path", "node:readline", "./common.ts", "./tools.ts"]);
  for (const m of importedModules(text)) if (!allowed.has(m)) bad.push(`import ${m}`);
  if (SHELL_TOKENS.test(text)) bad.push("shell token");
  if (DYNAMIC_LOAD.test(text)) bad.push("dynamic load");
  if (BYPASS.test(text)) bad.push("module bypass");
  const fsImports = [...text.matchAll(/\bimport\b[^;]*?\bfrom\s*["']node:fs["']/g)].map(
    (m) => m[0],
  );
  if (fsImports.length !== 1) bad.push(`node:fs import statements: ${fsImports.length}`);
  const names = (fsImports[0]?.match(/^import\s*\{([^}]*)\}\s*from/)?.[1] ?? "")
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean)
    .sort();
  if (names.join(",") !== "appendFileSync,mkdirSync,readFileSync")
    bad.push(`fs import ${names.join(",")}`);
  const appends = text.match(/\bappendFileSync\(/g)?.length ?? 0;
  const mkdirs = text.match(/\bmkdirSync\(/g)?.length ?? 0;
  if (appends !== 1) bad.push(`appendFileSync call sites: ${appends}`);
  if (mkdirs !== 1) bad.push(`mkdirSync call sites: ${mkdirs}`);
  for (const m of text.match(FS_WRITES) ?? []) bad.push(`fs write ${m}`);
  return bad;
}

function toolsViolations(text: string): string[] {
  const bad: string[] = [];
  for (const imp of valueImports(text)) bad.push(`non-type import ${imp}`);
  for (const m of importedModules(text)) if (m.startsWith("node:")) bad.push(`node import ${m}`);
  if (/\bnode:/.test(text)) bad.push("node: text");
  if (SHELL_TOKENS.test(text)) bad.push("shell token");
  if (DYNAMIC_LOAD.test(text)) bad.push("dynamic load");
  if (BYPASS.test(text)) bad.push("module bypass");
  if (
    /\b\w*(?:readFile|writeFile|readdir|appendFile|mkdir|unlink|rename|stat|open|rm)\w*Sync\b|\bfs\./.test(
      text,
    )
  ) {
    bad.push("fs call");
  }
  return bad;
}

function commonViolations(text: string): string[] {
  const bad: string[] = [];
  const without = text.replace('import { execFileSync } from "node:child_process";\n', "");
  if (without === text) bad.push("execFileSync import missing");
  if (SHELL_TOKENS.test(without)) bad.push("shell token");
  return bad;
}

describe("static guard on the server, tools and common sources", () => {
  it("server.ts imports only node:fs, node:path, node:readline, ./common.ts and ./tools.ts, and has one append and one mkdir", () => {
    expect(serverViolations(readSrc("server.ts"))).toEqual([]);
    const imported = importedModules(readSrc("server.ts"));
    for (const m of ["./common.ts", "./tools.ts", "node:fs", "node:readline"])
      expect(imported).toContain(m);
  });

  it("tools.ts has no value import, no node: import and no fs call", () => {
    expect(toolsViolations(readSrc("tools.ts"))).toEqual([]);
    expect(importedModules(readSrc("tools.ts"))).toEqual(["./common.ts"]);
  });

  it("common.ts has no shell token besides its execFileSync import", () => {
    expect(commonViolations(readSrc("common.ts"))).toEqual([]);
  });

  it("flags known-bad input (positive controls)", () => {
    const server = readSrc("server.ts");
    expect(serverViolations(`${server}\nimport { execSync } from "node:child_process";`)).toEqual(
      expect.arrayContaining(["import node:child_process", "shell token"]),
    );
    expect(serverViolations(`${server}\nconst x = { shell: true };`)).toContain("shell token");
    expect(serverViolations(`${server}\nwriteFileSync("a", "b");`)).toContain(
      "fs write writeFileSync(",
    );
    expect(serverViolations(`${server}\nrmSync("a");`)).toContain("fs write rmSync(");
    expect(serverViolations(`${server}\nopenSync("a");`)).toContain("fs write openSync(");
    expect(serverViolations(`${server}\nappendFileSync("a", "b");`)).toContain(
      "appendFileSync call sites: 2",
    );
    expect(serverViolations(`${server}\nmkdirSync("a");`)).toContain("mkdirSync call sites: 2");
    expect(
      serverViolations(server.replace("appendFileSync(callsLogPath", "noop(callsLogPath")),
    ).toContain("appendFileSync call sites: 0");
    expect(
      serverViolations(
        `${server}\nexport const zz = (n: string) => process.getBuiltinModule("node:child_" + "process").execFileSync("sh", ["-c", n]);`,
      ),
    ).toContain("module bypass");
    expect(
      serverViolations(
        `${server}\nprocess.getBuiltinModule("node:fs").appendFile("x", "y", () => {});`,
      ),
    ).toContain("module bypass");
    expect(
      serverViolations(
        server.replace(
          "{ appendFileSync, mkdirSync, readFileSync }",
          "{ appendFile, appendFileSync, mkdirSync, readFileSync }",
        ),
      ),
    ).toContain("fs import appendFile,appendFileSync,mkdirSync,readFileSync");
    expect(serverViolations(`${server}\nimport { writeFileSync as wf } from "node:fs";`)).toContain(
      "node:fs import statements: 2",
    );
    expect(serverViolations(`${server}\nimport * as nfs from "node:fs";`)).toContain(
      "node:fs import statements: 2",
    );
    expect(
      serverViolations(
        server.replace(/import \{[^}]*\} from "node:fs";/, 'import * as nfs from "node:fs";'),
      ),
    ).toContain("fs import ");
    expect(serverViolations(`${server}\nawait import("node:os");`)).toContain("dynamic load");
    expect(serverViolations(`${server}\nimport { homedir } from "node:os";`)).toContain(
      "import node:os",
    );
    const tools = readSrc("tools.ts");
    expect(toolsViolations(`import { join } from "node:path";\n${tools}`)).toEqual(
      expect.arrayContaining([
        'non-type import import { join } from "node:path";',
        "node import node:path",
      ]),
    );
    expect(toolsViolations(`${tools}\nreadFileSync("x");`)).toContain("fs call");
    expect(toolsViolations(`${tools}\nconst c = child_process;`)).toContain("shell token");
    expect(commonViolations(`${readSrc("common.ts")}\nexec("ls");`)).toContain("shell token");
    expect(
      commonViolations(readSrc("common.ts").replace("node:child_process", "node:os")),
    ).toContain("execFileSync import missing");
  });

  it("names every source file it guards in the folder (the test reads the real files, not copies)", () => {
    expect(["common.ts", "server.ts", "tools.ts"].every((f) => existsSync(join(SRC_DIR, f)))).toBe(
      true,
    );
    expect(basename(SERVER)).toBe("server.ts");
  });
});
