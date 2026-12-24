import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildLogPath,
  cacheDir,
  cacheKey,
  cacheRoot,
  callsLine,
  callsLogPath,
  countCallsSince,
  git,
  gitBuffer,
  gitExitCode,
  graphPath,
  installedLockfileMatches,
  isAlive,
  listGraphs,
  lockPath,
  readLock,
  repoInfo,
  resolveRev,
  resultLine,
  SHA_RE,
  short,
  utcSecond,
} from "../../scripts/team/codegraph/common.ts";
import {
  acquireLock,
  MAX_BUILD_MS,
  pruneGraphs,
  releaseLock,
  STALE_LOCK_MS,
  setLockPid,
  writeGraphAtomic,
} from "../../scripts/team/codegraph/store.ts";
import {
  cleanupTemps,
  commitFile,
  enterTempCache,
  FIXTURE_FILES,
  makeFixtureRepo,
  remoteOnlyCommit,
  smallGraph,
  tempDir,
  testEnv,
  testsRepoRoot,
  writeGraphFile,
} from "./codegraph-helpers.ts";

// These tests start git several times each; the 5 s default is too short on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const SRC = join(import.meta.dirname, "..", "..", "scripts", "team", "codegraph");
// The clock is passed in, never read, wherever a result depends on the time.
const NOW = Date.parse("2026-11-29T08:00:00Z");
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

let restore: () => void;
const realHome = homedir();

beforeAll(() => {
  restore = enterTempCache();
});
afterAll(() => {
  restore();
  cleanupTemps();
});

/** Run git as a test would set it up (identity, no global config). Never the code under test. */
function sh(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: testEnv(process.env.XDG_CACHE_HOME as string),
  }).trim();
}

/** A pid that existed and is gone. */
function deadPid(): number {
  const r = spawnSync("true");
  if (typeof r.pid !== "number") throw new Error("no pid from the child");
  return r.pid;
}

const setTime = (path: string, ms: number) => utimesSync(path, ms / 1000, ms / 1000);

describe("the test environment never touches the real cache", () => {
  it("points the cache root into a temp folder, not the real home", () => {
    expect(process.env.HOME).not.toBe(realHome);
    const root = cacheRoot();
    expect(root.startsWith(realHome)).toBe(false);
    expect(root).toBe(join(process.env.XDG_CACHE_HOME as string, "codegraph"));
  });
});

describe("repoInfo", () => {
  it("gives one commonDir and mainRoot for the checkout, a linked worktree and a symlink, and a different top for the worktree", () => {
    const fx = makeFixtureRepo({ install: false });
    const wt = join(tempDir("cg-wt-"), "wt");
    sh(fx, ["worktree", "add", "--quiet", "-b", "wt", wt]);
    const link = join(tempDir("cg-link-"), "link");
    symlinkSync(fx, link);

    const main = repoInfo(fx);
    const linked = repoInfo(wt);
    const viaLink = repoInfo(link);
    expect(main.mainRoot).toBe(fx);
    expect(main.commonDir).toBe(join(fx, ".git"));
    expect(main.top).toBe(fx);
    expect(linked.commonDir).toBe(main.commonDir);
    expect(linked.mainRoot).toBe(main.mainRoot);
    expect(linked.top).toBe(realpathSync(wt));
    expect(linked.top).not.toBe(main.top);
    expect(viaLink).toEqual(main);
  });

  it("throws for a folder outside git", () => {
    expect(() => repoInfo(tempDir("cg-nogit-"))).toThrow();
  });

  it("throws for a bare repo", () => {
    const bare = join(tempDir("cg-bare-"), "r.git");
    sh(tempDir("cg-x-"), ["init", "--quiet", "--bare", bare]);
    expect(() => repoInfo(bare)).toThrow();
  });

  it("throws when the work tree is fine but the common dir is not named .git (separate git dir)", () => {
    const wt = join(tempDir("cg-sep-"), "wt");
    const store = join(tempDir("cg-sepstore-"), "repo.git");
    sh(tempDir("cg-x-"), ["init", "--quiet", "--separate-git-dir", store, wt]);
    // Positive control: git itself finds the work tree, so only the name check can refuse it.
    expect(git(wt, ["rev-parse", "--show-toplevel"]).trim()).toBe(realpathSync(wt));
    expect(() => repoInfo(wt)).toThrow(/not a \.git folder/);
  });
});

