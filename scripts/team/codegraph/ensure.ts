// `codegraph.sh ensure [<rev>]` and `calls-since <time>`: start a graph build in the background
// and count tool calls. It returns at once; the build runs in its own session at nice 19.
// Run with Node 24: node scripts/team/codegraph/ensure.ts --help
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, realpathSync } from "node:fs";
import { setPriority } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildLogPath,
  cacheDir,
  countCallsSince,
  graphPath,
  hasSources,
  installedLockfileMatches,
  NO_SOURCES,
  repoInfo,
  resolveRev,
  resultLine,
  short,
} from "./common.ts";
import { acquireLock, releaseLock, setLockPid } from "./store.ts";

const USAGE = `Usage: codegraph.sh <command> ...
  ensure [<rev>]             build the code graph at <rev> (default main) in the background; returns at once
  calls-since <time>         number of graph tool calls since <time> (UTC, like 2026-11-29T07:44:55Z)
`;

const REV_BAD_CHARS = /[^A-Za-z0-9._/@^~{}-]/g;

/** One line, at most 200 characters, for a FAILED reason. */
function oneLine(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  const first = text.split(/\r?\n/)[0] ?? "";
  const plain = Array.from(first, (ch) => (ch.charCodeAt(0) < 32 ? " " : ch)).join("");
  return plain.slice(0, 200);
}

export type Io = { out: (s: string) => void; err: (s: string) => void };

const stdio: Io = {
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
};

/** The build script: $APP_CODEGRAPH_BUILD_SCRIPT (tests only), else build.ts next to this file. */
function buildScript(env: NodeJS.ProcessEnv): string {
  const set = env.APP_CODEGRAPH_BUILD_SCRIPT;
  return set ? set : join(import.meta.dirname, "build.ts");
}

export function ensure(
  rev: string | undefined,
  cwd: string,
  env: NodeJS.ProcessEnv,
  io: Io,
): number {
  let dir: string | null = null;
  let fd: number | null = null;
  try {
    let info: ReturnType<typeof repoInfo>;
    try {
      info = repoInfo(cwd);
    } catch {
      io.out(`${resultLine(null, "FAILED", "not_a_git_checkout")}\n`);
      return 1;
    }
    const wanted = rev ?? "main";
    const sha = resolveRev(info.top, wanted);
    if (sha === null) {
      io.out(`${resultLine(null, "BAD_REV", wanted.replace(REV_BAD_CHARS, "?").slice(0, 100))}\n`);
      return 1;
    }
    dir = cacheDir(info.commonDir, env);
    const stored = graphPath(dir, sha);
    if (existsSync(stored)) {
      io.out(`${resultLine(sha, "EXISTS", stored)}\n`);
      return 0;
    }
    if (!hasSources(info, sha)) {
      io.out(`${resultLine(sha, "NO_SOURCES", NO_SOURCES)}\n`);
      return 0;
    }
    if (!installedLockfileMatches(info, sha)) {
      io.out(`${resultLine(sha, "LOCKFILE_DIFFERS")}\n`);
      return 1;
    }
    const got = acquireLock(dir, process.pid, sha);
    if (!got.ok) {
      const h = got.holder;
      const building = h.sha === null ? "-" : short(h.sha);
      io.out(
        `${resultLine(sha, "RUNNING", `building=${building} pid=${h.pid === null ? "-" : h.pid}`)}\n`,
      );
      return 0;
    }
    const log = buildLogPath(dir);
    fd = openSync(log, "w");
    const child = spawn(process.execPath, [buildScript(env), "--lock-held", sha], {
      cwd: info.top,
      detached: true,
      stdio: ["ignore", fd, fd],
      env,
    });
    // A start failure arrives as an event; the lock then names a dead pid and is taken over later.
    child.on("error", () => {});
    if (child.pid === undefined) {
      releaseLock(dir, process.pid);
      io.out(`${resultLine(sha, "FAILED", "the build did not start")}\n`);
      return 1;
    }
    setLockPid(dir, process.pid, child.pid, sha);
    try {
      setPriority(child.pid, 19);
    } catch {
      // the builder also lowers its own priority
    }
    child.unref();
    closeSync(fd);
    fd = null;
    io.out(`${resultLine(sha, "STARTED", log)}\n`);
    return 0;
  } catch (e) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // already closed
      }
    }
    if (dir !== null) {
      try {
        releaseLock(dir, process.pid);
      } catch {
        // nothing more to do
      }
    }
    io.out(`${resultLine(null, "FAILED", oneLine(e))}\n`);
    return 1;
  }
}

export function callsSince(time: string, cwd: string, env: NodeJS.ProcessEnv, io: Io): number {
  try {
    const info = repoInfo(cwd);
    const n = countCallsSince(cacheDir(info.commonDir, env), time);
    io.out(`${n}\n`);
    return 0;
  } catch {
    io.out("unknown\n");
    return 1;
  }
}

export function main(
  argv: string[],
  cwd: string = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
  io: Io = stdio,
): number {
  const [cmd, ...rest] = argv;
  if (cmd === "-h" || cmd === "--help" || cmd === "help") {
    io.out(USAGE);
    return 0;
  }
  if (cmd === "ensure" && rest.length <= 1) return ensure(rest[0], cwd, env, io);
  if (cmd === "calls-since" && rest.length === 1)
    return callsSince(rest[0] as string, cwd, env, io);
  io.err(USAGE);
  return 2;
}

if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  process.exitCode = main(process.argv.slice(2));
}
