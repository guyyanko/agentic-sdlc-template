// `codegraph.sh ensure` and `calls-since`, run through the real shell wrapper against the fixture repo.
// The build is always a short-lived stub (APP_CODEGRAPH_BUILD_SCRIPT); the real build.ts never runs.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cacheDir, callsLine, lockPath, readLock } from "../../scripts/team/codegraph/common.ts";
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

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const wrapper = join(testsRepoRoot(), "scripts", "team", "codegraph.sh");

const STUB_SOURCE = `import { appendFileSync, fstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { getPriority } from "node:os";
import { join } from "node:path";
const args = process.argv.slice(2);
const sha = args[args.indexOf("--lock-held") + 1];
const out = process.env.STUB_OUT;
const dir = process.env.STUB_DIR;
writeFileSync(join(out, "started.json"), JSON.stringify({ pid: process.pid, argv: args, cwd: process.cwd(), stdinIsDevice: fstatSync(0).isCharacterDevice() }));
console.log("stub build line for " + sha);
await new Promise((r) => setTimeout(r, Number(process.env.STUB_SLEEP_MS ?? 300)));
writeFileSync(join(out, "priority"), String(getPriority()));
writeFileSync(join(dir, sha + ".json"), "{}");
try {
  const first = readFileSync(join(dir, "build.lock"), "utf8").split(" ")[0];
  if (first === String(process.pid)) rmSync(join(dir, "build.lock"));
} catch {}
appendFileSync(join(out, "done"), "x");
`;

type Run = { code: number | null; out: string; err: string; ms: number };

type Ctx = {
  repo: string;
  xdg: string;
  dir: string;
  out: string;
  env: (extra?: Record<string, string>) => Record<string, string>;
};

const outDirs: string[] = [];
let restoreEnv: () => void = () => {};
let stubFile = "";

beforeAll(() => {
  restoreEnv = enterTempCache();
  stubFile = join(tempDir("cg-stub-"), "stub-build.mjs");
  writeFileSync(stubFile, STUB_SOURCE);
});

function waitFor(what: string, test: () => boolean, ms = 10_000): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (test()) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

afterEach(() => {
  const pids: number[] = [];
  for (const out of outDirs.splice(0)) {
    try {
      pids.push(
        (JSON.parse(readFileSync(join(out, "started.json"), "utf8")) as { pid: number }).pid,
      );
    } catch {
      // no stub started in this test
    }
  }
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  for (const pid of pids) waitFor(`stub ${pid} to end`, () => !alive(pid), 5000);
});

afterAll(() => {
  restoreEnv();
  cleanupTemps();
});

function setup(opts: { install?: boolean } = {}): Ctx {
  const repo = makeFixtureRepo({ install: opts.install ?? true });
  const xdg = tempDir("cg-xdg-");
  const info = cacheDirFor(repo, xdg);
  const out = tempDir("cg-stubout-");
  outDirs.push(out);
  return {
    repo,
    xdg,
    dir: info,
    out,
    env: (extra = {}) => ({
      ...testEnv(xdg),
      APP_CODEGRAPH_BUILD_SCRIPT: stubFile,
      STUB_OUT: out,
      STUB_DIR: info,
      ...extra,
    }),
  };
}

function cacheDirFor(repo: string, xdg: string): string {
  return cacheDir(join(repo, ".git"), { XDG_CACHE_HOME: xdg });
}

function sh(ctx: Ctx, args: string[], extra: Record<string, string> = {}, cwd = ctx.repo): Run {
  const t0 = performance.now();
  const r = spawnSync("bash", [wrapper, ...args], {
    cwd,
    env: ctx.env(extra),
    encoding: "utf8",
    timeout: 20_000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr, ms: performance.now() - t0 };
}

const head = (repo: string) =>
  spawnSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).stdout.trim();

type Started = { pid: number; argv: string[]; cwd: string; stdinIsDevice: boolean };
function started(ctx: Ctx): Started {
  const file = join(ctx.out, "started.json");
  waitFor("the stub to start", () => existsSync(file));
  // The file is written in one call; wait until it parses.
  let parsed: Started | null = null;
  waitFor("started.json to parse", () => {
    try {
      parsed = JSON.parse(readFileSync(file, "utf8")) as Started;
      return true;
    } catch {
      return false;
    }
  });
  return parsed as unknown as Started;
}