describe("cacheKey and cacheRoot", () => {
  it("is the first 16 hex of sha256 of the real common dir path, equal for worktree and symlink", () => {
    const fx = makeFixtureRepo({ install: false });
    const wt = join(tempDir("cg-wt-"), "wt");
    sh(fx, ["worktree", "add", "--quiet", "-b", "wt2", wt]);
    const link = join(tempDir("cg-link-"), "link");
    symlinkSync(fx, link);

    const expected = createHash("sha256")
      .update(realpathSync(join(fx, ".git")))
      .digest("hex")
      .slice(0, 16);
    expect(cacheKey(repoInfo(fx).commonDir)).toBe(expected);
    expect(cacheKey(repoInfo(wt).commonDir)).toBe(expected);
    expect(cacheKey(repoInfo(link).commonDir)).toBe(expected);
    // Called with an unresolved spelling, cacheKey itself resolves it.
    expect(cacheKey(join(link, ".git"))).toBe(expected);
    // Hashing the symlinked spelling would differ, so realpath is what makes the keys equal.
    expect(createHash("sha256").update(join(link, ".git")).digest("hex").slice(0, 16)).not.toBe(
      expected,
    );
    expect(cacheDir(join(fx, ".git"), { XDG_CACHE_HOME: "/x/y" })).toBe(
      join("/x/y", "codegraph", expected),
    );
  });

  it("uses an absolute XDG_CACHE_HOME", () => {
    expect(cacheRoot({ XDG_CACHE_HOME: "/some/abs" })).toBe(join("/some/abs", "codegraph"));
  });

  it("falls back to the home cache for an empty, relative or missing XDG_CACHE_HOME", () => {
    const fallback = join(homedir(), ".cache", "codegraph");
    expect(cacheRoot({ XDG_CACHE_HOME: "" })).toBe(fallback);
    expect(cacheRoot({ XDG_CACHE_HOME: "relative/dir" })).toBe(fallback);
    expect(cacheRoot({})).toBe(fallback);
  });

  it("names the files in the cache folder", () => {
    expect(graphPath("/d", SHA_A)).toBe(`/d/${SHA_A}.json`);
    expect(lockPath("/d")).toBe("/d/build.lock");
    expect(buildLogPath("/d")).toBe("/d/build.log");
    expect(callsLogPath("/d")).toBe("/d/calls.log");
  });
});

describe("resolveRev", () => {
  it("resolves main and, after a remote-only commit, origin/main to their shas", () => {
    const fx = makeFixtureRepo({ install: false });
    const head = sh(fx, ["rev-parse", "HEAD"]);
    expect(resolveRev(fx, "main")).toBe(head);
    expect(head).toMatch(SHA_RE);
    const remote = remoteOnlyCommit(fx, "packages/a/src/extra.ts", "export const e = 1;\n");
    expect(remote).not.toBe(head);
    expect(resolveRev(fx, "origin/main")).toBe(remote);
    expect(resolveRev(fx, "main")).toBe(head);
  });

  it("returns null for an empty rev, an option, an unknown name and a shell-looking string, and runs nothing", () => {
    const fx = makeFixtureRepo({ install: false });
    for (const bad of ["", "-x", "--upload-pack=touch M", "nope", "main;touch M"]) {
      expect(resolveRev(fx, bad), JSON.stringify(bad)).toBeNull();
    }
    expect(existsSync(join(fx, "M"))).toBe(false);
  });

  it("does not take a tree or a blob for a commit", () => {
    const fx = makeFixtureRepo({ install: false });
    expect(resolveRev(fx, "main:package.json")).toBeNull();
  });
});

describe("the git helper", () => {
  it("strips GIT_DIR so a caller's variable cannot redirect it", () => {
    const fx = makeFixtureRepo({ install: false });
    const other = makeFixtureRepo({ install: false });
    commitFile(other, "other.txt", "x\n", "other");
    const want = sh(fx, ["rev-parse", "HEAD"]);
    const otherHead = sh(other, ["rev-parse", "HEAD"]);
    expect(otherHead).not.toBe(want);
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = join(other, ".git");
    try {
      // Positive control: with the variable set, plain git does read the other repo.
      expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: fx, encoding: "utf8" }).trim()).toBe(
        otherHead,
      );
      expect(git(fx, ["rev-parse", "HEAD"]).trim()).toBe(want);
      expect(gitBuffer(fx, ["rev-parse", "HEAD"]).toString("utf8").trim()).toBe(want);
      expect(gitExitCode(fx, ["rev-parse", "HEAD"])).toBe(0);
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
  });

  // Touch a tracked file (new stat data, same content), run `act`, report whether .git/index changed.
  function indexChangedBy(act: (fx: string) => void, touchedAt: number): boolean {
    const fx = makeFixtureRepo({ install: false });
    const index = join(fx, ".git", "index");
    sh(fx, ["update-index", "--refresh"]);
    setTime(join(fx, "package.json"), touchedAt);
    const before = { bytes: readFileSync(index), mtime: statSync(index).mtimeMs };
    act(fx);
    return !readFileSync(index).equals(before.bytes) || statSync(index).mtimeMs !== before.mtime;
  }
  const plain = (args: string[]) => (fx: string) =>
    void execFileSync("git", args, {
      cwd: fx,
      env: testEnv(process.env.XDG_CACHE_HOME as string),
      stdio: "ignore",
    });

  it("leaves .git/index untouched for git diff and git status after a file's mtime changed", () => {
    // Positive controls: the same commands without the helper's settings do rewrite the index.
    expect(indexChangedBy(plain(["diff", "--name-only", "HEAD"]), NOW)).toBe(true);
    expect(indexChangedBy(plain(["status", "--porcelain"]), NOW)).toBe(true);
    expect(indexChangedBy((fx) => git(fx, ["diff", "--name-only", "HEAD"]), NOW)).toBe(false);
    expect(indexChangedBy((fx) => git(fx, ["status", "--porcelain"]), NOW)).toBe(false);
  });

  it("lists a file whose content changed, and also one that was only touched", () => {
    const fx = makeFixtureRepo({ install: false });
    setTime(join(fx, "package.json"), NOW);
    expect(git(fx, ["diff", "--name-only", "HEAD"]).split("\n")).toEqual(["package.json", ""]);
    writeFileSync(join(fx, "pnpm-lock.yaml"), "changed\n");
    expect(git(fx, ["diff", "--name-only", "HEAD"]).split("\n")).toContain("pnpm-lock.yaml");
  });

  it("starts no git for an option-shaped rev, passes --end-of-options, and unsets all six git variables", () => {
    const fx = makeFixtureRepo({ install: false });
    const shimDir = tempDir("cg-shim-");
    const log = join(shimDir, "log");
    const vars = [
      "GIT_DIR",
      "GIT_WORK_TREE",
      "GIT_INDEX_FILE",
      "GIT_COMMON_DIR",
      "GIT_OBJECT_DIRECTORY",
      "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    ];
    const printVars = vars.map((v) => `printf '${v}=%s\n' "\${${v}-unset}";`).join(" ");
    writeFileSync(
      join(shimDir, "git"),
      `#!/bin/sh\n{ printf 'ARGS %s\\n' "$*"; ${printVars} } >> '${log}'\nPATH='${process.env.PATH}' exec git "$@"\n`,
    );
    chmodSync(join(shimDir, "git"), 0o755);
    const saved = { ...process.env };
    process.env.PATH = `${shimDir}:${saved.PATH}`;
    for (const v of vars) process.env[v] = join(shimDir, "nonexistent", v);
    let text = "";
    try {
      // Positive control: started directly, the shim sees the variables as set.
      execFileSync("git", ["--version"], { stdio: "ignore" });
      expect(readFileSync(log, "utf8")).not.toContain("GIT_INDEX_FILE=unset");
      writeFileSync(log, "");
      for (const bad of ["-x", "--upload-pack=touch M", ""]) expect(resolveRev(fx, bad)).toBeNull();
      expect(readFileSync(log, "utf8")).toBe(""); // git was never started for these
      expect(resolveRev(fx, "main")).toMatch(SHA_RE);
      text = readFileSync(log, "utf8");
    } finally {
      process.env.PATH = saved.PATH;
      for (const v of vars) delete process.env[v];
    }
    expect(text).toContain("--end-of-options main^{commit}");
    for (const v of vars) expect(text, v).toContain(`${v}=unset`);
  });

  it("throws on a non-zero exit and reports the code from gitExitCode", () => {
    const fx = makeFixtureRepo({ install: false });
    expect(() => git(fx, ["rev-parse", "--verify", "no-such-ref"])).toThrow();
    expect(gitExitCode(fx, ["rev-parse", "--verify", "--quiet", "no-such-ref"])).toBe(1);
    expect(gitExitCode(fx, ["merge-base", "--is-ancestor", "HEAD", "HEAD"])).toBe(0);
  });
});

