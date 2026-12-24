// The code-graph MCP server that .mcp.json starts. Newline-delimited JSON-RPC on stdio.
// It reads a stored graph, runs git only through common.ts (fixed arguments, no shell),
// and writes only one line per tool call to calls.log in the cache folder.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import {
  cacheDir,
  callsLine,
  callsLogPath,
  type GraphEntry,
  git,
  gitExitCode,
  hasSources,
  listGraphs,
  NO_SOURCES,
  type RepoInfo,
  repoInfo,
  short,
} from "./common.ts";
import { callTool, type GraphIndex, indexGraph, TOOLS, toolList } from "./tools.ts";

const INSTRUCTIONS =
  "Code graph of packages/ and apps/ from the TypeScript language service, built at a recent commit of main. Each answer names that commit and the files changed since in the main checkout. Paths are relative to the repository root.";
const NOT_BUILT =
  "Code graph not built yet: no stored graph is at a commit in the main checkout's history. Build one in the background with `bash scripts/team/codegraph.sh ensure` (about 7 minutes; the next answer picks it up), or in the foreground with `pnpm codegraph`.";
const WORKTREE_NOTE = "Edits in a developer's own worktree are not listed.";
const LIST_LIMIT = 20;

const send = (m: unknown): void => {
  process.stdout.write(`${JSON.stringify(m)}\n`);
};

type Picked = { entry: GraphEntry; key: string };
type State = {
  info: RepoInfo | null;
  dir: string;
  pickKey: string;
  picked: GraphEntry | null;
  loadedKey: string;
  index: GraphIndex | null;
};
const state: State = { info: null, dir: "", pickKey: "", picked: null, loadedKey: "", index: null };

function getRepo(): RepoInfo | null {
  if (state.info) return state.info;
  const start = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  try {
    const info = repoInfo(start);
    const dir = cacheDir(info.commonDir);
    state.dir = dir;
    state.info = info;
    return info;
  } catch {
    return null;
  }
}

function headSha(root: string): string | null {
  try {
    return git(root, ["rev-parse", "--verify", "HEAD"]).trim();
  } catch {
    return null;
  }
}

/** Of the stored graphs at ancestors of HEAD, the one the fewest commits behind; ties go to the newest file. */
function pick(root: string, graphs: GraphEntry[]): GraphEntry | null {
  let best: { entry: GraphEntry; behind: number } | null = null;
  for (const entry of graphs) {
    if (gitExitCode(root, ["merge-base", "--is-ancestor", entry.sha, "HEAD"]) !== 0) continue;
    let behind: number;
    try {
      behind = Number(git(root, ["rev-list", "--count", `${entry.sha}..HEAD`]).trim());
    } catch {
      continue;
    }
    if (!Number.isInteger(behind)) continue;
    if (best === null || behind < best.behind) best = { entry, behind };
  }
  return best?.entry ?? null;
}

function pickGraph(info: RepoInfo): Picked | null {
  const head = headSha(info.mainRoot);
  if (head === null) return null;
  const graphs = listGraphs(state.dir);
  const key = `${head}|${graphs.map((g) => `${g.sha}:${g.mtimeMs}`).join(",")}`;
  if (key !== state.pickKey) {
    state.picked = pick(info.mainRoot, graphs);
    state.pickKey = key;
  }
  return state.picked
    ? { entry: state.picked, key: `${state.picked.sha}:${state.picked.mtimeMs}` }
    : null;
}

/** Files under packages/ and apps/ that differ from `sha` in the main checkout, uncommitted and untracked ones included. */
function changedFiles(root: string, sha: string): string[] | null {
  try {
    const names = (z: string): string[] => z.split("\0").filter((n) => n !== "");
    const tracked = git(root, [
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      sha,
      "--",
      "packages",
      "apps",
    ]);
    const untracked = git(root, [
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      "packages",
      "apps",
    ]);
    return [...new Set([...names(tracked), ...names(untracked)])].sort();
  } catch {
    return null;
  }
}