const lines = (s: string) => s.trimEnd().split("\n");
const lastLine = (s: string) => lines(s).pop() as string;

describe("codegraph.sh ensure: starting a build", () => {
  it("prints STARTED with the build log path, returns within 3 s while the stub sleeps 5 s, and the lock names the stub", () => {
    const c = setup();
    const sha = head(c.repo);
    const r = sh(c, ["ensure"], { STUB_SLEEP_MS: "5000" });
    // Recorded for the report: the measured time of this call.
    process.stderr.write(`[codegraph-ensure] STARTED returned in ${Math.round(r.ms)} ms\n`);
    expect(r.code).toBe(0);
    expect(r.out).toBe(
      `RESULT codegraph/${sha.slice(0, 12)} STARTED ${join(c.dir, "build.log")}\n`,
    );
    expect(r.ms).toBeLessThan(3000);
    const s = started(c);
    expect(s.pid).not.toBe(process.pid);
    const lock = readLock(c.dir);
    expect(lock?.pid).toBe(s.pid);
    expect(lock?.sha).toBe(sha);
    expect(alive(s.pid)).toBe(true);
  });

  it("starts the stub in the repo's top folder with --lock-held <sha>, and its stdout goes to build.log", () => {
    const c = setup();
    const sha = head(c.repo);
    sh(c, ["ensure"]);
    const s = started(c);
    expect(s.argv).toEqual(["--lock-held", sha]);
    expect(s.cwd).toBe(c.repo);
    waitFor(
      "the build log line",
      () =>
        existsSync(join(c.dir, "build.log")) &&
        readFileSync(join(c.dir, "build.log"), "utf8").includes(`stub build line for ${sha}`),
    );
  });

  it("starts the stub as the leader of its own process group", () => {
    const c = setup();
    sh(c, ["ensure"], { STUB_SLEEP_MS: "5000" });
    const s = started(c);
    const ps = spawnSync("ps", ["-o", "pgid=", "-p", String(s.pid)], { encoding: "utf8" });
    expect(Number(ps.stdout.trim())).toBe(s.pid);
  });

  it("starts the stub with its standard input on /dev/null, not the caller's", () => {
    const c = setup();
    sh(c, ["ensure"], { STUB_SLEEP_MS: "5000" });
    expect(started(c).stdinIsDevice).toBe(true);
  });

  it("starts the stub at nice 19", () => {
    const c = setup();
    sh(c, ["ensure"], { STUB_SLEEP_MS: "300" });
    started(c);
    waitFor("the priority file", () => existsSync(join(c.out, "priority")));
    expect(readFileSync(join(c.out, "priority"), "utf8")).toBe("19");
  });

  it("starts the build for the commit named by `ensure origin/main` when it exists only on the remote ref", () => {
    const c = setup();
    const local = head(c.repo);
    const remote = remoteOnlyCommit(c.repo, "extra.txt", "x\n");
    expect(remote).not.toBe(local);
    const r = sh(c, ["ensure", "origin/main"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`RESULT codegraph/${remote.slice(0, 12)} STARTED `);
    expect(started(c).argv).toEqual(["--lock-held", remote]);
  });

  it("builds main by default, not the checked-out commit", () => {
    const c = setup();
    const mainSha = head(c.repo);
    spawnSync("git", ["switch", "-q", "-c", "other"], { cwd: c.repo, env: c.env() });
    const other = commitFile(c.repo, "o.txt", "o\n", "other");
    expect(other).not.toBe(mainSha);
    const r = sh(c, ["ensure"]);
    expect(r.out).toContain(`codegraph/${mainSha.slice(0, 12)} STARTED`);
    expect(started(c).argv).toEqual(["--lock-held", mainSha]);
  });
});

describe("codegraph.sh ensure: states", () => {
  it("prints RUNNING with the holder's sha and pid while the stub runs, and starts no second stub", () => {
    const c = setup();
    const sha = head(c.repo);
    sh(c, ["ensure"], { STUB_SLEEP_MS: "5000" });
    const s = started(c);
    const again = sh(c, ["ensure"], { STUB_SLEEP_MS: "5000" });
    expect(again.code).toBe(0);
    expect(again.out).toBe(
      `RESULT codegraph/${sha.slice(0, 12)} RUNNING building=${sha.slice(0, 12)} pid=${s.pid}\n`,
    );
    expect(readLock(c.dir)?.pid).toBe(s.pid);
    // Still the first stub's started.json: a second stub would have overwritten it.
    expect(started(c).pid).toBe(s.pid);
  });

  it("names the holder's sha, not the asked one, when a build for another commit runs", () => {
    const c = setup();
    const first = head(c.repo);
    sh(c, ["ensure"], { STUB_SLEEP_MS: "5000" });
    started(c);
    const second = commitFile(c.repo, "n.txt", "n\n", "next");
    const r = sh(c, ["ensure"]);
    expect(r.out).toContain(
      `codegraph/${second.slice(0, 12)} RUNNING building=${first.slice(0, 12)} pid=`,
    );
  });

  it("prints EXISTS for a stored graph, exits 0, and creates no lock and no build log", () => {
    const c = setup();
    const sha = head(c.repo);
    const path = writeGraphFile(c.dir, sha, smallGraph(sha));
    const r = sh(c, ["ensure"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(`RESULT codegraph/${sha.slice(0, 12)} EXISTS ${path}\n`);
    expect(existsSync(lockPath(c.dir))).toBe(false);
    expect(existsSync(join(c.dir, "build.log"))).toBe(false);
    expect(existsSync(join(c.out, "started.json"))).toBe(false);
  });

  it("prints EXISTS once the stub has written the graph and released the lock", () => {
    const c = setup();
    const sha = head(c.repo);
    sh(c, ["ensure"]);
    started(c);
    waitFor("the stub to finish", () => existsSync(join(c.out, "done")));
    const r = sh(c, ["ensure"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(
      `RESULT codegraph/${sha.slice(0, 12)} EXISTS ${join(c.dir, `${sha}.json`)}\n`,
    );
    expect(existsSync(lockPath(c.dir))).toBe(false);
  });

  it("takes over a lock that names a dead pid", () => {
    const c = setup();
    const sha = head(c.repo);
    const dead = spawnSync("true");
    const pid = dead.pid as number;
    expect(alive(pid)).toBe(false);
    mkdirSync(c.dir, { recursive: true });
    writeFileSync(lockPath(c.dir), `${pid} ${"a".repeat(40)} 2026-11-29T07:44:55Z\n`);
    const r = sh(c, ["ensure"], { STUB_SLEEP_MS: "5000" });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`codegraph/${sha.slice(0, 12)} STARTED `);
    const s = started(c);
    expect(readLock(c.dir)?.pid).toBe(s.pid);
    expect(readLock(c.dir)?.sha).toBe(sha);
  });

  it("takes over an unparsable lock older than 60 s", () => {
    const c = setup();
    mkdirSync(c.dir, { recursive: true });
    writeFileSync(lockPath(c.dir), "garbage\n");
    const old = (Date.now() - 61_000) / 1000;
    utimesSync(lockPath(c.dir), old, old);
    const r = sh(c, ["ensure"], { STUB_SLEEP_MS: "5000" });
    expect(r.out).toContain(" STARTED ");
    expect(readLock(c.dir)?.pid).toBe(started(c).pid);
  });

  it("respects a fresh unparsable lock: RUNNING building=- pid=-, and no stub starts", () => {
    const c = setup();
    mkdirSync(c.dir, { recursive: true });
    writeFileSync(lockPath(c.dir), "garbage\n");
    const r = sh(c, ["ensure"]);
    expect(r.code).toBe(0);
    expect(lastLine(r.out)).toMatch(/^RESULT codegraph\/[0-9a-f]{12} RUNNING building=- pid=-$/);
    expect(existsSync(join(c.out, "started.json"))).toBe(false);
    expect(readFileSync(lockPath(c.dir), "utf8")).toBe("garbage\n");
  });
});

describe("codegraph.sh ensure: refusals", () => {
  it("prints LOCKFILE_DIFFERS and exits 1 when one byte of the installed lock.yaml differs; no cache folder, no stub", () => {
    const c = setup();
    const installed = join(c.repo, "node_modules", ".pnpm", "lock.yaml");
    writeFileSync(installed, `${readFileSync(installed, "utf8")}x`);
    const r = sh(c, ["ensure"]);
    expect(r.code).toBe(1);
    expect(r.out).toBe(`RESULT codegraph/${head(c.repo).slice(0, 12)} LOCKFILE_DIFFERS\n`);
    expect(existsSync(join(c.xdg, "codegraph"))).toBe(false);
    expect(existsSync(join(c.out, "started.json"))).toBe(false);
  });

  it("prints LOCKFILE_DIFFERS when nothing is installed; no cache folder, no stub", () => {
    const c = setup({ install: false });
    const r = sh(c, ["ensure"]);
    expect(r.code).toBe(1);
    expect(lastLine(r.out)).toMatch(/ LOCKFILE_DIFFERS$/);
    expect(existsSync(join(c.xdg, "codegraph"))).toBe(false);
    expect(existsSync(join(c.out, "started.json"))).toBe(false);
  });

  it.each([["nope"], ["-x"], ["main;touch M"]])(
    "prints BAD_REV and exits 1 for %j, and runs nothing",
    (rev) => {
      const c = setup();
      const r = sh(c, ["ensure", rev]);
      expect(r.code).toBe(1);
      expect(lastLine(r.out)).toMatch(/^RESULT codegraph\/- BAD_REV [A-Za-z0-9._/@^~{}?-]+$/);
      expect(existsSync(join(c.repo, "M"))).toBe(false);
      expect(existsSync(join(c.xdg, "codegraph"))).toBe(false);
    },
  );

  it("shows characters outside the allowed set as ? in BAD_REV", () => {
    const c = setup();
    const r = sh(c, ["ensure", "main;touch M"]);
    expect(r.out).toBe("RESULT codegraph/- BAD_REV main?touch?M\n");
  });

  it("prints FAILED not_a_git_checkout and exits 1 outside a git repo", () => {
    const c = setup();
    const r = sh(c, ["ensure"], {}, tempDir("cg-nogit-"));
    expect(r.code).toBe(1);
    expect(r.out).toBe("RESULT codegraph/- FAILED not_a_git_checkout\n");
  });

  it("prints NO_SOURCES, exits 0 and starts no build when packages/ and apps/ are not there yet", () => {
    const c = setup();
    spawnSync("git", ["rm", "-r", "-q", "packages", "apps"], { cwd: c.repo });
    const commit = spawnSync("git", ["commit", "-q", "-m", "empty"], { cwd: c.repo, env: c.env() });
    expect(commit.status).toBe(0);
    const r = sh(c, ["ensure"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(
      `RESULT codegraph/${head(c.repo).slice(0, 12)} NO_SOURCES no TypeScript under packages/ or apps/ yet\n`,
    );
    expect(existsSync(join(c.out, "started.json"))).toBe(false);
  });

  it("prints EXISTS, not LOCKFILE_DIFFERS, when a graph is stored and the installed lockfile differs", () => {
    const c = setup();
    const sha = head(c.repo);
    const path = writeGraphFile(c.dir, sha, smallGraph(sha));
    const installed = join(c.repo, "node_modules", ".pnpm", "lock.yaml");
    writeFileSync(installed, `${readFileSync(installed, "utf8")}x`);
    const r = sh(c, ["ensure"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(`RESULT codegraph/${sha.slice(0, 12)} EXISTS ${path}\n`);
  });

  it("prints FAILED, leaves no lock and starts no stub when the build log cannot be opened", () => {
    const c = setup();
    mkdirSync(join(c.dir, "build.log"), { recursive: true }); // a folder: opening it for writing throws EISDIR
    const r = sh(c, ["ensure"]);
    expect(r.code).toBe(1);
    const out = r.out.trimEnd().split("\n");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^RESULT codegraph\/- FAILED EISDIR/);
    expect(existsSync(lockPath(c.dir))).toBe(false);
    expect(existsSync(join(c.out, "started.json"))).toBe(false);
  });

  it("cuts the FAILED reason to exactly 200 characters and turns a tab into a space", () => {
    const c = setup();
    const base = join(tempDir("cg-blocker-"), "file");
    writeFileSync(base, "x");
    const xdg = join(base, "a\tb", "c".repeat(300));
    // Positive control: the full message would be far longer than the cap.
    expect(xdg.length).toBeGreaterThan(300);
    const env = { ...c.env(), XDG_CACHE_HOME: xdg };
    const r = spawnSync("bash", [wrapper, "ensure"], { cwd: c.repo, env, encoding: "utf8" });
    expect(r.status).toBe(1);
    const out = r.stdout.trimEnd().split("\n");
    expect(out).toHaveLength(1);
    const prefix = "RESULT codegraph/- FAILED ";
    expect(out[0]?.startsWith(prefix)).toBe(true);
    const reason = (out[0] as string).slice(prefix.length);
    expect(reason).toHaveLength(200);
    expect(reason).toContain("/a b/");
    expect(r.stdout).not.toContain("\t");
    expect(existsSync(join(c.out, "started.json"))).toBe(false);
  });
});

describe("codegraph.sh usage", () => {
  it("exits 2 for two revs, an unknown command and no arguments", () => {
    const c = setup();
    expect(sh(c, ["ensure", "main", "main"]).code).toBe(2);
    expect(sh(c, ["frobnicate"]).code).toBe(2);
    expect(sh(c, []).code).toBe(2);
    expect(sh(c, ["calls-since"]).code).toBe(2);
    expect(existsSync(join(c.out, "started.json"))).toBe(false);
  });

  it("prints usage and exits 0 for --help and -h", () => {
    const c = setup();
    for (const flag of ["--help", "-h"]) {
      const r = sh(c, [flag]);
      expect(r.code).toBe(0);
      expect(r.out).toContain("ensure [<rev>]");
      expect(r.out).toContain("calls-since");
    }
  });
});

describe("codegraph.sh calls-since", () => {
  it("prints 0 when calls.log does not exist", () => {
    const c = setup();
    const r = sh(c, ["calls-since", "2026-11-29T07:44:55Z"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe("0\n");
    expect(existsSync(join(c.xdg, "codegraph"))).toBe(false);
  });

  it("counts only the lines at or after the time", () => {
    const c = setup();
    mkdirSync(c.dir, { recursive: true });
    const at = (iso: string) => callsLine("find_symbol", 12, null, new Date(iso));
    writeFileSync(
      join(c.dir, "calls.log"),
      [
        at("2026-11-29T07:44:54Z"),
        at("2026-11-29T07:44:55Z"),
        at("2026-11-29T07:44:56Z"),
        at("2026-11-30T00:00:00Z"),
      ].join(""),
    );
    const r = sh(c, ["calls-since", "2026-11-29T07:44:55Z"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe("3\n");
    expect(sh(c, ["calls-since", "2026-12-01T00:00:00Z"]).out).toBe("0\n");
  });

  it("prints unknown and exits 1 for a time that is not a UTC second", () => {
    const c = setup();
    const r = sh(c, ["calls-since", "yesterday"]);
    expect(r.code).toBe(1);
    expect(r.out).toBe("unknown\n");
  });

  it("prints unknown and exits 1 outside a git repo", () => {
    const c = setup();
    const r = sh(c, ["calls-since", "2026-11-29T07:44:55Z"], {}, tempDir("cg-nogit-"));
    expect(r.code).toBe(1);
    expect(r.out).toBe("unknown\n");
  });

  it("prints unknown and exits 1 when calls.log cannot be read", () => {
    const c = setup();
    mkdirSync(join(c.dir, "calls.log"), { recursive: true }); // a folder, so reading it fails with EISDIR
    const r = sh(c, ["calls-since", "2026-11-29T07:44:55Z"]);
    expect(r.code).toBe(1);
    expect(r.out).toBe("unknown\n");
  });
});

describe("codegraph.sh file facts", () => {
  it("is portable bash and names no personal path in the wrapper or ensure.ts", () => {
    const src = readFileSync(wrapper, "utf8");
    expect(src.startsWith("#!/usr/bin/env bash\n")).toBe(true);
    expect(src).not.toMatch(/\/Users\/|\/home\/|\/private\/tmp|mapfile|declare -A/);
    expect(spawnSync("bash", ["-n", wrapper]).status).toBe(0);
    const ensureSrc = readFileSync(
      join(testsRepoRoot(), "scripts", "team", "codegraph", "ensure.ts"),
      "utf8",
    );
    expect(ensureSrc).not.toMatch(/\/Users\/|\/home\/|\/private\/tmp/);
  });
});