describe("listGraphs", () => {
  it("keeps only 40-hex .json names, newest first, ties by sha, and [] for a missing folder", () => {
    const dir = join(tempDir("cg-list-"), "d");
    expect(listGraphs(dir)).toEqual([]);
    mkdirSync(dir);
    const g = smallGraph(SHA_A);
    const old = writeGraphFile(dir, SHA_A, g, NOW - 5000);
    const tieB = writeGraphFile(dir, SHA_B, g, NOW);
    const tieC = writeGraphFile(dir, "c".repeat(40), g, NOW);
    for (const bad of [
      "x.json",
      `${"d".repeat(39)}.json`,
      `${"E".repeat(40)}.json`,
      `.${SHA_A}.json.tmp-1`,
      `${SHA_A}.json.tmp-1`,
      "build.lock",
    ]) {
      writeFileSync(join(dir, bad), "{}");
    }
    expect(listGraphs(dir)).toEqual([
      { sha: SHA_B, path: tieB, mtimeMs: NOW },
      { sha: "c".repeat(40), path: tieC, mtimeMs: NOW },
      { sha: SHA_A, path: old, mtimeMs: NOW - 5000 },
    ]);
  });
});

describe("installedLockfileMatches", () => {
  it("is true for the fresh fixture", () => {
    const fx = makeFixtureRepo();
    expect(installedLockfileMatches(repoInfo(fx), resolveRev(fx, "main") as string)).toBe(true);
  });

  it("is false when one byte of the installed lock differs", () => {
    const fx = makeFixtureRepo();
    writeFileSync(
      join(fx, "node_modules", ".pnpm", "lock.yaml"),
      FIXTURE_FILES["pnpm-lock.yaml"]?.replace("fixture", "fixturf") as string,
    );
    expect(installedLockfileMatches(repoInfo(fx), resolveRev(fx, "main") as string)).toBe(false);
  });

  it("is false when the installed lock is missing", () => {
    const fx = makeFixtureRepo({ install: false });
    expect(installedLockfileMatches(repoInfo(fx), resolveRev(fx, "main") as string)).toBe(false);
  });

  it("is false for a commit that has no pnpm-lock.yaml, and for a non-sha", () => {
    const fx = makeFixtureRepo();
    sh(fx, ["rm", "--quiet", "pnpm-lock.yaml"]);
    sh(fx, ["commit", "--quiet", "-m", "no lock"]);
    const info = repoInfo(fx);
    expect(installedLockfileMatches(info, sh(fx, ["rev-parse", "HEAD"]))).toBe(false);
    expect(installedLockfileMatches(info, "main")).toBe(false);
  });

  it("refuses anything but a 40-hex sha, so git show never gets an option and writes nothing", () => {
    const fx = makeFixtureRepo();
    const info = repoInfo(fx);
    const outDir = tempDir("cg-show-");
    // Without the sha check, "main" would resolve and match, and the option would make git show write a file.
    expect(installedLockfileMatches(info, "main")).toBe(false);
    expect(installedLockfileMatches(info, `--output=${join(outDir, "m")}`)).toBe(false);
    expect(installedLockfileMatches(info, "A".repeat(40))).toBe(false);
    expect(readdirSync(outDir)).toEqual([]);
  });

  it("reads the installed lock from the main checkout when run from a worktree", () => {
    const fx = makeFixtureRepo();
    const wt = join(tempDir("cg-wt-"), "wt");
    sh(fx, ["worktree", "add", "--quiet", "-b", "wt3", wt]);
    expect(installedLockfileMatches(repoInfo(wt), resolveRev(wt, "main") as string)).toBe(true);
  });
});

