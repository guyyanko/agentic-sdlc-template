// Shared, read-only helpers for the code graph: repo discovery, git, cache paths, graph types,
// the lock reader and the log formats. This file never writes to disk (store.ts does).
// Run with Node 24; it imports only node: built-ins.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";

export const SHA_RE = /^[0-9a-f]{40}$/;
export const GRAPH_FILE_RE = /^[0-9a-f]{40}\.json$/;

// ---------- graph shape (the eval's graph.json) ----------

export type GraphMeta = {
  ref: string;
  typescript: string;
  built: string;
  files: number;
  symbols: number;
  refs: number;
  impls: number;
  imports: number;
  unresolvedExternal: number;
  unresolvedInternal: string[];
  limit: number | null;
  seconds: number;
};

export type GraphSymbol = {
  id: number;
  name: string;
  kind: string;
  container: string | null;
  file: number;
  line: number;
  exported: boolean;
  test: boolean;
  sig: string;
  error?: string;
  implError?: string;
};

/** [symbol id, file index, line, kind, enclosing symbol id or -1, via symbol id or -1] */
export type GraphRef = [number, number, number, string, number, number];
/** [symbol id, file index, line, implementing symbol id or -1, kind text] */
export type GraphImpl = [number, number, number, number, string];
/** [from file index, to file index, "import" | "export"] */
export type GraphImport = [number, number, string];

export type Graph = {
  meta: GraphMeta;
  files: string[];
  symbols: GraphSymbol[];
  refs: GraphRef[];
  impls: GraphImpl[];
  imports: GraphImport[];
};

export type RepoInfo = { top: string; commonDir: string; mainRoot: string };
export type LockHolder = {
  pid: number | null;
  sha: string | null;
  time: string | null;
  mtimeMs: number;
};
export type GraphEntry = { sha: string; path: string; mtimeMs: number };

// ---------- git (C2): the only way any code graph file runs git ----------

const STRIPPED_GIT_VARS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
];

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of STRIPPED_GIT_VARS) delete env[name];
  // Stops `git diff` and `git status` from rewriting .git/index.
  env.GIT_OPTIONAL_LOCKS = "0";
  return env;
}

// GIT_OPTIONAL_LOCKS=0 stops `git status` from refreshing the index, but `git diff` ignores it
// (observed on git 2.51) and rewrites .git/index, taking index.lock, whenever a file's stat data
// changed. diff.autoRefreshIndex=false stops that. A file touched without a content change is
// then listed by `git diff --name-only`: an extra name, never a missing one.
const withConfig = (args: string[]): string[] => ["-c", "diff.autoRefreshIndex=false", ...args];

const MAX_BUFFER = 256 * 1024 * 1024;

/** Stdout of a git command; throws on a non-zero exit. Arguments are fixed strings or 40-hex shas. */
export function git(cwd: string, args: string[]): string {
  return execFileSync("git", withConfig(args), {
    cwd,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
    env: gitEnv(),
  });
}

export function gitBuffer(cwd: string, args: string[]): Buffer {
  return execFileSync("git", withConfig(args), {
    cwd,
    maxBuffer: MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
    env: gitEnv(),
  });
}

/** Exit code of a git command, output discarded. 127 when git could not be started. */
export function gitExitCode(cwd: string, args: string[]): number {
  try {
    execFileSync("git", withConfig(args), { cwd, stdio: "ignore", env: gitEnv() });
    return 0;
  } catch (e) {
    const status = (e as { status?: number | null }).status;
    return typeof status === "number" ? status : 127;
  }
}

// ---------- repo (C1) ----------

/** The repo a command runs in. Throws outside git, or when the common dir is not named `.git`. */
export function repoInfo(cwd: string): RepoInfo {
  const top = realpathSync(git(cwd, ["rev-parse", "--show-toplevel"]).trim());
  const commonDir = realpathSync(
    git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim(),
  );
  if (basename(commonDir) !== ".git") {
    throw new Error(`the git common dir is not a .git folder: ${commonDir}`);
  }
  return { top, commonDir, mainRoot: dirname(commonDir) };
}

/** A 40-hex commit sha, or null when `rev` is empty, starts with "-", or is no commit. */
export function resolveRev(cwd: string, rev: string): string | null {
  if (rev === "" || rev.startsWith("-")) return null;
  try {
    const out = git(cwd, [
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      `${rev}^{commit}`,
    ]).trim();
    return SHA_RE.test(out) ? out : null;
  } catch {
    return null;
  }
}

// ---------- cache folder (C3) ----------

export function cacheRoot(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CACHE_HOME;
  if (xdg && isAbsolute(xdg)) return join(xdg, "codegraph");
  return join(homedir(), ".cache", "codegraph");
}

export function cacheKey(commonDir: string): string {
  return createHash("sha256").update(realpathSync(commonDir)).digest("hex").slice(0, 16);
}