function firstLine(sha: string, root: string): string {
  const id = short(sha);
  const files = changedFiles(root, sha);
  if (files === null) {
    return `Graph at commit ${id}. The files changed since could not be read from the main checkout. ${WORKTREE_NOTE}`;
  }
  if (files.length === 0) {
    return `Graph at commit ${id}. No files under packages/ or apps/ differ from it in the main checkout. ${WORKTREE_NOTE}`;
  }
  const shown = files.slice(0, LIST_LIMIT).join(", ");
  const more = files.length > LIST_LIMIT ? ` and ${files.length - LIST_LIMIT} more` : "";
  return `Graph at commit ${id}. Files under packages/ and apps/ that differ from it in the main checkout, uncommitted ones included (${files.length}): ${shown}${more}. ${WORKTREE_NOTE}`;
}

type Answer = { text: string; isError: boolean; sha: string | null };

function answer(name: unknown, args: unknown): Answer {
  if (!TOOLS.some((t) => t.name === name)) {
    return { text: `Unknown tool ${name}`, isError: true, sha: null };
  }
  const info = getRepo();
  if (!info) {
    const dir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
    return {
      text: `Code graph unavailable: no git repository at ${dir}.`,
      isError: true,
      sha: null,
    };
  }
  const p = pickGraph(info);
  if (!p) {
    const head = headSha(info.mainRoot);
    const empty = head !== null && !hasSources(info, head);
    const text = empty ? `Code graph: ${NO_SOURCES}, so there is nothing to graph.` : NOT_BUILT;
    return { text, isError: false, sha: null };
  }
  const sha = p.entry.sha;
  if (state.loadedKey !== p.key || state.index === null) {
    try {
      state.index = indexGraph(JSON.parse(readFileSync(p.entry.path, "utf8")));
      state.loadedKey = p.key;
    } catch (e) {
      state.index = null;
      state.loadedKey = "";
      return {
        text: `Code graph at commit ${short(sha)} could not be read: ${(e as Error).message}`,
        isError: true,
        sha: null,
      };
    }
  }
  const r = callTool(state.index, name, args);
  return { text: `${firstLine(sha, info.mainRoot)}\n${r.text}`, isError: r.isError, sha };
}

/** One calls.log line per tool call. Write errors are ignored. */
function logCall(name: unknown, ms: number, sha: string | null): void {
  if (!getRepo()) return;
  const line = callsLine(typeof name === "string" ? name : "", ms, sha);
  try {
    mkdirSync(state.dir, { recursive: true });
  } catch {
    // ignored: the log is a convenience
  }
  try {
    appendFileSync(callsLogPath(state.dir), line);
  } catch {
    // ignored
  }
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let m: { id?: unknown; method?: unknown; params?: Record<string, unknown> } | null;
  try {
    m = JSON.parse(line);
  } catch {
    m = null;
  }
  if (m === null || typeof m !== "object") {
    return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
  }
  const msg = m;
  const reply = (result: unknown): void => {
    if (msg.id != null) send({ jsonrpc: "2.0", id: msg.id, result });
  };
  switch (msg.method) {
    case "initialize":
      return reply({
        protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "codegraph", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    case "notifications/initialized":
    case "notifications/cancelled":
      return;
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: toolList() });
    case "tools/call": {
      const started = performance.now();
      const name = msg.params?.name;
      let r: Answer;
      try {
        r = answer(name, msg.params?.arguments);
      } catch (e) {
        r = { text: `Error: ${(e as Error).message}`, isError: true, sha: null };
      }
      logCall(name, performance.now() - started, r.sha);
      return reply({ content: [{ type: "text", text: r.text }], isError: r.isError });
    }
    default:
      if (msg.id != null) {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32601, message: `method not found: ${msg.method}` },
        });
      }
  }
});