describe("readLock and isAlive", () => {
  it("is null without a lock and parses a well-formed lock", () => {
    const dir = tempDir("cg-lock-");
    expect(readLock(dir)).toBeNull();
    writeFileSync(lockPath(dir), `1234 ${SHA_A} 2026-11-29T07:44:55Z\n`);
    expect(readLock(dir)).toEqual({
      pid: 1234,
      sha: SHA_A,
      time: "2026-11-29T07:44:55Z",
      mtimeMs: statSync(lockPath(dir)).mtimeMs,
    });
  });

  it("treats pids 0 and 1, garbage and a missing line break as unparsable", () => {
    const dir = tempDir("cg-lock-");
    for (const text of [
      `0 ${SHA_A} 2026-11-29T07:44:55Z\n`,
      `1 ${SHA_A} 2026-11-29T07:44:55Z\n`,
      "garbage\n",
      "",
      `12 ${SHA_A} 2026-11-29T07:44:55Z`,
      `12 ${"A".repeat(40)} 2026-11-29T07:44:55Z\n`,
    ]) {
      writeFileSync(lockPath(dir), text);
      expect(readLock(dir), JSON.stringify(text)).toMatchObject({
        pid: null,
        sha: null,
        time: null,
      });
    }
  });

  it("knows a live pid from a dead one", () => {
    expect(isAlive(process.pid)).toBe(true);
    expect(isAlive(1)).toBe(true); // init exists but is not ours to signal: EPERM still means alive
    expect(isAlive(deadPid())).toBe(false);
    expect(isAlive(0)).toBe(false);
    expect(isAlive(-5)).toBe(false);
  });
});

describe("acquireLock", () => {
  const LOCK_TEXT = /^\d+ [0-9a-f]{40} \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\n$/;
  const fresh = () => join(tempDir("cg-acq-"), "nested", "dir");

  function leftovers(dir: string) {
    return readdirSync(dir).filter((n) => n.startsWith("build.lock.") || n.startsWith(".tmp"));
  }

  it("creates the folder and a lock in the exact format on a fresh folder", () => {
    const dir = fresh();
    expect(acquireLock(dir, process.pid, SHA_A, NOW)).toEqual({ ok: true });
    const text = readFileSync(lockPath(dir), "utf8");
    expect(text).toMatch(LOCK_TEXT);
    expect(text).toBe(`${process.pid} ${SHA_A} 2026-11-29T08:00:00Z\n`);
  });

  it("refuses a live holder and leaves the lock as it was", () => {
    const dir = fresh();
    acquireLock(dir, process.pid, SHA_A, NOW);
    const before = readFileSync(lockPath(dir), "utf8");
    const r = acquireLock(dir, 4_000_000, SHA_B, NOW + 1000);
    expect(r).toMatchObject({ ok: false, holder: { pid: process.pid, sha: SHA_A } });
    expect(readFileSync(lockPath(dir), "utf8")).toBe(before);
    expect(leftovers(dir)).toEqual([]);
  });

  it("takes over from a dead holder and leaves no stale or temp file", () => {
    const dir = fresh();
    const dead = deadPid();
    mkdirSync(dir, { recursive: true });
    writeFileSync(lockPath(dir), `${dead} ${SHA_A} 2026-11-29T07:59:00Z\n`);
    expect(acquireLock(dir, process.pid, SHA_B, NOW)).toEqual({ ok: true });
    expect(readFileSync(lockPath(dir), "utf8")).toBe(
      `${process.pid} ${SHA_B} 2026-11-29T08:00:00Z\n`,
    );
    expect(leftovers(dir)).toEqual([]);
  });

  it("takes over an unparsable lock older than 60 s but not a fresh one", () => {
    expect(STALE_LOCK_MS).toBe(60_000);
    const dir = fresh();
    mkdirSync(dir, { recursive: true });
    writeFileSync(lockPath(dir), "half writ");
    setTime(lockPath(dir), NOW - 5_000);
    const refused = acquireLock(dir, process.pid, SHA_A, NOW);
    expect(refused).toMatchObject({ ok: false, holder: { pid: null, sha: null, time: null } });
    expect(readFileSync(lockPath(dir), "utf8")).toBe("half writ");

    setTime(lockPath(dir), NOW - 61_000);
    expect(acquireLock(dir, process.pid, SHA_A, NOW)).toEqual({ ok: true });
    expect(readFileSync(lockPath(dir), "utf8")).toMatch(LOCK_TEXT);
    expect(leftovers(dir)).toEqual([]);
  });

  it("holds an unparsable lock exactly at 60 s and takes it just past", () => {
    const dir = fresh();
    mkdirSync(dir, { recursive: true });
    writeFileSync(lockPath(dir), "x");
    setTime(lockPath(dir), NOW - 60_000);
    expect(acquireLock(dir, process.pid, SHA_A, NOW).ok).toBe(false);
    setTime(lockPath(dir), NOW - 60_001);
    expect(acquireLock(dir, process.pid, SHA_A, NOW).ok).toBe(true);
  });

  it("treats pids 0 and 1 as unparsable: fresh ones hold, old ones are taken", () => {
    for (const pid of [0, 1]) {
      const dir = fresh();
      mkdirSync(dir, { recursive: true });
      writeFileSync(lockPath(dir), `${pid} ${SHA_A} 2026-11-29T07:59:59Z\n`);
      setTime(lockPath(dir), NOW - 1_000);
      expect(acquireLock(dir, process.pid, SHA_B, NOW).ok, `fresh pid ${pid}`).toBe(false);
      setTime(lockPath(dir), NOW - 120_000);
      expect(acquireLock(dir, process.pid, SHA_B, NOW).ok, `old pid ${pid}`).toBe(true);
    }
  });

  it("takes over a live holder whose lock time is 61 minutes old but not one at 59 minutes", () => {
    expect(MAX_BUILD_MS).toBe(3_600_000);
    const minutesAgo = (m: number) => utcSecond(new Date(NOW - m * 60_000));
    const dir = fresh();
    mkdirSync(dir, { recursive: true });
    writeFileSync(lockPath(dir), `${process.pid} ${SHA_A} ${minutesAgo(59)}\n`);
    expect(acquireLock(dir, 4_000_000, SHA_B, NOW).ok).toBe(false);
    writeFileSync(lockPath(dir), `${process.pid} ${SHA_A} ${minutesAgo(61)}\n`);
    expect(acquireLock(dir, 4_000_000, SHA_B, NOW)).toEqual({ ok: true });
    expect(readLock(dir)).toMatchObject({ pid: 4_000_000, sha: SHA_B });
    expect(leftovers(dir)).toEqual([]);
  });

  it("rejects a sha that is not 40 hex", () => {
    expect(() => acquireLock(fresh(), process.pid, "main", NOW)).toThrow();
  });
});