export function cacheDir(commonDir: string, env?: NodeJS.ProcessEnv): string {
  return join(cacheRoot(env), cacheKey(commonDir));
}

export const graphPath = (dir: string, sha: string): string => join(dir, `${sha}.json`);
export const lockPath = (dir: string): string => join(dir, "build.lock");
export const buildLogPath = (dir: string): string => join(dir, "build.log");
export const callsLogPath = (dir: string): string => join(dir, "calls.log");

/** Stored graphs, newest file time first, ties by sha ascending. A missing folder gives []. */
export function listGraphs(dir: string): GraphEntry[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: GraphEntry[] = [];
  for (const name of names) {
    if (!GRAPH_FILE_RE.test(name)) continue;
    const path = join(dir, name);
    try {
      out.push({ sha: name.slice(0, 40), path, mtimeMs: statSync(path).mtimeMs });
    } catch {
      // removed while listing
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.sha < b.sha ? -1 : a.sha > b.sha ? 1 : 0));
}

// ---------- lockfile (C5) ----------

/** True when the lockfile at `sha` is byte-equal to the one pnpm installed in the main checkout. */
export function installedLockfileMatches(info: RepoInfo, sha: string): boolean {
  if (!SHA_RE.test(sha)) return false;
  try {
    const committed = gitBuffer(info.top, ["show", `${sha}:pnpm-lock.yaml`]);
    const installed = readFileSync(join(info.mainRoot, "node_modules", ".pnpm", "lock.yaml"));
    return committed.equals(installed);
  } catch {
    return false;
  }
}

/** False when `sha` holds no TypeScript under packages/ or apps/, so there is nothing to graph. */
export function hasSources(info: RepoInfo, sha: string): boolean {
  const names = gitBuffer(info.top, ["ls-tree", "-r", "--name-only", sha, "--", "packages", "apps"])
    .toString("utf8")
    .split("\n");
  return names.some((n) => /\.tsx?$/.test(n) && !n.endsWith(".d.ts"));
}

export const NO_SOURCES = "no TypeScript under packages/ or apps/ yet";

// ---------- lock reader (C6) ----------

const LOCK_RE = /^(\d+) ([0-9a-f]{40}) (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)\n$/;

/** null when there is no lock file. Unparsable text gives null pid, sha and time. */
export function readLock(dir: string): LockHolder | null {
  const path = lockPath(dir);
  let text: string;
  let mtimeMs: number;
  try {
    text = readFileSync(path, "utf8");
    mtimeMs = statSync(path).mtimeMs;
  } catch {
    return null;
  }
  const m = text.match(LOCK_RE);
  const pid = m ? Number(m[1]) : 0;
  if (!m || !Number.isSafeInteger(pid) || pid < 2) {
    return { pid: null, sha: null, time: null, mtimeMs };
  }
  return { pid, sha: m[2] as string, time: m[3] as string, mtimeMs };
}

/** True when the process exists (even one we may not signal). */
export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

// ---------- formatting (C8, C12) ----------

/** `2026-11-29T07:44:55Z`: the UTC second, no fraction. */
export function utcSecond(date: Date = new Date()): string {
  return `${date.toISOString().slice(0, 19)}Z`;
}

/** The first 12 hex characters of a sha. */
export function short(sha: string): string {
  return sha.slice(0, 12);
}

/** `RESULT codegraph/<12 hex or -> <STATE>[ <detail>]`, with no line break. */
export function resultLine(sha: string | null, state: string, detail?: string): string {
  const id = sha === null ? "-" : short(sha);
  return `RESULT codegraph/${id} ${state}${detail === undefined || detail === "" ? "" : ` ${detail}`}`;
}

const TOOL_RE = /^[a-z_]{1,40}$/;

/** One calls.log line, including its line break. */
export function callsLine(
  tool: string,
  ms: number,
  sha: string | null,
  date: Date = new Date(),
): string {
  const name = TOOL_RE.test(tool) ? tool : "unknown";
  return `${utcSecond(date)} ${name} ${Math.round(ms)} ${sha === null ? "-" : short(sha)}\n`;
}

const SINCE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** Lines of calls.log whose first field is at or after `since`. A missing file counts 0. */
export function countCallsSince(dir: string, since: string): number {
  if (!SINCE_RE.test(since)) throw new Error(`not a UTC second: ${since}`);
  let text: string;
  try {
    text = readFileSync(callsLogPath(dir), "utf8");
  } catch (e) {
    // Only a missing file counts 0; an unreadable one must surface as a failed count.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw e;
  }
  let n = 0;
  for (const line of text.split("\n")) {
    const first = line.split(" ", 1)[0] ?? "";
    if (first !== "" && first >= since) n++;
  }
  return n;
}