describe("setLockPid and releaseLock", () => {
  it("rewrites the lock only while it names fromPid, keeping the original time", () => {
    const dir = tempDir("cg-hand-");
    acquireLock(dir, 111_111, SHA_A, NOW);
    expect(setLockPid(dir, 222_222, 333_333, SHA_A)).toBe(false);
    expect(readLock(dir)?.pid).toBe(111_111);
    expect(setLockPid(dir, 111_111, 333_333, SHA_B)).toBe(true);
    expect(readFileSync(lockPath(dir), "utf8")).toBe(`333333 ${SHA_B} 2026-11-29T08:00:00Z\n`);
    expect(readdirSync(dir).filter((n) => n.includes(".tmp-"))).toEqual([]);
    expect(setLockPid(dir, 111_111, 5, SHA_A)).toBe(false);
  });

  it("setLockPid rejects a sha that is not 40 lower-case hex and leaves the lock alone", () => {
    const dir = tempDir("cg-hand-");
    acquireLock(dir, 111_111, SHA_A, NOW);
    const before = readFileSync(lockPath(dir), "utf8");
    for (const bad of ["A".repeat(40), "a".repeat(39), "main"]) {
      expect(() => setLockPid(dir, 111_111, 333_333, bad), bad).toThrow();
    }
    expect(readFileSync(lockPath(dir), "utf8")).toBe(before);
  });

  it("returns false from setLockPid when there is no lock", () => {
    expect(setLockPid(tempDir("cg-hand-"), 2, 3, SHA_A)).toBe(false);
  });

  it("unlinks the lock only for its own pid", () => {
    const dir = tempDir("cg-rel-");
    expect(releaseLock(dir, 5)).toBe(false);
    acquireLock(dir, 777_777, SHA_A, NOW);
    expect(releaseLock(dir, 888_888)).toBe(false);
    expect(existsSync(lockPath(dir))).toBe(true);
    expect(releaseLock(dir, 777_777)).toBe(true);
    expect(existsSync(lockPath(dir))).toBe(false);
  });
});

describe("writeGraphAtomic and pruneGraphs", () => {
  it("leaves exactly <sha>.json with the given content", () => {
    const dir = join(tempDir("cg-wr-"), "new");
    const path = writeGraphAtomic(dir, SHA_A, '{"a":1}');
    expect(path).toBe(graphPath(dir, SHA_A));
    expect(readdirSync(dir)).toEqual([`${SHA_A}.json`]);
    expect(readFileSync(path, "utf8")).toBe('{"a":1}');
    writeGraphAtomic(dir, SHA_A, '{"a":2}');
    expect(readdirSync(dir)).toEqual([`${SHA_A}.json`]);
    expect(readFileSync(path, "utf8")).toBe('{"a":2}');
  });

  it("rejects a sha that is not 40 lower-case hex and leaves the folder as it was", () => {
    const dir = tempDir("cg-wr-");
    writeGraphAtomic(dir, SHA_A, "{}");
    for (const bad of ["A".repeat(40), "a".repeat(39), `${"a".repeat(39)}g`, "main"]) {
      expect(() => writeGraphAtomic(dir, bad, "{}"), bad).toThrow();
    }
    expect(readdirSync(dir)).toEqual([`${SHA_A}.json`]);
    expect(readFileSync(graphPath(dir, SHA_A), "utf8")).toBe("{}");
  });

  it("writes through a temp file: a rewrite replaces the file (new inode)", () => {
    const dir = tempDir("cg-wr-");
    const path = writeGraphAtomic(dir, SHA_A, "{}");
    const before = statSync(path).ino;
    writeGraphAtomic(dir, SHA_A, '{"b":2}');
    expect(statSync(path).ino).not.toBe(before);
  });

  it("removes its temp file and rethrows when the final rename fails", () => {
    const dir = tempDir("cg-wr-");
    const blocker = graphPath(dir, SHA_A);
    mkdirSync(blocker);
    writeFileSync(join(blocker, "keep"), "x");
    expect(() => writeGraphAtomic(dir, SHA_A, "{}")).toThrow();
    expect(readdirSync(dir)).toEqual([`${SHA_A}.json`]);
  });

  it("keeps keepSha plus the 2 newest others and removes dead temp files but not a live one", () => {
    const dir = tempDir("cg-prune-");
    const shas = ["1", "2", "3", "4", "5"].map((c) => c.repeat(40));
    shas.forEach((sha, i) => {
      writeGraphFile(dir, sha, smallGraph(sha), NOW - (5 - i) * 10_000); // "1" oldest
    });
    const dead = join(dir, `.${SHA_A}.json.tmp-${deadPid()}`);
    const live = join(dir, `.${SHA_B}.json.tmp-${process.pid}`);
    writeFileSync(dead, "x");
    writeFileSync(live, "x");
    writeFileSync(lockPath(dir), "keep me");

    const removed = pruneGraphs(dir, shas[0] as string);
    expect(
      listGraphs(dir)
        .map((g) => g.sha)
        .sort(),
    ).toEqual([shas[0], shas[3], shas[4]].sort());
    expect(removed.sort()).toEqual(
      [dead, graphPath(dir, shas[1] as string), graphPath(dir, shas[2] as string)].sort(),
    );
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(live)).toBe(true);
    expect(existsSync(lockPath(dir))).toBe(true);
  });

  it("removes nothing when there are 3 graphs or fewer, and tolerates a missing folder", () => {
    const dir = tempDir("cg-prune-");
    writeGraphFile(dir, SHA_A, smallGraph(SHA_A), NOW);
    writeGraphFile(dir, SHA_B, smallGraph(SHA_B), NOW - 1000);
    expect(pruneGraphs(dir, SHA_B)).toEqual([]);
    expect(pruneGraphs(join(dir, "missing"), SHA_B)).toEqual([]);
  });
});

describe("formatting", () => {
  it("cuts a date to its UTC second", () => {
    expect(utcSecond(new Date("2026-11-29T07:44:55.123Z"))).toBe("2026-11-29T07:44:55Z");
  });

  it("shortens a sha to 12 hex", () => {
    expect(short(SHA_A)).toBe("a".repeat(12));
  });

  it("builds RESULT lines with and without a sha and detail", () => {
    expect(resultLine(SHA_A, "EXISTS", "/p/x.json")).toBe(
      `RESULT codegraph/${"a".repeat(12)} EXISTS /p/x.json`,
    );
    expect(resultLine(SHA_A, "STARTED")).toBe(`RESULT codegraph/${"a".repeat(12)} STARTED`);
    expect(resultLine(null, "BAD_REV")).toBe("RESULT codegraph/- BAD_REV");
    expect(resultLine(null, "BAD_REV", "nope")).toBe("RESULT codegraph/- BAD_REV nope");
  });

  it("builds calls.log lines and writes unknown for a name outside [a-z_]{1,40}", () => {
    const d = new Date("2026-11-29T07:44:55.999Z");
    expect(callsLine("find_symbol", 12.6, SHA_A, d)).toBe(
      `2026-11-29T07:44:55Z find_symbol 13 ${"a".repeat(12)}\n`,
    );
    expect(callsLine("callers", 0, null, d)).toBe("2026-11-29T07:44:55Z callers 0 -\n");
    for (const bad of ["Find", "a b", "", "a".repeat(41), "x\ny", "a-b", "a1"]) {
      expect(callsLine(bad, 1, null, d), JSON.stringify(bad)).toBe(
        "2026-11-29T07:44:55Z unknown 1 -\n",
      );
    }
    expect(callsLine("a".repeat(40), 1, null, d)).toContain(` ${"a".repeat(40)} `);
  });
});

describe("countCallsSince", () => {
  it("counts 0 for a missing calls.log", () => {
    expect(countCallsSince(tempDir("cg-calls-"), "2026-11-29T07:44:55Z")).toBe(0);
  });

  it("throws, rather than counting 0, when calls.log exists but cannot be read", () => {
    const dir = tempDir("cg-calls-");
    mkdirSync(callsLogPath(dir));
    expect(() => countCallsSince(dir, "2026-11-29T07:44:55Z")).toThrow();
  });

  it("counts only lines at or after since", () => {
    const dir = tempDir("cg-calls-");
    writeFileSync(
      callsLogPath(dir),
      [
        "2026-11-29T07:44:54Z find_symbol 1 -",
        "2026-11-29T07:44:55Z callers 2 -",
        "2026-11-29T07:44:56Z callees 3 -",
        "2026-12-01T00:00:00Z references 4 -",
        "",
      ].join("\n"),
    );
    expect(countCallsSince(dir, "2026-11-29T07:44:55Z")).toBe(3);
    expect(countCallsSince(dir, "2026-11-29T07:44:57Z")).toBe(1);
    expect(countCallsSince(dir, "2027-01-01T00:00:00Z")).toBe(0);
    expect(countCallsSince(dir, "2000-01-01T00:00:00Z")).toBe(4);
  });

  it("throws for a malformed since", () => {
    const dir = tempDir("cg-calls-");
    for (const bad of ["", "2026-11-29", "2026-11-29T07:44:55", "2026-11-29T07:44:55.1Z", "x"]) {
      expect(() => countCallsSince(dir, bad), JSON.stringify(bad)).toThrow();
    }
  });
});

describe("static guard on common.ts", () => {
  const BANNED = [
    "writeFileSync",
    "appendFileSync",
    "mkdirSync",
    "rmSync",
    "unlinkSync",
    "renameSync",
    "openSync",
    "createWriteStream",
    "copyFileSync",
    "symlinkSync",
    "exec(",
    "execSync",
    "spawn",
    "shell:",
  ];
  const hits = (text: string) => BANNED.filter((b) => text.includes(b));
  const importsOf = (text: string) =>
    [...text.matchAll(/^import[^;]*?from\s+"([^"]+)";/gms)].map((m) => m[1] as string);

  const source = readFileSync(join(SRC, "common.ts"), "utf8");

  it("contains no write, delete or shell call, and does use execFileSync", () => {
    expect(hits(source)).toEqual([]);
    expect(source).toContain("execFileSync");
  });

  it("fires on a known-bad input (positive control)", () => {
    expect(hits(`${source}\nmkdirSync("x");\n`)).toEqual(["mkdirSync"]);
    expect(hits('exec("ls"); spawn("x");')).toEqual(["exec(", "spawn"]);
  });

  it("imports only node: built-ins, and only execFileSync from child_process", () => {
    const specs = importsOf(source);
    expect(specs.length).toBeGreaterThan(3);
    expect(specs.filter((s) => !s.startsWith("node:"))).toEqual([]);
    const child = /import\s*\{([^}]*)\}\s*from\s*"node:child_process"/.exec(source);
    expect(child?.[1]?.trim()).toBe("execFileSync");
  });

  it("is also free of machine-specific paths in both modules", () => {
    const banned = [
      ["/Us", "ers/"].join(""),
      ["/ho", "me/"].join(""),
      ["/pri", "vate/tmp"].join(""),
    ];
    for (const f of ["common.ts", "store.ts"]) {
      const text = readFileSync(join(SRC, f), "utf8");
      expect(
        banned.filter((b) => text.includes(b)),
        f,
      ).toEqual([]);
    }
  });

  it("keeps store.ts the module that writes", () => {
    const store = readFileSync(join(SRC, "store.ts"), "utf8");
    expect(store).toContain("writeFileSync");
    expect(importsOf(store).every((s) => s.startsWith("node:") || s.startsWith("./"))).toBe(true);
  });
});

describe("makeFixtureRepo", () => {
  it("makes a clean tree on main with one commit and a matching installed lockfile", () => {
    const fx = makeFixtureRepo();
    expect(sh(fx, ["status", "--porcelain"])).toBe("");
    expect(sh(fx, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(sh(fx, ["rev-list", "--count", "HEAD"])).toBe("1");
    expect(sh(fx, ["log", "-1", "--format=%s"])).toBe("fixture");
    expect(installedLockfileMatches(repoInfo(fx), resolveRev(fx, "main") as string)).toBe(true);
    expect(sh(fx, ["ls-files"]).split("\n").sort()).toEqual(Object.keys(FIXTURE_FILES).sort());
  });

  it("links TypeScript through a symlink at the same version as this repo's", () => {
    const fx = makeFixtureRepo();
    const mine = JSON.parse(
      readFileSync(join(testsRepoRoot(), "node_modules", "typescript", "package.json"), "utf8"),
    ) as { version: string };
    const linked = JSON.parse(
      readFileSync(join(fx, "node_modules", "typescript", "package.json"), "utf8"),
    ) as { version: string };
    expect(lstatSync(join(fx, "node_modules", "typescript")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(fx, "node_modules", "@types", "node")).isSymbolicLink()).toBe(true);
    expect(linked.version).toBe(mine.version);
    expect(mine.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(existsSync(join(fx, "node_modules", "@types", "node", "package.json"))).toBe(true);
    expect(readFileSync(join(fx, "packages", "a", "node_modules", "sentinel.txt"), "utf8")).toBe(
      "sentinel\n",
    );
  });

  it("has no node_modules with install: false", () => {
    const fx = makeFixtureRepo({ install: false });
    expect(existsSync(join(fx, "node_modules"))).toBe(false);
    expect(existsSync(join(fx, "packages", "a", "node_modules"))).toBe(false);
  });
});

describe("test helpers", () => {
  it("commitFile returns the new HEAD and remoteOnlyCommit leaves the checkout alone", () => {
    const fx = makeFixtureRepo({ install: false });
    const c = commitFile(fx, "a/b.txt", "hi\n", "add b");
    expect(c).toBe(sh(fx, ["rev-parse", "HEAD"]));
    const r = remoteOnlyCommit(fx, "a/c.txt", "yo\n");
    expect(sh(fx, ["rev-parse", "HEAD"])).toBe(c);
    expect(sh(fx, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(sh(fx, ["branch", "--format=%(refname:short)"])).toBe("main");
    expect(sh(fx, ["status", "--porcelain"])).toBe("");
    expect(existsSync(join(fx, "a", "c.txt"))).toBe(false);
    expect(sh(fx, ["rev-parse", "refs/remotes/origin/main"])).toBe(r);
    expect(gitExitCode(fx, ["merge-base", "--is-ancestor", r, "main"])).toBe(1);
  });

  it("testEnv drops GIT_* variables and sets a test identity", () => {
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = "/elsewhere";
    try {
      const env = testEnv("/x/cache", { EXTRA: "1" });
      expect(
        Object.keys(env)
          .filter((k) => k.startsWith("GIT_"))
          .sort(),
      ).toEqual(
        [
          "GIT_AUTHOR_EMAIL",
          "GIT_AUTHOR_NAME",
          "GIT_COMMITTER_EMAIL",
          "GIT_COMMITTER_NAME",
          "GIT_CONFIG_GLOBAL",
          "GIT_CONFIG_NOSYSTEM",
        ].sort(),
      );
      expect(env.XDG_CACHE_HOME).toBe("/x/cache");
      expect(env.HOME).not.toBe(process.env.HOME);
      expect(env.EXTRA).toBe("1");
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
  });
});

describe("smallGraph", () => {
  const g = smallGraph(SHA_A);

  it("has the contract's files, symbols, ref kinds, impls, imports and meta", () => {
    expect(g.files).toEqual([
      "apps/x/src/Badge.tsx",
      "apps/x/src/badge.test.ts",
      "packages/a/src/index.ts",
      "packages/a/src/shape.ts",
      "packages/b/src/use.ts",
    ]);
    expect([...g.files].sort()).toEqual(g.files);
    expect(g.symbols.map((s) => `${s.name}:${s.kind}:${s.container ?? ""}`)).toEqual([
      "Badge:function:",
      "page:variable:",
      "shown:variable:",
      "Shape:interface:",
      "area:method:Shape",
      "Square:class:",
      "area:method:Square",
      "makeSquare:function:",
      "totalArea:function:",
      "run:function:",
      "maker:variable:",
    ]);
    expect(g.symbols.map((s) => s.id)).toEqual(g.symbols.map((_, i) => i));
    expect(g.symbols.filter((s) => s.test).map((s) => s.name)).toEqual(["shown"]);
    expect(g.symbols.filter((s) => s.container === null).every((s) => s.exported)).toBe(true);
    const kinds = g.refs.map((r) => r[3]);
    expect(kinds.filter((k) => k === "def")).toHaveLength(g.symbols.length);
    for (const k of ["call", "new", "type", "heritage", "jsx", "export"]) {
      expect(
        kinds.filter((x) => x === k),
        k,
      ).toHaveLength(1);
    }
    expect(g.refs.every((r) => r[5] === -1)).toBe(true);
    expect(g.impls).toEqual([[3, 3, 2, 5, "class"]]);
    expect(g.imports).toEqual([
      [4, 2, "import"],
      [2, 3, "export"],
      [0, 4, "import"],
      [1, 0, "import"],
    ]);
    expect(g.meta).toMatchObject({
      ref: SHA_A,
      typescript: "6.0.3",
      files: 5,
      symbols: 11,
      refs: g.refs.length,
      impls: 1,
      imports: 4,
      unresolvedExternal: 0,
      unresolvedInternal: [],
      limit: null,
      seconds: 0,
    });
    expect(Number.isNaN(Date.parse(g.meta.built))).toBe(false);
  });

  it("points every symbol and ref at a line of the fixture that really holds that name", () => {
    const fileLines = (i: number) => (FIXTURE_FILES[g.files[i] as string] as string).split("\n");
    for (const s of g.symbols) {
      expect(fileLines(s.file)[s.line - 1], `${s.name} at ${g.files[s.file]}:${s.line}`).toContain(
        s.name,
      );
    }
    for (const [sym, file, line, kind, enc] of g.refs) {
      const name = (g.symbols[sym] as { name: string }).name;
      expect(fileLines(file)[line - 1], `${kind} ${name}`).toContain(name);
      if (enc !== -1) expect(g.symbols[enc]).toBeDefined();
    }
    // As the eval's builder emits for this fixture: first-line sigs, and the enclosing symbol of
    // the heritage ref (Square) and the jsx ref (page).
    expect(g.symbols[7]?.sig).toBe(
      "export function makeSquare(side: number): Shape { return new Square(side); }",
    );
    expect(g.symbols[6]?.sig).toBe("area(): number { return this.side * this.side; }");
    expect(g.refs.find((r) => r[3] === "heritage")?.[4]).toBe(5);
    expect(g.refs.find((r) => r[3] === "jsx")?.[4]).toBe(1);
    const call = g.refs.find((r) => r[3] === "call");
    expect(g.symbols[call?.[4] as number]?.name).toBe("run");
    expect(g.symbols[g.refs.find((r) => r[3] === "new")?.[4] as number]?.name).toBe("makeSquare");
    expect(g.symbols[g.refs.find((r) => r[3] === "type")?.[4] as number]?.name).toBe("totalArea");
  });
});
