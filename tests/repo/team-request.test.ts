import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Each test shells out to git and bash dozens of times. Tests run concurrently, each in its own sandbox (a bare
// origin plus clones), so they need async processes and a generous timeout on a busy machine.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

const script = join(import.meta.dirname, "..", "..", "scripts", "team", "request.sh");
const TODAY = "20260105";
const ID = `${TODAY}-demo`;
const BR = `build/${ID}`;
const PR_URL = "https://github.com/example/market/pull/7";

interface Ran {
  code: number | null;
  out: string;
  err: string;
}

function exec(cmd: string, args: string[], cwd: string, env: Record<string, string>): Promise<Ran> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, env });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => {
      out += d;
    });
    p.stderr.on("data", (d) => {
      err += d;
    });
    p.on("error", (e) => resolve({ code: -1, out, err: `${err}${e}` }));
    p.on("close", (code) => resolve({ code, out, err }));
  });
}

function write(cwd: string, files: Record<string, string>) {
  for (const [f, content] of Object.entries(files)) {
    mkdirSync(join(cwd, f, ".."), { recursive: true });
    writeFileSync(join(cwd, f), content);
  }
}

/** What `gh pr view` answers; `base: null` leaves the base branch out. */
const view = (state: string, headRefOid = "", base: string | null = "main") =>
  JSON.stringify({ state, url: PR_URL, headRefOid, baseRefName: base ?? undefined });

let root = "";
let worlds = 0;
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "team-request-test-")));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A sandbox: a bare origin, the builder's clone `repo` on main, a stub gh and a stub code graph. */
async function world() {
  worlds += 1;
  const tmp = join(root, `w${worlds}`);
  const repo = join(tmp, "repo");
  const origin = join(tmp, "origin.git");
  const stubBin = join(tmp, "bin");
  const cgLog = join(tmp, "cg.log");
  const ghLog = join(tmp, "gh.log");
  let counter = 0;
  mkdirSync(repo, { recursive: true });
  mkdirSync(stubBin);
  writeFileSync(
    join(stubBin, "cg-stub.sh"),
    '#!/usr/bin/env bash\necho "$*" >> "$STUB_CG_LOG"\nif [ "$1" = "calls-since" ]; then echo 7; fi\nexit 0\n',
  );
  chmodSync(join(stubBin, "cg-stub.sh"), 0o755);
  // A stub gh, first on PATH: the real one is never reached. STUB_GH_VIEW is what `pr view` prints (unset: no pull
  // request); STUB_GH_FAIL=1 fails every call, as an offline or signed-out gh does.
  writeFileSync(
    join(stubBin, "gh"),
    [
      "#!/usr/bin/env bash",
      'echo "$*" >> "$STUB_GH_LOG"',
      'if [ "$STUB_GH_FAIL" = 1 ]; then echo "gh: cannot connect" >&2; exit 1; fi',
      'case "$1 $2" in',
      '  "pr view") if [ -n "$STUB_GH_VIEW" ]; then echo "$STUB_GH_VIEW"; else echo "no pull requests found" >&2; exit 1; fi ;;',
      `  "pr create") echo "${PR_URL}" ;;`,
      "esac",
      "exit 0",
      "",
    ].join("\n"),
  );
  chmodSync(join(stubBin, "gh"), 0o755);

  const env = (): Record<string, string> => ({
    PATH: `${stubBin}:${process.env.PATH ?? ""}`,
    HOME: tmp,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
    TEAM_TODAY: TODAY,
    TEAM_CHECK_CMD: "true",
    TEAM_LOADAVG: "0.1 0.1",
    TEAM_POLL_SEC: "1",
    TEAM_CODEGRAPH: join(stubBin, "cg-stub.sh"),
    STUB_CG_LOG: cgLog,
    STUB_GH_LOG: ghLog,
  });
  const git = async (cwd: string, ...args: string[]) => {
    const r = await exec("git", args, cwd, env());
    if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.err}`);
    return r.out.trim();
  };
  /** git that may fail: stdout, or "" when git exits non-zero. */
  const gitMaybe = async (cwd: string, ...args: string[]) => {
    const r = await exec("git", args, cwd, env());
    return r.code === 0 ? r.out.trim() : "";
  };
  const req = (args: string[], cwd = repo, more: Record<string, string> = {}) =>
    exec("bash", [script, ...args], cwd, { ...env(), ...more });
  const head = (cwd = repo) => git(cwd, "rev-parse", "HEAD");
  const commit = async (cwd: string, files: Record<string, string>, msg = "feat: change") => {
    write(cwd, files);
    await git(cwd, "add", "-A");
    await git(cwd, "commit", "-q", "-m", msg);
    return head(cwd);
  };
  /** A second clone of origin (the other builder, or a scratch clone). */
  const clone = async (name: string, ...extra: string[]) => {
    const d = join(tmp, name);
    await git(tmp, "clone", "-q", ...extra, origin, d);
    return d;
  };

  await git(tmp, "init", "-q", "--bare", "-b", "main", origin);
  await git(repo, "init", "-q", "-b", "main");
  write(repo, { ".gitignore": ".build/\n", "README.md": "hello\n" });
  await git(repo, "add", "-A");
  await git(repo, "commit", "-q", "-m", "chore: first");
  await git(repo, "remote", "add", "origin", origin);
  await git(repo, "push", "-q", "-u", "origin", "main");

  return {
    tmp,
    repo,
    origin,
    cgLog,
    env,
    git,
    gitMaybe,
    req,
    head,
    commit,
    clone,
    branchNow: (cwd = repo) => git(cwd, "rev-parse", "--abbrev-ref", "HEAD"),
    upstream: (cwd = repo) => gitMaybe(cwd, "rev-parse", "--abbrev-ref", `${BR}@{u}`),
    isAncestor: async (a: string, b: string, cwd = repo) =>
      (await exec("git", ["merge-base", "--is-ancestor", a, b], cwd, env())).code === 0,
    /** The sha of origin's refs/heads/<branch>, or "" when origin has no such branch. */
    remoteSha: (branch: string) =>
      gitMaybe(origin, "rev-parse", "-q", "--verify", `refs/heads/${branch}`),
    meta: (id = ID, cwd = repo) =>
      readFileSync(join(cwd, ".build", "requests", id, "meta"), "utf8"),
    lastPush: (id = ID, cwd = repo) =>
      readFileSync(join(cwd, ".build", "requests", id, "last-push"), "utf8").trim(),
    ghCalls: () => (existsSync(ghLog) ? readFileSync(ghLog, "utf8") : ""),
    /** Someone merges to main on GitHub: a fresh clone commits `files` on main and pushes it. */
    pushMain: async (files: Record<string, string>) => {
      counter += 1;
      const c = await clone(`main-${counter}`);
      const sha = await commit(c, files, `feat: on main ${counter}`);
      await git(c, "push", "-q", "origin", "main");
      return sha;
    },
    /** A task branch in its own worktree of the repo, one commit that writes `file`. Returns the worktree. */
    taskBranch: async (name: string, file: string, content = "x\n") => {
      const wt = join(tmp, `wt-${name}`);
      await git(repo, "worktree", "add", "-q", "-b", name, wt, BR);
      await commit(wt, { [file]: content }, `feat: ${name}`);
      return wt;
    },
    /** The other builder: a second clone that pushes a build/* branch changing `files`. */
    otherPushes: async (branch: string, files: string[]) => {
      const other = await clone(`other-${branch.replace(/\//g, "-")}`);
      await git(other, "switch", "-q", "-c", branch);
      await commit(other, Object.fromEntries(files.map((f) => [f, "theirs\n"])), "feat: theirs");
      await git(other, "push", "-q", "origin", branch);
      return other;
    },
  };
}
type World = Awaited<ReturnType<typeof world>>;

/** A world with the request started (and pushed). */
async function started(...more: string[]): Promise<World> {
  const w = await world();
  expect((await w.req(["new", "demo", ...more])).code).toBe(0);
  return w;
}

/** A world with the request started and task T1 (a.txt) merged and pushed. */
async function withTask(...more: string[]): Promise<World> {
  const w = await started(...more);
  await w.taskBranch("task-a", "a.txt");
  expect((await w.req(["integrate", ID, "T1", "task-a", "feat(web): add a"])).code).toBe(0);
  return w;
}

describe.concurrent("request.sh new", () => {
  it("makes build/<yyyymmdd>-<slug> from origin/main, a local meta, and pushes the branch at once", async () => {
    const w = await world();
    const r = await w.req(["new", "demo", "--kind", "bug-fix", "--size", "medium"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`ID=${ID}`);
    expect(r.out).toContain(`BRANCH=${BR}`);
    expect(await w.branchNow()).toBe(BR);
    for (const d of ["tasks", "reports", "reviews", "handoffs", "logs"]) {
      expect(existsSync(join(w.repo, ".build", "requests", ID, d)), d).toBe(true);
    }
    const m = w.meta();
    expect(m).toContain(`id=${ID}\n`);
    expect(m).not.toContain("issue=");
    expect(m).toContain("kind=bug-fix\n");
    expect(m).toContain("size=medium\n");
    expect(readFileSync(w.cgLog, "utf8")).toContain("ensure origin/main");
    // The other builder sees the claim on origin straight away.
    expect(await w.remoteSha(BR)).toBe(await w.head());
    expect(w.lastPush()).toBe(await w.head());
    expect(await w.upstream()).not.toBe("origin/main");
  });

  it("defaults to kind feat and size small, and refuses any other kind or size", async () => {
    const w = await world();
    expect((await w.req(["new", "demo", "--kind", "bug"])).code).toBe(2);
    expect((await w.req(["new", "demo", "--size", "huge"])).code).toBe(2);
    expect(await w.branchNow()).toBe("main");
    expect((await w.req(["new", "demo"])).code).toBe(0);
    expect(w.meta()).toContain("kind=feat\n");
    expect(w.meta()).toContain("size=small\n");
  });

  it("refuses a bad slug, and a TEAM_TODAY that is not a date", async () => {
    const w = await world();
    const bad = await w.req(["new", "Bad_Slug"]);
    expect(bad.code).toBe(2);
    expect(bad.out).toContain("REFUSED bad_slug");
    expect((await w.req(["new", "demo"], w.repo, { TEAM_TODAY: "2026-01-05" })).code).toBe(2);
    expect(await w.branchNow()).toBe("main");
  });

  it("takes the date for the id from today when TEAM_TODAY is not set", async () => {
    const w = await world();
    const day = () => {
      const d = new Date();
      const two = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}`;
    };
    const before = day();
    const r = await w.req(["new", "demo"], w.repo, { TEAM_TODAY: "" });
    expect(r.code).toBe(0);
    expect([`ID=${before}-demo`, `ID=${day()}-demo`]).toContain(r.out.match(/^ID=.*$/m)?.[0]);
  });

  it("refuses a dirty checkout and an id whose branch exists", async () => {
    const w = await world();
    writeFileSync(join(w.repo, "stray.txt"), "x\n");
    expect((await w.req(["new", "demo"])).out).toContain("REFUSED dirty");
    rmSync(join(w.repo, "stray.txt"));
    expect((await w.req(["new", "demo"])).code).toBe(0);
    await w.git(w.repo, "switch", "-q", "main");
    expect((await w.req(["new", "demo"])).out).toContain("REFUSED branch_exists");
  });

  it("refuses an id whose branch is already on origin, and allows the slug on another day", async () => {
    const w = await world();
    const other = await w.clone("other");
    expect((await w.req(["new", "demo"], other)).code).toBe(0);
    const r = await w.req(["new", "demo"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`RESULT ${ID} REFUSED branch_exists_on_origin`);
    expect(await w.branchNow()).toBe("main");
    expect((await w.req(["new", "demo"], w.repo, { TEAM_TODAY: "20260106" })).code).toBe(0);
  });

  it("still starts the request when the first push fails, says so, and never tracks origin/main", async () => {
    const w = await world();
    writeFileSync(join(w.origin, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(w.origin, "hooks", "pre-receive"), 0o755);
    const r = await w.req(["new", "demo"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`ID=${ID}`);
    expect(r.err).toContain(`build/${ID} was not pushed`);
    expect(await w.remoteSha(BR)).toBe("");
    expect(await w.upstream()).toBe("");
  });
});

describe.concurrent("request.sh integrate", () => {
  it("squash-merges a task branch, ends the commit title with the task id, removes the worktree and pushes", async () => {
    const w = await started();
    const wt = await w.taskBranch("task-a", "a.txt");
    const r = await w.req(["integrate", ID, "T1", "task-a", "feat(web): add a"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(new RegExp(`RESULT ${ID}/T1 MERGED [0-9a-f]{7,}`));
    expect(await w.git(w.repo, "log", "-1", "--format=%s")).toBe("feat(web): add a [T1]");
    expect(existsSync(join(w.repo, "a.txt"))).toBe(true);
    expect(existsSync(wt)).toBe(false);
    expect(await w.git(w.repo, "branch", "--list", "task-a")).toBe("");
    expect(r.out).toContain(`pushed ${BR}`);
    expect(await w.remoteSha(BR)).toBe(await w.head());
  });

  it("does not stack a second tag when the title already ends with one", async () => {
    const w = await started();
    await w.taskBranch("task-a", "a.txt");
    await w.req(["integrate", ID, "T1", "task-a", "feat(web): add a [old/T1]"]);
    expect(await w.git(w.repo, "log", "-1", "--format=%s")).toBe("feat(web): add a [T1]");
  });

  it("resets the merge when the check fails, records the sha, and then refuses branches that contain it", async () => {
    const w = await started();
    await w.taskBranch("task-a", "a.txt");
    const before = await w.head();
    const failed = await w.req(
      ["integrate", ID, "T1", "task-a", "feat(web): add a", "--keep"],
      w.repo,
      {
        TEAM_CHECK_CMD: "false",
        TEAM_CHECK_ATTEMPTS: "1",
      },
    );
    expect(failed.code).toBe(1);
    expect(failed.out).toContain("CHECK_FAILED");
    expect(await w.head()).toBe(before);
    const resetSha = readFileSync(join(w.repo, ".build", "requests", ID, "resets"), "utf8").trim();
    expect(resetSha).toMatch(/^[0-9a-f]{40}$/);

    // A branch that grew from the doomed commit carries another task's squash: the reset trap.
    const wt = join(w.tmp, "wt-trapped");
    await w.git(w.repo, "worktree", "add", "-q", "-b", "trapped", wt, resetSha);
    await w.commit(wt, { "b.txt": "b\n" }, "feat: b");
    const trapped = await w.req(["integrate", ID, "T2", "trapped", "feat(web): add b"]);
    expect(trapped.code).toBe(1);
    expect(trapped.out).toContain(`REFUSED reset_trap ${resetSha}`);
    expect(trapped.out).toContain("rebase --onto");

    // Positive control: the same clean task branch still merges once the check passes.
    expect((await w.req(["integrate", ID, "T1", "task-a", "feat(web): add a"])).out).toContain(
      "MERGED",
    );
  });

  it("tries the check again before it gives up (two attempts by default)", async () => {
    const w = await started();
    await w.taskBranch("task-a", "a.txt");
    const flag = join(w.tmp, "first-attempt-done");
    const r = await w.req(["integrate", ID, "T1", "task-a", "feat(web): add a"], w.repo, {
      TEAM_CHECK_CMD: `test -f '${flag}' || { touch '${flag}'; false; }`,
    });
    expect(r.out).toContain("MERGED");
    const log = readFileSync(
      join(w.repo, ".build", "requests", ID, "logs", "integrate-T1.log"),
      "utf8",
    );
    expect(log).toContain("=== attempt 2");
  });

  it("refuses a branch whose diff carries .build files", async () => {
    const w = await started();
    const wt = join(w.tmp, "wt-leak");
    await w.git(w.repo, "worktree", "add", "-q", "-b", "leak", wt, BR);
    write(wt, { ".build/report.md": "r\n" });
    await w.git(wt, "add", "-f", ".build/report.md");
    await w.git(wt, "commit", "-q", "-m", "chore: leak");
    const r = await w.req(["integrate", ID, "T1", "leak", "feat(web): leak"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("REFUSED build_files");
  });

  it("skips the check on a tree the reviewer recorded, and runs it otherwise", async () => {
    const w = await started();
    const wt = await w.taskBranch("task-a", "a.txt");
    // The reviewer records from a clean worktree whose tree equals the squash result.
    expect((await w.req(["record-pass", ID, "T1"], wt)).out).toContain("RECORDED");
    const failing = { TEAM_CHECK_CMD: "false", TEAM_CHECK_ATTEMPTS: "1" };
    const skipped = await w.req(
      ["integrate", ID, "T1", "task-a", "feat(web): add a"],
      w.repo,
      failing,
    );
    expect(skipped.out).toContain("MERGED");
    expect(skipped.out).toContain("check skipped");

    // Control: with TEAM_ALWAYS_CHECK=1 the same recorded tree is checked, so a failing check stops it.
    const wt2 = await w.taskBranch("task-b", "b.txt");
    await w.req(["record-pass", ID, "T2"], wt2);
    const forced = await w.req(["integrate", ID, "T2", "task-b", "feat(web): add b"], w.repo, {
      ...failing,
      TEAM_ALWAYS_CHECK: "1",
    });
    expect(forced.out).toContain("CHECK_FAILED");
  });

  it("copies the developer's report out of the task worktree before removing it", async () => {
    const w = await started();
    const wt = await w.taskBranch("task-a", "a.txt");
    write(wt, { [`.build/requests/${ID}/reports/T1.md`]: "## Summary\nall done\n" });
    const r = await w.req(["integrate", ID, "T1", "task-a", "feat(web): add a"]);
    expect(r.out).toContain("MERGED");
    expect(
      readFileSync(join(w.repo, ".build", "requests", ID, "reports", "T1.md"), "utf8"),
    ).toContain("all done");
  });

  it("copies the report on a merge with --keep too, and keeps the worktree", async () => {
    const w = await started();
    const wt = await w.taskBranch("task-a", "a.txt");
    write(wt, { [`.build/requests/${ID}/reports/T1.md`]: "## Summary\nkept\n" });
    const r = await w.req(["integrate", ID, "T1", "task-a", "feat(web): add a", "--keep"]);
    expect(r.out).toContain("MERGED");
    expect(r.out).toContain("copied report T1.md");
    expect(
      readFileSync(join(w.repo, ".build", "requests", ID, "reports", "T1.md"), "utf8"),
    ).toContain("kept");
    expect(existsSync(wt)).toBe(true);
  });

  it("takes a work package's task id, and refuses an id that is not a task", async () => {
    const w = await started();
    await w.taskBranch("task-a", "a.txt");
    for (const bad of ["WP-101", "task-1", "T1x", "wp-101-T1", "WP-1-T1"]) {
      expect((await w.req(["integrate", ID, bad, "task-a", "feat(web): add a"])).code, bad).toBe(2);
    }
    const r = await w.req(["integrate", ID, "WP-101-T3", "task-a", "feat(web): add a"]);
    expect(r.out).toContain(`RESULT ${ID}/WP-101-T3 MERGED`);
    expect(await w.git(w.repo, "log", "-1", "--format=%s")).toBe("feat(web): add a [WP-101-T3]");
  });

  it("checks every task id before merging anything", async () => {
    const w = await started();
    await w.taskBranch("task-a", "a.txt");
    await w.taskBranch("task-b", "b.txt");
    const before = await w.head();
    const r = await w.req(["integrate", ID, "T1", "task-a", "feat: a", "task-b", "T2", "feat: b"]);
    expect(r.code).toBe(2);
    expect(r.out).not.toContain("MERGED");
    expect(await w.head()).toBe(before);
    expect(await w.git(w.repo, "branch", "--list", "task-a")).toContain("task-a");
  });

  it("refuses main, a request branch, and a name git would read as an option as task branches", async () => {
    const w = await started();
    await w.git(w.repo, "branch", "build/20260102-other", "main");
    await w.git(w.repo, "update-ref", "refs/heads/-x", "HEAD");
    const before = await w.head();
    for (const br of ["main", "build/20260102-other", "-x"]) {
      const r = await w.req(["integrate", ID, "T1", br, "feat: nope"]);
      expect(r.code, br).toBe(1);
      expect(r.out, br).toContain(`RESULT ${ID}/T1 REFUSED not_a_task_branch`);
    }
    expect(await w.head()).toBe(before);
    expect(await w.gitMaybe(w.repo, "rev-parse", "-q", "--verify", "refs/heads/main")).not.toBe("");
    expect(
      await w.gitMaybe(w.repo, "rev-parse", "-q", "--verify", "refs/heads/build/20260102-other"),
    ).not.toBe("");
  });

  it("refuses a dirty checkout and another branch than build/<id>", async () => {
    const w = await started();
    await w.taskBranch("task-a", "a.txt");
    const before = await w.head();
    writeFileSync(join(w.repo, "stray.txt"), "x\n");
    const dirty = await w.req(["integrate", ID, "T1", "task-a", "feat: a"]);
    expect(dirty.code).toBe(1);
    expect(dirty.out).toContain("REFUSED dirty");
    expect(await w.head()).toBe(before);
    rmSync(join(w.repo, "stray.txt"));
    await w.git(w.repo, "switch", "-q", "main");
    const wrong = await w.req(["integrate", ID, "T1", "task-a", "feat: a"]);
    expect(wrong.out).toContain("REFUSED not_on_request_branch");
    expect(await w.git(w.repo, "rev-parse", BR)).toBe(before);
  });

  it("record-pass refuses a dirty worktree and an id that is not a task", async () => {
    const w = await started();
    const wt = await w.taskBranch("task-a", "a.txt");
    expect((await w.req(["record-pass", ID, "task-1"], wt)).code).toBe(2);
    expect(existsSync(join(w.repo, ".build", "requests", ID, "checked-trees"))).toBe(false);
    writeFileSync(join(wt, "dirty.txt"), "x\n");
    expect((await w.req(["record-pass", ID, "T1"], wt)).out).toContain("REFUSED dirty");
  });
});

describe.concurrent("request.sh integrate lock", () => {
  const lockDir = (w: World) => join(w.repo, ".git", "team-integrate.lock");
  const age = (path: string, minutes: number) => {
    const t = Date.now() / 1000 - minutes * 60;
    utimesSync(path, t, t);
  };
  function plantLock(w: World, pidText: string) {
    mkdirSync(lockDir(w));
    writeFileSync(join(lockDir(w), "pid"), pidText);
  }

  it("takes over a lock whose process is gone, and removes the lock when done", async () => {
    const w = await started();
    await w.taskBranch("task-a", "a.txt");
    const dead = spawnSync("true").pid as number;
    plantLock(w, `${dead}\n`);
    const r = await w.req(["integrate", ID, "T1", "task-a", "feat: a"]);
    expect(r.err).toContain(`Taking over a stale lock from process ${dead}`);
    expect(r.out).toContain("MERGED");
    expect(existsSync(lockDir(w))).toBe(false);
  });

  it("waits for a live holder and gives up with LOCK_TIMEOUT, leaving its lock alone", async () => {
    const w = await started();
    await w.taskBranch("task-a", "a.txt");
    plantLock(w, `${process.pid}\n`);
    const r = await w.req(["integrate", ID, "T1", "task-a", "feat: a"], w.repo, {
      TEAM_LOCK_TIMEOUT_SEC: "1",
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`RESULT ${ID}/T1 LOCK_TIMEOUT`);
    expect(readFileSync(join(lockDir(w), "pid"), "utf8")).toBe(`${process.pid}\n`);
  });

  it("takes over when the pid now belongs to another process, or the pid file stayed empty", async () => {
    const w = await started();
    await w.taskBranch("task-a", "a.txt");
    await w.taskBranch("task-b", "b.txt");
    // A live pid whose start time differs from the one recorded: the number was reused after a reboot.
    plantLock(w, `${process.pid}\nThu Jan  1 00:00:00 1970\n`);
    expect((await w.req(["integrate", ID, "T1", "task-a", "feat: a"])).out).toContain("MERGED");
    // A crash between making the lock and writing the pid, a while ago; plus a takeover mark left by a crash.
    plantLock(w, "");
    mkdirSync(`${lockDir(w)}.takeover`);
    age(`${lockDir(w)}.takeover`, 5);
    age(lockDir(w), 5);
    expect((await w.req(["integrate", ID, "T2", "task-b", "feat: b"])).out).toContain("MERGED");
  });

  it("never removes a lock that another process took over meanwhile", async () => {
    const w = await started();
    await w.taskBranch("task-a", "a.txt");
    // The check runs inside the lock; it plays another process that took the lock over.
    const r = await w.req(["integrate", ID, "T1", "task-a", "feat: a"], w.repo, {
      TEAM_CHECK_CMD: `printf '4242\\n' > '${join(lockDir(w), "pid")}'`,
    });
    expect(r.out).toContain("MERGED");
    expect(readFileSync(join(lockDir(w), "pid"), "utf8")).toBe("4242\n");
  });
});

describe.concurrent("request.sh cleanup", () => {
  it("never touches main or a request branch", async () => {
    const w = await started();
    await w.git(w.repo, "branch", "build/20260102-other", "main");
    const r = await w.req(["cleanup", ID, "main", "build/20260102-other"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("skipped main: not a task branch");
    expect(r.out).toContain("skipped build/20260102-other: not a task branch");
    expect(await w.git(w.repo, "branch", "--list", "build/20260102-other")).toContain(
      "build/20260102-other",
    );
    expect(await w.git(w.repo, "branch", "--list", "main")).toContain("main");
  });

  it("copies the report but keeps a worktree with uncommitted work, unless --force", async () => {
    const w = await started();
    const wt = await w.taskBranch("task-a", "a.txt");
    write(wt, { [`.build/requests/${ID}/reports/T1.md`]: "## Summary\nr\n", "wip.txt": "wip\n" });
    const kept = await w.req(["cleanup", ID, "task-a"]);
    expect(kept.out).toContain("copied report T1.md");
    expect(kept.out).toContain("skipped task-a: its worktree has uncommitted work");
    expect(existsSync(join(wt, "wip.txt"))).toBe(true);
    expect(await w.git(w.repo, "branch", "--list", "task-a")).toContain("task-a");
    expect(existsSync(join(w.repo, ".build", "requests", ID, "reports", "T1.md"))).toBe(true);

    const forced = await w.req(["cleanup", ID, "task-a", "--force"]);
    expect(forced.out).toContain(`removed worktree ${wt}`);
    expect(existsSync(wt)).toBe(false);
    expect(await w.git(w.repo, "branch", "--list", "task-a")).toBe("");
  });

  it("keeps a dirty worktree after integrate too, and skips the current checkout", async () => {
    const w = await started();
    const wt = await w.taskBranch("task-a", "a.txt");
    writeFileSync(join(wt, "wip.txt"), "wip\n");
    const r = await w.req(["integrate", ID, "T1", "task-a", "feat: a"]);
    expect(r.out).toContain("MERGED");
    expect(r.out).toContain("skipped task-a: its worktree has uncommitted work");
    expect(existsSync(join(wt, "wip.txt"))).toBe(true);

    await w.git(w.repo, "switch", "-q", "-c", "task-here");
    const here = await w.req(["cleanup", ID, "task-here"]);
    expect(here.out).toContain("skipped task-here: it is the current checkout");
    expect(await w.branchNow()).toBe("task-here");
  });
});

describe.concurrent("request.sh pr", () => {
  async function prWorld() {
    const w = await withTask();
    const body = join(w.tmp, "pr.md");
    writeFileSync(body, "## Summary\nbody\n");
    const pr = (more: Record<string, string> = {}) =>
      w.req(["pr", ID, "--title", "feat(web): add a", "--body-file", body], w.repo, more);
    return { w, body, pr };
  }

  it("pushes only build/<id> and never main (dry run shows the commands)", async () => {
    const { w, pr } = await prWorld();
    await w.taskBranch("task-b", "b.txt");
    // Merged but not pushed (dry run), so the dry-run pr has something to push.
    const merged = await w.req(["integrate", ID, "T2", "task-b", "feat: b"], w.repo, {
      TEAM_DRY_RUN: "1",
    });
    expect(merged.out).toContain("MERGED");
    const r = await pr({ TEAM_DRY_RUN: "1" });
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      `DRY-RUN git push -u origin refs/heads/build/${ID}:refs/heads/build/${ID}`,
    );
    expect(r.out).not.toContain("refs/heads/main");
    expect(r.out).toContain("DRY_RUN");
    expect(w.ghCalls()).toBe("");
  });

  it("refuses a bad title and a dirty checkout, and reports NO_REMOTE without an origin", async () => {
    const { w, body, pr } = await prWorld();
    expect((await w.req(["pr", ID, "--title", "add a", "--body-file", body])).code).toBe(2);
    writeFileSync(join(w.repo, "stray.txt"), "x\n");
    expect((await pr()).out).toContain(`RESULT ${ID} REFUSED dirty`);
    rmSync(join(w.repo, "stray.txt"));
    await w.git(w.repo, "remote", "remove", "origin");
    const r = await pr();
    expect(r.code).toBe(1);
    expect(r.out).toContain("NO_REMOTE");
  });

  const count = (text: string, part: string) => text.split(part).length - 1;

  it.each([
    ["release", "pr_not_into_main"],
    [null, "no_pr_base"],
  ])("does not edit an open pull request with base %j, and says %s", async (base, word) => {
    const { w, pr } = await prWorld();
    const r = await pr({ STUB_GH_VIEW: view("OPEN", "", base) });
    expect([r.code, r.out.split("\n").at(-2)]).toEqual([1, `RESULT ${ID} REFUSED ${word}`]);
    expect(r.err).toContain("Change its base to main on GitHub");
    expect(w.ghCalls()).toContain("pr view");
    expect(count(w.ghCalls(), "pr view")).toBe(1);
    expect(w.ghCalls()).not.toContain("pr edit");
    expect(w.ghCalls()).not.toContain("pr create");
    expect(w.meta()).not.toContain("status=pr_open");
  });

  it("opens a new pull request into main when the last one was merged into another branch", async () => {
    const { w, pr } = await prWorld();
    const r = await pr({ STUB_GH_VIEW: view("MERGED", "", "release") });
    expect(r.out).toContain(`RESULT ${ID} PR_OPEN ${PR_URL}`);
    expect(w.ghCalls()).toContain(`pr create --base main --head ${BR}`);
    expect(w.ghCalls()).toContain(`pr view ${BR} --json url,state,baseRefName\n`);
    expect(count(w.ghCalls(), "pr view")).toBe(1);
  });

  it("merges a moved origin/main (no rebase, no force push), pushes and opens the PR, then updates it", async () => {
    const { w, pr } = await prWorld();
    const mainSha = await w.pushMain({ "m.txt": "main\n" });
    const before = await w.head();
    const r = await pr();
    expect(r.code).toBe(0);
    expect(r.out).toContain(`RESULT ${ID} PR_OPEN ${PR_URL}`);
    expect(await w.isAncestor(mainSha, "HEAD")).toBe(true);
    expect(await w.isAncestor(before, "HEAD")).toBe(true);
    expect(r.err).not.toContain("forced update");
    expect(await w.remoteSha(BR)).toBe(await w.head());
    expect(w.meta()).toContain("status=pr_open\n");
    expect(w.ghCalls()).toContain(`pr create --base main --head ${BR}`);

    const again = await pr({ STUB_GH_VIEW: view("OPEN") });
    expect(again.out).toContain(`RESULT ${ID} PR_OPEN ${PR_URL}`);
    expect(w.ghCalls()).toContain(`pr edit ${BR}`);
  });

  it("stops at a conflict with main: CONFLICT_FILE lines, no merge in progress, HEAD unchanged", async () => {
    const { w, pr } = await prWorld();
    await w.pushMain({ "a.txt": "main's\n" });
    const before = await w.head();
    const r = await pr();
    expect(r.code).toBe(1);
    expect(r.out).toContain("CONFLICT_FILE a.txt");
    expect(r.out).toContain(`RESULT ${ID} CONFLICT`);
    expect(await w.head()).toBe(before);
    expect(existsSync(join(w.repo, ".git", "MERGE_HEAD"))).toBe(false);
    expect(await w.git(w.repo, "status", "--porcelain")).toBe("");
    expect(w.ghCalls()).toBe("");
  });

  it("resets its merge when the check fails", async () => {
    const { w, pr } = await prWorld();
    await w.pushMain({ "m.txt": "main\n" });
    const before = await w.head();
    const r = await pr({ TEAM_CHECK_CMD: "false", TEAM_CHECK_ATTEMPTS: "1" });
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      `RESULT ${ID} CHECK_FAILED ${join(w.repo, ".build", "requests", ID, "logs", "pr.log")}`,
    );
    expect(await w.head()).toBe(before);
  });

  it("says REMOTE_DIVERGED before the check when origin has someone else's commit, and never overwrites it", async () => {
    const { w, pr } = await prWorld();
    const other = await w.clone("other");
    await w.git(other, "switch", "-q", BR);
    const theirs = await w.commit(other, { "theirs.txt": "t\n" }, "feat: theirs");
    await w.git(other, "push", "-q", "origin", BR);
    // Our next merge cannot be pushed over theirs: integrate says so and still merges.
    await w.taskBranch("task-b", "b.txt");
    const merged = await w.req(["integrate", ID, "T2", "task-b", "feat: b"]);
    expect(merged.out).toContain("MERGED");
    expect(merged.err).toContain(`${BR} was not pushed`);
    expect(await w.remoteSha(BR)).toBe(theirs);

    const marker = join(w.tmp, "check-ran");
    // Always check: integrate recorded this tree, which would skip the check anyway.
    const r = await pr({ TEAM_CHECK_CMD: `touch '${marker}'`, TEAM_ALWAYS_CHECK: "1" });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`RESULT ${ID} REMOTE_DIVERGED`);
    expect(existsSync(marker)).toBe(false);
    expect((await w.req(["push", ID])).out).toContain(`RESULT ${ID} REMOTE_DIVERGED`);
    expect(await w.remoteSha(BR)).toBe(theirs);
  });
});

/** A commit on origin's build/<id> that the builder's checkout does not have. Returns its id. */
async function onGitHub(w: World, how: "a plain commit" | "Update branch") {
  if (how === "Update branch") await w.pushMain({ "m.txt": "main\n" });
  const github = await w.clone(`github-${how.replace(/ /g, "-")}`);
  await w.git(github, "switch", "-q", BR);
  if (how === "Update branch") await w.git(github, "merge", "-q", "--no-edit", "origin/main");
  else await w.commit(github, { "theirs.txt": "x\n" }, "feat: theirs");
  await w.git(github, "push", "-q", "origin", BR);
  return w.head(github);
}

/** The arguments of `pr`, with a body file in the world's own folder. */
function prArgs(w: World, ...more: string[]) {
  const body = join(w.tmp, "body.md");
  writeFileSync(body, "text\n");
  return ["pr", ID, "--title", "feat: a", "--body-file", body, ...more];
}

describe.concurrent("request.sh pr without --commit, when origin is ahead", () => {
  it.each(["a plain commit", "Update branch"] as const)(
    "fast-forwards to %s there, pushes the branch and opens the pull request",
    async (how) => {
      const w = await withTask();
      const theirs = await onGitHub(w, how);
      const r = await w.req(prArgs(w));
      expect(r.out, r.err).toContain(`RESULT ${ID} PR_OPEN ${PR_URL}`);
      expect(await w.head()).toBe(theirs);
      expect(await w.remoteSha(BR)).toBe(theirs);
    },
  );
});

/**
 * A program of the test's own, first on PATH: `body` runs before the real `name`, which it can call
 * as "$REAL". `once <cmd>` in it runs <cmd> the first time only.
 */
async function wrapper(w: World, name: string, body: string[]) {
  const real = (await exec("bash", ["-c", `command -v ${name}`], w.tmp, w.env())).out.trim();
  if (real === "") throw new Error(`there is no ${name} to wrap`);
  const dir = join(w.tmp, `wrap-${name}`);
  mkdirSync(dir);
  const once = `once() { [ -e '${dir}/done' ] && return 0; : > '${dir}/done'; "$@" >&2; }`;
  const lines = ["#!/usr/bin/env bash", `REAL='${real}'`, once, ...body, 'exec "$REAL" "$@"', ""];
  writeFileSync(join(dir, name), lines.join("\n"));
  chmodSync(join(dir, name), 0o755);
  return { PATH: `${dir}:${w.env().PATH}` };
}

const COMMIT_NOW = "commit -q --allow-empty -m 'feat: meanwhile'";

/** A check that leaves a mark, and whether it ran. */
function marked(w: World) {
  const mark = join(w.tmp, "check-ran");
  return { env: { TEAM_CHECK_CMD: `touch '${mark}'` }, ran: () => existsSync(mark) };
}

const trees = (w: World) => {
  const file = join(w.repo, ".build", "requests", ID, "checked-trees");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};

describe.concurrent("request.sh pr --commit", () => {
  it("exits 2 for anything but a full commit id, before anything changes", async () => {
    const w = await withTask();
    await w.pushMain({ "m.txt": "main\n" });
    const head = await w.head();
    const origin = await w.remoteSha(BR);
    const check = marked(w);
    const bad = ["", head.slice(0, 39), `${head}0`, "HEAD", BR, "g".repeat(40), `${head}\nx`];
    for (const more of [["--commit"], ...bad.map((value) => ["--commit", value])]) {
      const r = await w.req(prArgs(w, ...more), w.repo, check.env);
      expect(r.code, JSON.stringify(more)).toBe(2);
      expect(r.out, JSON.stringify(more)).toBe("");
    }
    expect(await w.head()).toBe(head);
    expect(await w.remoteSha(BR)).toBe(origin);
    expect(check.ran()).toBe(false);
    expect(w.ghCalls()).toBe("");
    // Control: the whole id is taken, also in capitals.
    const r = await w.req(prArgs(w, "--commit", head.toUpperCase()), w.repo, check.env);
    expect(r.out, r.err).toContain(`RESULT ${ID} PR_OPEN ${PR_URL}`);
    expect(check.ran()).toBe(true);
  });

  it("names the option and what it refuses in the usage text", async () => {
    const w = await world();
    const usage = (await w.req(["--help"])).out;
    for (const words of ["[--commit <full commit id>]", "origin_ahead", "branch_moved, dirty"]) {
      expect(usage).toContain(words);
    }
  });

  it.each([
    ["nothing changed", "true", `PR_OPEN ${PR_URL}`],
    ["a commit was made", `"$REAL_GIT" ${COMMIT_NOW}`, "REFUSED branch_moved"],
    ["a file was written", "touch stray.txt", "REFUSED dirty"],
    ["another branch was taken", `"$REAL_GIT" switch -q -c other`, "REFUSED not_on_request_branch"],
  ])("looks again once it has the lock: %s while it waited", async (_, change, answer) => {
    const w = await withTask();
    const head = await w.head();
    const origin = await w.remoteSha(BR);
    await w.pushMain({ "m.txt": "main\n" });
    const lock = join(w.repo, ".git", "team-integrate.lock");
    mkdirSync(lock);
    // A live owner: this test. The wrapped `sleep` of the wait makes the change and frees the lock.
    writeFileSync(join(lock, "pid"), `${process.pid}\n`);
    const env = await wrapper(w, "sleep", [
      "REAL_GIT=git",
      `once ${change.split(" ")[0] === "true" ? "true" : `eval ${JSON.stringify(change)}`}`,
      `rm -rf '${lock}'`,
      "exit 0",
    ]);
    const check = marked(w);
    const r = await w.req(prArgs(w, "--commit", head), w.repo, { ...env, ...check.env });
    expect(r.out, r.err).toContain(`RESULT ${ID} ${answer}`);
    if (answer.startsWith("REFUSED")) {
      expect(check.ran()).toBe(false);
      expect(await w.remoteSha(BR)).toBe(origin);
      expect(w.ghCalls()).toBe("");
      // It stopped before the merge of main.
      expect(await w.git(w.repo, "rev-list", "--merges", "HEAD")).toBe("");
    }
  });

  it.each(["a plain commit", "Update branch"] as const)(
    "refuses %s on origin and neither moves, checks nor pushes anything",
    async (how) => {
      const w = await withTask();
      const head = await w.head();
      const theirs = await onGitHub(w, how);
      const check = marked(w);
      const r = await w.req(prArgs(w, "--commit", head), w.repo, check.env);
      expect(r.code).toBe(1);
      expect(r.out).toContain(`RESULT ${ID} REFUSED origin_ahead`);
      const advice = r.err.split("\n").find((line) => line.includes("request.sh sync"));
      expect(advice).toContain(`request.sh sync ${ID}, then publish again`);
      expect(advice?.length).toBeLessThanOrEqual(200);
      expect(await w.head()).toBe(head);
      expect(await w.remoteSha(BR)).toBe(theirs);
      expect(check.ran()).toBe(false);
      expect(w.ghCalls()).toBe("");
    },
  );

  it("refuses origin's old head after next, although this checkout pushed it last", async () => {
    const w = await withTask();
    const old = await w.head();
    await w.pushMain({ "a.txt": "x\n" });
    expect((await w.req(["next", ID], w.repo, { STUB_GH_VIEW: view("MERGED", old) })).code).toBe(0);
    const head = await w.commit(w.repo, { "b.txt": "b\n" });
    expect(w.lastPush()).toBe(old);
    const r = await w.req(prArgs(w, "--commit", head));
    expect(r.out, r.err).toContain(`RESULT ${ID} REFUSED origin_ahead`);
    expect(await w.remoteSha(BR)).toBe(old);
    // Without the option it replaces its own last push, as before.
    const plain = await w.req(prArgs(w));
    expect(plain.out, plain.err).toContain("PR_OPEN");
    expect(await w.remoteSha(BR)).toBe(head);
  });

  it("pushes the checked merge of a newer main, and remembers that id", async () => {
    const w = await withTask();
    const head = await w.head();
    const mainSha = await w.pushMain({ "m.txt": "main\n" });
    const r = await w.req(prArgs(w, "--commit", head));
    expect(r.out, r.err).toContain(`RESULT ${ID} PR_OPEN ${PR_URL}`);
    const pushed = await w.remoteSha(BR);
    expect(await w.git(w.repo, "rev-parse", `${pushed}^@`)).toBe(`${head}\n${mainSha}`);
    expect(pushed).toBe(await w.head());
    expect(w.lastPush()).toBe(pushed);
    expect(trees(w)).toContain(await w.git(w.repo, "rev-parse", `${pushed}^{tree}`));
  });

  const MERGE = '"merge -q --no-edit refs/remotes/origin/main"';
  it.each([
    [
      "whose first parent is not the judged commit",
      true,
      [`[ "$*" = ${MERGE} ] && once "$REAL" ${COMMIT_NOW}`],
    ],
    [
      "whose second parent is not the fetched main",
      true,
      [
        `if [ "$*" = ${MERGE} ]; then`,
        `  newer=$("$REAL" commit-tree -p refs/remotes/origin/main -m newer 'refs/remotes/origin/main^{tree}')`,
        `  once "$REAL" update-ref refs/remotes/origin/main "$newer"`,
        "fi",
      ],
    ],
    [
      "that was not needed, after a commit made just before",
      false,
      [
        `[ "$*" = "merge-base --is-ancestor refs/remotes/origin/main HEAD" ] && once "$REAL" ${COMMIT_NOW}`,
      ],
    ],
  ])("refuses, before the check, a merge %s", async (_, moved, body) => {
    const w = await withTask();
    // A tree that no check has seen, so that a check would run.
    const head = await w.commit(w.repo, { "b.txt": "b\n" });
    const origin = await w.remoteSha(BR);
    if (moved) await w.pushMain({ "m.txt": "main\n" });
    const check = marked(w);
    const env = { ...(await wrapper(w, "git", body)), ...check.env };
    const r = await w.req(prArgs(w, "--commit", head), w.repo, env);
    expect(r.out, r.err).toContain(`RESULT ${ID} REFUSED branch_moved`);
    expect(check.ran()).toBe(false);
    expect(await w.remoteSha(BR)).toBe(origin);
    expect(w.ghCalls()).toBe("");
  });

  it.each([
    ["a commit", `git ${COMMIT_NOW}`],
    ["a new file", "echo x > stray.txt"],
    ["another branch", "git switch -q -c other"],
  ])("refuses after a check that left %s, pushes nothing and records no tree", async (_, check) => {
    const w = await withTask();
    const head = await w.head();
    const origin = await w.remoteSha(BR);
    await w.pushMain({ "m.txt": "main\n" });
    const before = trees(w);
    const r = await w.req(prArgs(w, "--commit", head), w.repo, { TEAM_CHECK_CMD: check });
    expect(r.out, r.err).toContain(`RESULT ${ID} REFUSED branch_moved`);
    expect(await w.remoteSha(BR)).toBe(origin);
    expect(w.ghCalls()).toBe("");
    expect(trees(w)).toBe(before);
  });

  it("refuses a commit made while a recorded tree was skipped", async () => {
    const w = await withTask();
    const head = await w.head();
    const origin = await w.remoteSha(BR);
    expect((await w.req(["record-pass", ID, "T9"])).out).toContain("RECORDED");
    const env = await wrapper(w, "git", [
      `[ "$*" = "rev-parse ${head}^{tree}" ] && once "$REAL" ${COMMIT_NOW}`,
    ]);
    const check = marked(w);
    const r = await w.req(prArgs(w, "--commit", head), w.repo, { ...env, ...check.env });
    expect(r.out, r.err).toContain(`RESULT ${ID} REFUSED branch_moved`);
    expect(check.ran()).toBe(false);
    expect(readFileSync(join(w.repo, ".build", "requests", ID, "log"), "utf8")).toContain(
      "pr check_skipped",
    );
    expect(await w.remoteSha(BR)).toBe(origin);
    expect(w.ghCalls()).toBe("");
  });

  it("pushes the checked commit by its id, not what the branch holds by then", async () => {
    const w = await withTask();
    await w.pushMain({ "m.txt": "main\n" });
    const env = await wrapper(w, "git", [`[ "$1" = push ] && once "$REAL" ${COMMIT_NOW}`]);
    const r = await w.req(prArgs(w, "--commit", await w.head()), w.repo, env);
    expect(r.out, r.err).toContain("PR_OPEN");
    // Control: the branch did move on.
    expect(await w.git(w.repo, "log", "-1", "--format=%s")).toBe("feat: meanwhile");
    expect(await w.remoteSha(BR)).toBe(await w.git(w.repo, "rev-parse", "HEAD^"));
  });

  it("overwrites nothing and opens no pull request when origin moved since the fetch", async () => {
    const w = await withTask();
    const head = await w.head();
    await w.pushMain({ "m.txt": "main\n" });
    const other = await w.clone("other");
    await w.git(other, "switch", "-q", BR);
    const theirs = await w.commit(other, { "theirs.txt": "x\n" });
    const env = { TEAM_CHECK_CMD: `git -C '${other}' push -q origin ${BR}` };
    const r = await w.req(prArgs(w, "--commit", head), w.repo, env);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`RESULT ${ID} PUSH_FAILED`);
    expect(await w.remoteSha(BR)).toBe(theirs);
    expect(w.lastPush()).toBe(head);
    expect(w.ghCalls()).toBe("");
  });

  it("prints the push of the id with TEAM_DRY_RUN=1 and changes nothing on origin", async () => {
    const w = await withTask();
    const origin = await w.remoteSha(BR);
    const head = await w.commit(w.repo, { "b.txt": "b\n" });
    const r = await w.req(prArgs(w, "--commit", head), w.repo, { TEAM_DRY_RUN: "1" });
    expect(r.out, r.err).toContain(`DRY-RUN git push origin ${head}:refs/heads/${BR}\n`);
    expect(r.out).toContain(`RESULT ${ID} DRY_RUN`);
    expect(await w.remoteSha(BR)).toBe(origin);
    expect(w.lastPush()).toBe(origin);
  });
});

const MERGE_MAIN = "merge -q --no-edit refs/remotes/origin/main";

describe.concurrent("request.sh pr --commit: what the merge of main holds", () => {
  const REBUILD = "echo rebuilt > pnpm-lock.yaml";

  /** The lockfile conflicts with a newer main, so merge_main rebuilds it and commits. */
  async function lockfileConflict(files: Record<string, string> = {}) {
    const w = await withTask();
    const head = await w.commit(w.repo, { "pnpm-lock.yaml": "ours\n", ...files });
    const mainSha = await w.pushMain({ "pnpm-lock.yaml": "theirs\n" });
    return { w, head, mainSha, origin: await w.remoteSha(BR) };
  }

  it("publishes the merge with the rebuilt lockfile (control)", async () => {
    const { w, head, mainSha } = await lockfileConflict();
    const r = await w.req(prArgs(w, "--commit", head), w.repo, { TEAM_LOCKFILE_CMD: REBUILD });
    expect(r.out, r.err).toContain(`RESULT ${ID} PR_OPEN ${PR_URL}`);
    const pushed = await w.remoteSha(BR);
    expect(await w.git(w.repo, "rev-parse", `${pushed}^@`)).toBe(`${head}\n${mainSha}`);
    expect(await w.git(w.repo, "show", `${pushed}:pnpm-lock.yaml`)).toBe("rebuilt");
  });

  const gitlink = 'git update-index --add --cacheinfo "160000,$(git rev-parse HEAD),sub"';
  const hidden = '[submodule "sub"]\n\tpath = sub\n\turl = ./nowhere\n\tignore = all\n';
  it.each<[string, string, Record<string, string>]>([
    ["a new file", "echo x > extra.txt && git add extra.txt", {}],
    ["a changed file", "echo changed > a.txt && git add a.txt", {}],
    ["a submodule that .gitmodules hides", `mkdir sub && ${gitlink}`, { ".gitmodules": hidden }],
  ])(
    "refuses, before the check, %s staged while the lockfile was rebuilt",
    async (_, stage, files) => {
      const { w, head, origin } = await lockfileConflict(files);
      const check = marked(w);
      const env = { ...check.env, TEAM_LOCKFILE_CMD: `${REBUILD} && ${stage}` };
      const r = await w.req(prArgs(w, "--commit", head), w.repo, env);
      expect(r.out, r.err).toContain(`RESULT ${ID} REFUSED branch_moved`);
      expect(check.ran()).toBe(false);
      expect(await w.remoteSha(BR)).toBe(origin);
      expect(w.ghCalls()).toBe("");
    },
  );

  it("refuses a merge that committed a conflict in another file as git wrote it", async () => {
    const w = await withTask();
    const head = await w.head();
    const origin = await w.remoteSha(BR);
    await w.pushMain({ "a.txt": "theirs\n" });
    const env = await wrapper(w, "git", [
      `if [ "$*" = "${MERGE_MAIN}" ]; then`,
      `  tree=$("$REAL" merge-tree --write-tree ${head} "$("$REAL" rev-parse refs/remotes/origin/main)" | head -1)`,
      `  made=$("$REAL" commit-tree "$tree" -p HEAD -p refs/remotes/origin/main -m merge)`,
      `  "$REAL" reset -q --hard "$made"; exit 0`,
      "fi",
    ]);
    const r = await w.req(prArgs(w, "--commit", head), w.repo, env);
    expect(r.out, r.err).toContain(`RESULT ${ID} REFUSED branch_moved`);
    expect(await w.remoteSha(BR)).toBe(origin);
  });

  it("is not moved by a replace ref that shows a clean merge in place of the real one", async () => {
    const w = await withTask();
    const head = await w.head();
    const origin = await w.remoteSha(BR);
    await w.pushMain({ "m.txt": "main\n" });
    const env = await wrapper(w, "git", [
      `if [ "$*" = "${MERGE_MAIN}" ]; then`,
      `  "$REAL" "$@" || exit 1`,
      `  clean=$("$REAL" rev-parse HEAD)`,
      "  echo x > extra.txt",
      `  "$REAL" add extra.txt && "$REAL" commit -q --amend --no-edit`,
      `  "$REAL" replace HEAD "$clean"`,
      `  "$REAL" reset -q && rm extra.txt; exit 0`,
      "fi",
    ]);
    const r = await w.req(prArgs(w, "--commit", head), w.repo, env);
    expect(r.out, r.err).toContain(`RESULT ${ID} REFUSED branch_moved`);
    expect(await w.remoteSha(BR)).toBe(origin);
  });
});

describe.concurrent("request.sh: a merge of main that git does not start", () => {
  const argsFor = async (w: World, how: string) =>
    how === "sync"
      ? ["sync", ID]
      : prArgs(w, ...(how === "pr --commit" ? ["--commit", await w.head()] : []));

  it.each(["sync", "pr", "pr --commit"])(
    "%s resets nothing when an edit made meanwhile is in the way, and says why",
    async (how) => {
      const w = await withTask();
      await w.pushMain({ "README.md": "theirs\n" });
      const head = await w.head();
      const env = await wrapper(w, "git", [
        `if [ "$*" = "${MERGE_MAIN}" ]; then`,
        "  echo edited > README.md",
        `  echo new > staged.txt && "$REAL" add staged.txt`,
        "fi",
      ]);
      const check = marked(w);
      const r = await w.req(await argsFor(w, how), w.repo, { ...env, ...check.env });
      expect(r.code).toBe(1);
      expect(r.out, r.err).toContain(`RESULT ${ID} REFUSED dirty`);
      expect(r.err).toContain("would be overwritten by merge");
      expect(r.err).toContain("Nothing was reset");
      expect(readFileSync(join(w.repo, "README.md"), "utf8")).toBe("edited\n");
      expect(await w.git(w.repo, "status", "--porcelain")).toBe("M README.md\nA  staged.txt");
      expect(await w.head()).toBe(head);
      expect(check.ran()).toBe(false);
      expect(w.ghCalls()).toBe("");
    },
  );

  it.each(["sync", "pr"])(
    "%s says FAILED merge, not CONFLICT, when nothing is uncommitted",
    async (how) => {
      const w = await withTask();
      await w.pushMain({ "m.txt": "main\n" });
      const env = await wrapper(w, "git", [
        `[ "$*" = "${MERGE_MAIN}" ] && { echo "made-up: git would not" >&2; exit 128; }`,
      ]);
      const r = await w.req(await argsFor(w, how), w.repo, env);
      expect(r.out, r.err).toContain(`RESULT ${ID} FAILED merge`);
      expect(r.err).toContain("made-up: git would not");
      expect(w.ghCalls()).toBe("");
    },
  );
});

describe.concurrent("request.sh: a failed check loses no work", () => {
  const failing = (before: string) => ({
    TEAM_CHECK_CMD: `${before}; false`,
    TEAM_CHECK_ATTEMPTS: "1",
  });
  const run = async (w: World, how: string, env: Record<string, string>) => {
    const pinned = how === "pr --commit" ? ["--commit", await w.head()] : [];
    const args = how === "sync" ? ["sync", ID] : prArgs(w, ...pinned);
    const r = await w.req(args, w.repo, env);
    expect(r.out, r.err).toContain(`RESULT ${ID} CHECK_FAILED`);
    return r;
  };

  it.each(["pr", "pr --commit", "sync"])(
    "%s keeps a commit made during a check that fails",
    async (how) => {
      const w = await withTask();
      await w.pushMain({ "m.txt": "main\n" });
      const origin = await w.remoteSha(BR);
      const r = await run(w, how, failing(`git ${COMMIT_NOW}`));
      expect(await w.git(w.repo, "log", "-1", "--format=%s")).toBe("feat: meanwhile");
      expect(r.err).toContain("left as it is");
      expect(await w.remoteSha(BR)).toBe(origin);
    },
  );

  it.each(["pr", "pr --commit"])(
    "%s keeps that commit also when main had not moved",
    async (how) => {
      const w = await withTask();
      // A tree that no check has seen: otherwise there would be no check to fail.
      await w.commit(w.repo, { "b.txt": "b\n" });
      const r = await run(w, how, failing(`git ${COMMIT_NOW}`));
      expect(await w.git(w.repo, "log", "-1", "--format=%s")).toBe("feat: meanwhile");
      expect(r.err).toContain("left as it is");
    },
  );

  it.each(["pr", "pr --commit", "sync"])(
    "%s moves no branch that the check switched to",
    async (how) => {
      const w = await withTask();
      const mainSha = await w.pushMain({ "m.txt": "main\n" });
      const r = await run(w, how, failing("git switch -q -c other"));
      expect(await w.branchNow()).toBe("other");
      expect(await w.git(w.repo, "rev-parse", "HEAD^2")).toBe(mainSha);
      expect(r.err).toContain("left as it is");
    },
  );

  it.each(["pr", "pr --commit", "sync"])(
    "%s keeps an uncommitted edit and still takes its merge back",
    async (how) => {
      const w = await withTask();
      await w.pushMain({ "m.txt": "main\n" });
      const head = await w.head();
      const r = await run(w, how, failing("echo edited > README.md"));
      expect(await w.head()).toBe(head);
      expect(readFileSync(join(w.repo, "README.md"), "utf8")).toBe("edited\n");
      expect(r.err).not.toContain("left as it is");
    },
  );

  it.each(["pr", "pr --commit", "sync"])(
    "%s leaves the merge when the edit is in a file it brought in, and says so",
    async (how) => {
      const w = await withTask();
      const mainSha = await w.pushMain({ "m.txt": "main\n" });
      const r = await run(w, how, failing("echo edited > m.txt"));
      expect(await w.git(w.repo, "rev-parse", "HEAD^2")).toBe(mainSha);
      expect(readFileSync(join(w.repo, "m.txt"), "utf8")).toBe("edited\n");
      expect(r.err).toContain("left as it is");
    },
  );
});

describe.concurrent("request.sh integrate: undoing a failed merge loses no work", () => {
  const TITLE = "feat(web): add a";
  const integrate = (w: World, env: Record<string, string> = {}, task = "T1", br = "task-a") =>
    w.req(["integrate", ID, task, br, TITLE, "--keep"], w.repo, env);
  const failing = (before: string) => ({
    TEAM_CHECK_CMD: `${before}; false`,
    TEAM_CHECK_ATTEMPTS: "1",
  });
  const commitFile = (file: string) =>
    `echo other > ${file} && git add ${file} && git commit -qm 'feat: meanwhile'`;
  const readme = (w: World) => readFileSync(join(w.repo, "README.md"), "utf8");
  const resets = (w: World) =>
    readFileSync(join(w.repo, ".build", "requests", ID, "resets"), "utf8").trim();
  const rebasing = (w: World) =>
    existsSync(join(w.repo, ".git", "rebase-merge")) ||
    existsSync(join(w.repo, ".git", "rebase-apply"));
  const answered = (w: World, r: Ran) => {
    expect(r.code).toBe(1);
    expect(r.out, r.err).toContain(
      `RESULT ${ID}/T1 CHECK_FAILED ${join(w.repo, ".build", "requests", ID, "logs", "integrate-T1.log")}`,
    );
  };
  const ready = async () => {
    const w = await started();
    await w.taskBranch("task-a", "a.txt");
    return { w, pre: await w.head(), origin: await w.remoteSha(BR) };
  };

  it("takes out only its own commit from under one made during the check", async () => {
    const { w, pre, origin } = await ready();
    // Settings that would make a plain rebase move other branches too.
    await w.git(w.repo, "config", "rebase.updateRefs", "true");
    const r = await integrate(w, failing(`${commitFile("n.txt")} && git branch mark`));
    answered(w, r);
    expect(await w.git(w.repo, "log", "-1", "--format=%s")).toBe("feat: meanwhile");
    expect(await w.git(w.repo, "rev-parse", "HEAD^")).toBe(pre);
    expect(existsSync(join(w.repo, "n.txt"))).toBe(true);
    expect(existsSync(join(w.repo, "a.txt"))).toBe(false);
    expect(await w.git(w.repo, "rev-parse", "mark^")).toBe(resets(w));
    expect(await w.remoteSha(BR)).toBe(origin);
    expect(r.err).not.toContain("still on");
    expect((await integrate(w)).out).toContain("MERGED");
  });

  it.each([
    ["a commit that changes the task's own file", commitFile("a.txt"), "hello\n"],
    ["a commit and an edit", `${commitFile("n.txt")} && echo edited > README.md`, "edited\n"],
    [
      "a merge commit",
      "git switch -qc side && git commit -q --allow-empty -m side && git switch -q - && git merge -q --no-ff -m 'feat: meanwhile' side",
      "hello\n",
    ],
  ])("changes nothing and says what to do after %s", async (_, during, content) => {
    const { w, pre, origin } = await ready();
    await w.git(w.repo, "config", "rebase.autoStash", "true");
    const r = await integrate(w, failing(during));
    answered(w, r);
    const sha = resets(w);
    expect(await w.git(w.repo, "log", "-1", "--format=%s")).toBe("feat: meanwhile");
    expect(await w.git(w.repo, "rev-parse", "HEAD^")).toBe(sha);
    expect(readme(w)).toBe(content);
    expect(rebasing(w)).toBe(false);
    expect(await w.branchNow()).toBe(BR);
    expect(await w.remoteSha(BR)).toBe(origin);
    expect(r.err).toContain(`${sha} is still on ${BR}`);
    expect(r.err).toContain("nothing was thrown away");
    expect(r.err).toContain(`git rebase --onto ${pre} ${sha}`);
  });

  it("does not take a merge it left for the reset trap, and its command keeps only the other commit", async () => {
    const { w, pre } = await ready();
    const r = await integrate(w, failing(`${commitFile("n.txt")} && echo edited > README.md`));
    answered(w, r);
    await w.git(w.repo, "checkout", "-q", "--", "README.md");
    await w.taskBranch("task-b", "b.txt");
    const next = await integrate(w, {}, "T2", "task-b");
    expect(next.out, next.err).toContain("MERGED");
    const command = r.err.match(/git rebase --onto [0-9a-f]{40} [0-9a-f]{40}/)?.[0] ?? "";
    expect(command).not.toBe("");
    await w.git(w.repo, ...command.split(" ").slice(1));
    expect(await w.git(w.repo, "log", "--format=%s", `${pre}..HEAD`)).toBe(
      `${TITLE} [T2]\nfeat: meanwhile`,
    );
    expect(existsSync(join(w.repo, "a.txt"))).toBe(false);
  });

  it("moves no branch that the check switched to", async () => {
    const { w } = await ready();
    const r = await integrate(w, failing("git switch -q -c other"));
    answered(w, r);
    const sha = resets(w);
    expect(await w.branchNow()).toBe("other");
    expect(await w.head()).toBe(sha);
    expect(await w.git(w.repo, "rev-parse", BR)).toBe(sha);
    expect(r.err).toContain(`${sha} is still on ${BR}`);
  });

  it("does not bring anything back when the check took the merge off the branch", async () => {
    const w = await withTask();
    const first = await w.git(w.repo, "rev-parse", "HEAD~1");
    await w.taskBranch("task-b", "b.txt");
    const r = await integrate(w, failing("git reset -q --hard HEAD~2"), "T2", "task-b");
    expect(r.out, r.err).toContain("CHECK_FAILED");
    expect(await w.head()).toBe(first);
    expect(r.err).toContain(`no longer has ${resets(w)}`);
    expect(r.err).not.toContain("git rebase");
  });

  it("keeps a commit made between the merge and its own commit", async () => {
    const { w, pre } = await ready();
    const env = await wrapper(w, "git", [
      `[ "$1" = commit ] && once sh -c '"$0" update-ref HEAD "$("$0" commit-tree -p HEAD -m "feat: meanwhile" "HEAD^{tree}")"' "$REAL"`,
    ]);
    const r = await integrate(w, { ...env, ...failing("true") });
    answered(w, r);
    expect(await w.git(w.repo, "log", "--format=%s", `${pre}..HEAD`)).toBe("feat: meanwhile");
  });

  it("keeps an uncommitted edit and still takes its merge back", async () => {
    const { w, pre } = await ready();
    const r = await integrate(w, failing("echo edited > README.md"));
    answered(w, r);
    expect(await w.head()).toBe(pre);
    expect(readme(w)).toBe("edited\n");
    expect(existsSync(join(w.repo, "a.txt"))).toBe(false);
    expect(r.err).not.toContain("still on");
  });

  it.each([
    ["an edit was made", "echo edited > README.md"],
    ["another branch was taken", '"$0" switch -q -c other'],
  ])("looks again after the wait for the machine: %s", async (_, change) => {
    const { w, pre } = await ready();
    // The listing of the commits is the last git call before the wait.
    const env = await wrapper(w, "git", [
      `[ "$1 $2" = "log --oneline" ] && once sh -c '${change}' "$REAL"`,
    ]);
    const r = await integrate(w, env);
    expect(r.out, r.err).toContain(`RESULT ${ID}/T1 REFUSED dirty`);
    expect(await w.head()).toBe(pre);
    expect(existsSync(join(w.repo, "a.txt"))).toBe(false);
    if (change.startsWith("echo")) expect(readme(w)).toBe("edited\n");
  });

  /** An edit in README.md made right before the squash merge, after every look at the checkout. */
  const editBeforeSquash = (w: World) =>
    wrapper(w, "git", [`[ "$1 $2" = "merge --squash" ] && once sh -c 'echo edited > README.md'`]);
  const hook = (w: World, body: string) => {
    const file = join(w.repo, ".git", "hooks", "pre-commit");
    writeFileSync(file, `#!/bin/sh\n${body}\nexit 1\n`);
    chmodSync(file, 0o755);
  };

  it.each(["CONFLICT", "NOTHING", "COMMIT_FAILED"])(
    "keeps an edit in another file when the answer is %s",
    async (word) => {
      const w = await withTask();
      // NOTHING: the same content again. CONFLICT: both sides change a.txt.
      if (word === "COMMIT_FAILED") await w.taskBranch("task-b", "b.txt");
      else await w.taskBranch("task-b", "a.txt", word === "NOTHING" ? "same\n" : "theirs\n");
      if (word === "NOTHING") await w.commit(w.repo, { "a.txt": "same\n" });
      if (word === "CONFLICT") await w.commit(w.repo, { "a.txt": "ours\n" });
      if (word === "COMMIT_FAILED") hook(w, ":");
      const head = await w.head();
      const r = await integrate(w, await editBeforeSquash(w), "T2", "task-b");
      expect(r.out, r.err).toContain(`RESULT ${ID}/T2 ${word}`);
      expect(await w.head()).toBe(head);
      expect(readme(w)).toBe("edited\n");
      expect(await w.git(w.repo, "status", "--porcelain")).toBe("M README.md");
    },
  );

  it("leaves the squash staged, and says so, when the edit is in a file it changed", async () => {
    const { w, pre } = await ready();
    hook(w, "echo edited > a.txt");
    const r = await integrate(w);
    expect(r.out, r.err).toContain(`RESULT ${ID}/T1 COMMIT_FAILED`);
    expect(await w.head()).toBe(pre);
    expect(readFileSync(join(w.repo, "a.txt"), "utf8")).toBe("edited\n");
    expect(await w.git(w.repo, "diff", "--cached", "--name-only")).toBe("a.txt");
    expect(r.err).toContain("still staged");
    expect(r.err).toContain("git reset --merge");
  });
});

describe.concurrent("request.sh sync and pr: a conflict with main loses no work", () => {
  const argsFor = async (w: World, how: string) =>
    how === "sync"
      ? ["sync", ID]
      : prArgs(w, ...(how === "pr --commit" ? ["--commit", await w.head()] : []));
  const content = (w: World, file: string) => readFileSync(join(w.repo, file), "utf8");
  const merging = (w: World) => existsSync(join(w.repo, ".git", "MERGE_HEAD"));
  const lockfileConflict = async (w: World) => {
    await w.taskBranch("task-b", "pnpm-lock.yaml", "ours\n");
    expect((await w.req(["integrate", ID, "T2", "task-b", "chore: deps"])).out).toContain("MERGED");
    await w.pushMain({ "pnpm-lock.yaml": "theirs\n", "m.txt": "main\n" });
  };
  const keptEdit = async (w: World, r: Ran, head: string, file: string) => {
    expect(r.code).toBe(1);
    expect(r.out, r.err).toContain(`CONFLICT_FILE ${file}`);
    expect(r.out).toContain(`RESULT ${ID} CONFLICT`);
    expect(r.err).toContain("Uncommitted edits were kept");
    expect(content(w, "README.md")).toBe("edited\n");
    expect(await w.git(w.repo, "status", "--porcelain")).toBe("M README.md");
    expect(await w.head()).toBe(head);
    expect(merging(w)).toBe(false);
  };

  it.each(["sync", "pr", "pr --commit"])("%s keeps an edit made during the fetch", async (how) => {
    const w = await withTask();
    await w.pushMain({ "a.txt": "main a\n" });
    const head = await w.head();
    const env = await wrapper(w, "git", [
      `[ "$1" = fetch ] && once sh -c 'echo edited > README.md'`,
    ]);
    const r = await w.req(await argsFor(w, how), w.repo, env);
    await keptEdit(w, r, head, "a.txt");
  });

  it.each(["sync", "pr", "pr --commit"])(
    "%s keeps an edit made while the lockfile rebuild failed",
    async (how) => {
      const w = await withTask();
      await lockfileConflict(w);
      const head = await w.head();
      const r = await w.req(await argsFor(w, how), w.repo, {
        TEAM_LOCKFILE_CMD: "echo edited > README.md; false",
      });
      await keptEdit(w, r, head, "pnpm-lock.yaml");
    },
  );

  it.each(["sync", "pr", "pr --commit"])(
    "%s leaves the merge under way when the edit is in a file it changed, and says how to get out",
    async (how) => {
      const w = await withTask();
      await lockfileConflict(w);
      const head = await w.head();
      const r = await w.req(await argsFor(w, how), w.repo, {
        TEAM_LOCKFILE_CMD: "echo edited > m.txt; false",
      });
      expect(r.code).toBe(1);
      expect(r.out, r.err).toContain(`RESULT ${ID} REFUSED dirty`);
      expect(content(w, "m.txt")).toBe("edited\n");
      expect(merging(w)).toBe(true);
      expect(await w.head()).toBe(head);
      expect(r.err).toContain("still under way");
      expect(r.err).toContain("git checkout -- <file>");
      expect(r.err).toContain("git merge --abort");
      expect(r.err).not.toMatch(/commit (it|or)/i);
      expect(w.ghCalls()).toBe("");
      // The advice works.
      await w.git(w.repo, "checkout", "-q", "--", "m.txt");
      await w.git(w.repo, "merge", "--abort");
      expect(await w.git(w.repo, "status", "--porcelain")).toBe("");
    },
  );
});

describe.concurrent("request.sh sync and pr: a merge that someone else started", () => {
  const argsFor = async (w: World, how: string) =>
    how === "sync"
      ? ["sync", ID]
      : prArgs(w, ...(how === "pr --commit" ? ["--commit", await w.head()] : []));
  const content = (w: World, file: string) => readFileSync(join(w.repo, file), "utf8");

  /**
   * build/<id> and a branch `side` that conflict in `file`, main moved on, and another session that merges
   * `side` when git is called as `when` says, writes its solution and edits README.md.
   */
  const otherSession = async (file: string, when: string) => {
    const w = await withTask();
    const wt = join(w.tmp, "wt-side");
    await w.git(w.repo, "worktree", "add", "-q", "-b", "side", wt, BR);
    await w.commit(wt, { [file]: "side\n" });
    await w.commit(w.repo, { [file]: "ours\n" });
    await w.pushMain({ "m.txt": "main\n" });
    const env = await wrapper(w, "git", [
      `[ ${when} ] && once sh -c '"$0" merge -q side; echo solved > ${file}; echo edited > README.md' "$REAL"`,
    ]);
    return { w, env, side: await w.head(wt) };
  };
  const untouched = async (w: World, r: Ran, side: string, head: string, file: string) => {
    expect(r.code).toBe(1);
    expect(r.out, r.err).toContain(`RESULT ${ID} REFUSED dirty`);
    expect(await w.git(w.repo, "rev-parse", "MERGE_HEAD")).toBe(side);
    expect(content(w, file)).toBe("solved\n");
    expect(content(w, "README.md")).toBe("edited\n");
    expect(await w.head()).toBe(head);
    expect(r.err).toContain("a merge that this command did not start");
    expect(r.err).not.toContain("were kept");
    expect(r.err).not.toContain("git merge --abort");
    expect(r.err).not.toContain("still under way");
    expect(w.ghCalls()).toBe("");
  };

  const moments = [
    ["during the fetch", '"$1" = fetch'],
    ["right before its own merge", `"$*" = "${MERGE_MAIN}"`],
  ] as const;
  const cases = ["sync", "pr", "pr --commit"].flatMap((how) =>
    moments.map(([moment, when]) => [how, moment, when] as const),
  );

  it.each(cases)("%s leaves one started %s as it is", async (how, _, when) => {
    const { w, env, side } = await otherSession("b.txt", when);
    const head = await w.head();
    const r = await w.req(await argsFor(w, how), w.repo, env);
    await untouched(w, r, side, head, "b.txt");
  });

  it.each(["sync", "pr", "pr --commit"])(
    "%s leaves another session's own merge of origin/main as it is",
    async (how) => {
      const w = await withTask();
      await w.commit(w.repo, { "b.txt": "ours\n" });
      const main = await w.pushMain({ "b.txt": "main\n" });
      const head = await w.head();
      // After the fetch, so both merge the same commit: only the look before the merge can tell them apart.
      const env = await wrapper(w, "git", [
        `[ "$*" = "merge-base --is-ancestor refs/remotes/origin/main HEAD" ] && once sh -c '"$0" merge -q refs/remotes/origin/main; echo solved > b.txt; echo edited > README.md' "$REAL"`,
      ]);
      const r = await w.req(await argsFor(w, how), w.repo, env);
      await untouched(w, r, main, head, "b.txt");
    },
  );

  it.each(cases)(
    "%s neither commits nor pushes a lockfile merge started %s",
    async (how, _, when) => {
      const { w, env, side } = await otherSession("pnpm-lock.yaml", when);
      const head = await w.head();
      const origin = await w.remoteSha(BR);
      const r = await w.req(await argsFor(w, how), w.repo, { ...env, TEAM_LOCKFILE_CMD: "true" });
      await untouched(w, r, side, head, "pnpm-lock.yaml");
      expect(await w.remoteSha(BR)).toBe(origin);
    },
  );
});

describe.concurrent("request.sh sync and push", () => {
  it("says up_to_date when main has not moved, and refuses a dirty checkout or another branch", async () => {
    const w = await withTask();
    const before = await w.head();
    const r = await w.req(["sync", ID]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`RESULT ${ID} SYNCED up_to_date`);
    expect(await w.head()).toBe(before);
    writeFileSync(join(w.repo, "stray.txt"), "x\n");
    expect((await w.req(["sync", ID])).out).toContain(`RESULT ${ID} REFUSED dirty`);
    rmSync(join(w.repo, "stray.txt"));
    await w.git(w.repo, "switch", "-q", "main");
    expect((await w.req(["sync", ID])).out).toContain(`RESULT ${ID} REFUSED not_on_request_branch`);
  });

  it("merges origin/main, checks, records the tree, refreshes the code graph and pushes", async () => {
    const w = await withTask();
    const mainSha = await w.pushMain({ "m.txt": "main\n" });
    const before = await w.head();
    const marker = join(w.tmp, "check-ran");
    rmSync(w.cgLog);
    const r = await w.req(["sync", ID], w.repo, { TEAM_CHECK_CMD: `touch '${marker}'` });
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      `RESULT ${ID} SYNCED ${await w.git(w.repo, "rev-parse", "--short", "HEAD")}`,
    );
    expect(await w.isAncestor(before, "HEAD")).toBe(true);
    expect(await w.git(w.repo, "rev-parse", "HEAD^2")).toBe(mainSha);
    expect(existsSync(marker)).toBe(true);
    const tree = await w.git(w.repo, "rev-parse", "HEAD^{tree}");
    expect(readFileSync(join(w.repo, ".build", "requests", ID, "checked-trees"), "utf8")).toContain(
      `${tree} sync`,
    );
    expect(readFileSync(w.cgLog, "utf8")).toBe("ensure origin/main\n");
    expect(await w.remoteSha(BR)).toBe(await w.head());
    expect(r.err).not.toContain("forced update");
  });

  it("lists every conflicted file and leaves the tree as it was", async () => {
    const w = await withTask();
    await w.taskBranch("task-b", "b.txt");
    expect((await w.req(["integrate", ID, "T2", "task-b", "feat: b"])).out).toContain("MERGED");
    await w.pushMain({ "a.txt": "main a\n", "b.txt": "main b\n", "m.txt": "fine\n" });
    const before = await w.head();
    const r = await w.req(["sync", ID]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("CONFLICT_FILE a.txt\nCONFLICT_FILE b.txt\n");
    expect(r.out).not.toContain("CONFLICT_FILE m.txt");
    expect(r.out).toContain(`RESULT ${ID} CONFLICT`);
    expect(await w.head()).toBe(before);
    expect(existsSync(join(w.repo, ".git", "MERGE_HEAD"))).toBe(false);
    expect(await w.git(w.repo, "status", "--porcelain")).toBe("");
  });

  it("solves a conflict on pnpm-lock.yaml alone by taking main's and rebuilding it", async () => {
    const w = await withTask();
    await w.taskBranch("task-b", "pnpm-lock.yaml", "ours\n");
    expect((await w.req(["integrate", ID, "T2", "task-b", "chore: deps"])).out).toContain("MERGED");
    const mainSha = await w.pushMain({ "pnpm-lock.yaml": "theirs\n" });
    // When the rebuild fails, it is an ordinary conflict.
    const failed = await w.req(["sync", ID], w.repo, { TEAM_LOCKFILE_CMD: "false" });
    expect(failed.out).toContain("CONFLICT_FILE pnpm-lock.yaml");
    expect(failed.out).toContain(`RESULT ${ID} CONFLICT`);
    expect(existsSync(join(w.repo, ".git", "MERGE_HEAD"))).toBe(false);

    const r = await w.req(["sync", ID], w.repo, {
      TEAM_LOCKFILE_CMD: "grep -q theirs pnpm-lock.yaml && echo rebuilt > pnpm-lock.yaml",
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`RESULT ${ID} SYNCED`);
    expect(readFileSync(join(w.repo, "pnpm-lock.yaml"), "utf8")).toBe("rebuilt\n");
    expect(await w.git(w.repo, "rev-parse", "HEAD^2")).toBe(mainSha);
    expect(await w.git(w.repo, "status", "--porcelain")).toBe("");
  });

  it("resets the merge when the check fails", async () => {
    const w = await withTask();
    await w.pushMain({ "m.txt": "main\n" });
    const before = await w.head();
    const remoteBefore = await w.remoteSha(BR);
    const r = await w.req(["sync", ID], w.repo, {
      TEAM_CHECK_CMD: "false",
      TEAM_CHECK_ATTEMPTS: "1",
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      `RESULT ${ID} CHECK_FAILED ${join(w.repo, ".build", "requests", ID, "logs", "sync.log")}`,
    );
    expect(await w.head()).toBe(before);
    expect(await w.remoteSha(BR)).toBe(remoteBefore);
  });

  it("--from lands a developer's merge that solved the conflict, then removes its worktree", async () => {
    const w = await withTask();
    const mainSha = await w.pushMain({ "a.txt": "main a\n" });
    expect((await w.req(["sync", ID])).out).toContain("CONFLICT");
    // The developer: a branch from the tip of build/<id>, `git merge origin/main`, solve, commit.
    const wt = join(w.tmp, "wt-sync");
    await w.git(w.repo, "worktree", "add", "-q", "-b", "sync-fix", wt, BR);
    await exec("git", ["merge", "origin/main"], wt, w.env());
    write(wt, { "a.txt": "both\n" });
    await w.git(wt, "add", "a.txt");
    await w.git(wt, "commit", "-q", "--no-edit");
    const tip = await w.head(wt);

    const r = await w.req(["sync", ID, "--from", "sync-fix"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      `RESULT ${ID} SYNCED ${await w.git(w.repo, "rev-parse", "--short", tip)}`,
    );
    expect(await w.head()).toBe(tip);
    expect(await w.isAncestor(mainSha, "HEAD")).toBe(true);
    expect(existsSync(wt)).toBe(false);
    expect(await w.remoteSha(BR)).toBe(tip);
  });

  it("--from refuses a branch that lacks build/<id>'s tip or origin/main, and main itself", async () => {
    const w = await withTask();
    await w.pushMain({ "m.txt": "main\n" });
    await w.git(w.repo, "fetch", "-q", "origin");
    await w.taskBranch("no-main", "c.txt");
    await w.git(w.repo, "branch", "only-main", "origin/main");
    const before = await w.head();
    for (const br of ["no-main", "only-main", "main", "nothing-here"]) {
      const r = await w.req(["sync", ID, "--from", br]);
      expect(r.code, br).toBe(1);
      expect(r.out, br).toContain(`RESULT ${ID} REFUSED not_a_sync_branch`);
    }
    expect(await w.head()).toBe(before);
  });

  it("fast-forwards to origin's copy when GitHub's Update branch added a merge there", async () => {
    const w = await withTask();
    await w.pushMain({ "m.txt": "main\n" });
    const other = await w.clone("github");
    await w.git(other, "switch", "-q", BR);
    await w.git(other, "merge", "-q", "--no-edit", "origin/main");
    await w.git(other, "push", "-q", "origin", BR);
    const updated = await w.head(other);
    const r = await w.req(["sync", ID]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`RESULT ${ID} SYNCED up_to_date`);
    expect(await w.head()).toBe(updated);
  });

  it("push sends build/<id> as it is and remembers it; NO_REMOTE without an origin", async () => {
    const w = await withTask();
    await w.taskBranch("task-b", "b.txt");
    await w.req(["integrate", ID, "T2", "task-b", "feat: b"], w.repo, { TEAM_DRY_RUN: "1" });
    expect(await w.remoteSha(BR)).not.toBe(await w.head());
    const r = await w.req(["push", ID]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      `RESULT ${ID} PUSHED ${await w.git(w.repo, "rev-parse", "--short", "HEAD")}`,
    );
    expect(await w.remoteSha(BR)).toBe(await w.head());
    expect(w.lastPush()).toBe(await w.head());
    await w.git(w.repo, "remote", "remove", "origin");
    expect((await w.req(["push", ID])).out).toContain(`RESULT ${ID} NO_REMOTE`);
  });
});

describe.concurrent("request.sh next and the one force push", () => {
  it("refuses when the PR is not merged, its head differs, or gh fails", async () => {
    const w = await withTask();
    const open = await w.req(["next", ID], w.repo, { STUB_GH_VIEW: view("OPEN") });
    expect(open.out).toContain("REFUSED pr_not_merged");
    const other = await w.req(["next", ID], w.repo, {
      STUB_GH_VIEW: view("MERGED", "0".repeat(40)),
    });
    expect(other.out).toContain("REFUSED head_mismatch");
    const offline = await w.req(["next", ID], w.repo, { STUB_GH_FAIL: "1" });
    expect(offline.code).toBe(1);
    expect(offline.out).toContain(`RESULT ${ID} GH_FAILED`);
  });

  it("accepts a PR whose head is GitHub's Update-branch merge on top of ours, and later replaces that head", async () => {
    const w = await withTask();
    const old = await w.head();
    await w.pushMain({ "m.txt": "main\n" });
    const github = await w.clone("github");
    await w.git(github, "switch", "-q", BR);
    await w.git(github, "merge", "-q", "--no-edit", "origin/main");
    await w.git(github, "push", "-q", "origin", BR);
    const prHead = await w.head(github);
    const r = await w.req(["next", ID], w.repo, { STUB_GH_VIEW: view("MERGED", prHead) });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`OLD_TIP=${old}\nRESULT ${ID} NEXT_READY`);
    await w.taskBranch("task-b", "b.txt");
    const merged = await w.req(["integrate", ID, "T2", "task-b", "feat: b"]);
    expect(merged.out).toContain(`pushed ${BR}`);
    expect(await w.remoteSha(BR)).toBe(await w.head());
  });

  it("restarts build/<id> from origin/main, prints OLD_TIP, and the next push replaces only our own push", async () => {
    const w = await withTask();
    const old = await w.head();
    const mainSha = await w.pushMain({ "a.txt": "x\n" }); // the squash of the merged PR
    const r = await w.req(["next", ID], w.repo, { STUB_GH_VIEW: view("MERGED", old) });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`OLD_TIP=${old}\nRESULT ${ID} NEXT_READY`);
    expect(await w.head()).toBe(mainSha);
    expect(await w.upstream()).not.toBe("origin/main");
    expect(w.meta()).toContain("status=running\n");

    await w.taskBranch("task-b", "b.txt");
    const merged = await w.req(["integrate", ID, "T2", "task-b", "feat: b"], w.repo, {
      TEAM_DRY_RUN: "1",
    });
    expect(merged.out).toContain("MERGED");
    const dry = await w.req(["push", ID], w.repo, { TEAM_DRY_RUN: "1" });
    expect(dry.out).toContain(`--force-with-lease=refs/heads/${BR}:${old}`);
    const real = await w.req(["push", ID]);
    expect(real.out).toContain("PUSHED");
    expect(real.err).toContain("forced update");
    expect(await w.remoteSha(BR)).toBe(await w.head());
  });
});

describe.concurrent("request.sh claim", () => {
  it("gives a claim to one request at a time, team-wide", async () => {
    const w = await started();
    const other = await w.clone("other");
    const first = await w.req(["claim", ID, "db-schema"]);
    expect(first.code).toBe(0);
    expect(first.out).toContain(`RESULT ${ID} CLAIMED db-schema`);
    expect(await w.git(w.origin, "log", "-1", "--format=%s", "refs/heads/claim/db-schema")).toBe(
      ID,
    );

    const second = await w.req(["claim", "20260103-brief", "db-schema"], other);
    expect(second.code).toBe(1);
    expect(second.out).toMatch(
      /RESULT 20260103-brief REFUSED claimed 20260105-demo Test, \d+ seconds? ago/,
    );
    // Asking again for a claim we hold is fine.
    expect((await w.req(["claim", ID, "db-schema"])).out).toContain(
      `RESULT ${ID} CLAIMED db-schema`,
    );
    // Only the holder gives it back.
    const notOurs = await w.req(["claim", "20260103-brief", "db-schema", "--release"], other);
    expect(notOurs.code).toBe(1);
    expect(notOurs.out).toContain(`RESULT 20260103-brief REFUSED not_ours ${ID}`);
    const released = await w.req(["claim", ID, "db-schema", "--release"]);
    expect(released.out).toContain(`RESULT ${ID} RELEASED db-schema`);
    expect(await w.remoteSha("claim/db-schema")).toBe("");
    const again = await w.req(["claim", ID, "db-schema", "--release"]);
    expect(again.out).toContain(`RESULT ${ID} RELEASED db-schema`);
    expect((await w.req(["claim", "20260103-brief", "db-schema"], other)).out).toContain(
      "CLAIMED db-schema",
    );
  });

  it("loses the race when origin got another claim after it looked (the push is the arbiter)", async () => {
    const w = await started();
    const other = await w.clone("other");
    expect((await w.req(["claim", ID, "db-schema"])).out).toContain("CLAIMED");
    const claimSha = await w.remoteSha("claim/db-schema");
    // A git that answers the first ls-remote with nothing: the other builder looked just before our claim landed.
    const realGit = spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const gitStub = join(w.tmp, "git-stub");
    mkdirSync(gitStub);
    writeFileSync(
      join(gitStub, "git"),
      `#!/usr/bin/env bash\nif [ "$1" = ls-remote ] && [ ! -e "$STUB_GIT_SEEN" ]; then : > "$STUB_GIT_SEEN"; exit 0; fi\nexec "${realGit}" "$@"\n`,
    );
    chmodSync(join(gitStub, "git"), 0o755);
    const r = await w.req(["claim", "20260103-brief", "db-schema"], other, {
      PATH: `${gitStub}:${w.env().PATH}`,
      STUB_GIT_SEEN: join(w.tmp, "git-seen"),
    });
    expect(existsSync(join(w.tmp, "git-seen"))).toBe(true);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`RESULT 20260103-brief REFUSED claimed ${ID}`);
    expect(await w.remoteSha("claim/db-schema")).toBe(claimSha);
  });

  it("refuses a bad name and works only with an origin", async () => {
    const w = await started();
    expect((await w.req(["claim", ID, "DB schema"])).code).toBe(2);
    await w.git(w.repo, "remote", "remove", "origin");
    expect((await w.req(["claim", ID, "db-schema"])).out).toContain(`RESULT ${ID} NO_REMOTE`);
  });
});

describe.concurrent("request.sh close", () => {
  it("after the PR merged: back to main by fast-forward, drops both branches and our claims", async () => {
    const w = await withTask();
    expect((await w.req(["claim", ID, "db-schema"])).out).toContain("CLAIMED");
    const mainSha = await w.pushMain({ "a.txt": "x\n" });
    // `git pull` would fail without an upstream; close must not need one.
    await w.git(w.repo, "branch", "--unset-upstream", "main");
    const r = await w.req(["close", ID], w.repo, { STUB_GH_VIEW: view("MERGED", await w.head()) });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`RESULT ${ID} CLOSED\n`);
    expect(await w.branchNow()).toBe("main");
    expect(await w.head()).toBe(mainSha);
    expect(await w.git(w.repo, "branch", "--list", BR)).toBe("");
    expect(await w.remoteSha(BR)).toBe("");
    expect(await w.remoteSha("claim/db-schema")).toBe("");
    expect(w.meta()).toContain("status=done\n");
  });

  it("refuses an unmerged PR, says GH_FAILED when gh fails, and takes one mode only", async () => {
    const w = await withTask();
    const open = await w.req(["close", ID], w.repo, { STUB_GH_VIEW: view("OPEN") });
    expect(open.code).toBe(1);
    expect(open.out).toContain("REFUSED pr_not_merged");
    expect(await w.branchNow()).toBe(BR);
    const offline = await w.req(["close", ID], w.repo, { STUB_GH_FAIL: "1" });
    expect(offline.out).toContain(`RESULT ${ID} GH_FAILED`);
    expect((await w.req(["close", ID])).out).toContain(`RESULT ${ID} GH_FAILED`); // no PR at all
    expect(await w.branchNow()).toBe(BR);
    expect((await w.req(["close", ID, "--abandon", "--no-pr"])).code).toBe(2);
  });

  it("--abandon closes an open PR, deletes origin's branch, and prints the code graph call count", async () => {
    const w = await withTask();
    const r = await w.req(["close", ID, "--abandon"], w.repo, { STUB_GH_VIEW: view("OPEN") });
    expect(r.code).toBe(0);
    expect(r.out).toContain("CODEGRAPH_CALLS=7");
    expect(r.out).toContain(`RESULT ${ID} CLOSED`);
    expect(w.ghCalls()).toContain(`pr close ${BR}`);
    expect(await w.branchNow()).toBe("main");
    expect(await w.git(w.repo, "branch", "--list", BR)).toBe("");
    expect(await w.remoteSha(BR)).toBe("");
    expect(w.meta()).toContain("status=cancelled\n");
  });

  it("--no-pr ends a spike without a PR, and says branch_kept when another worktree holds the branch", async () => {
    const w = await withTask("--kind", "spike");
    await w.git(w.repo, "switch", "-q", "main");
    await w.git(w.repo, "worktree", "add", "-q", join(w.tmp, "wt-req"), BR);
    const r = await w.req(["close", ID, "--no-pr"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`RESULT ${ID} CLOSED branch_kept`);
    expect(await w.remoteSha(BR)).toBe("");
    expect(w.meta()).toContain("status=done\n");
    expect(w.ghCalls()).toBe("");
  });

  it("--handover needs origin to hold exactly our tip, keeps origin's branch, and overlap shows it again", async () => {
    const w = await withTask();
    await w.taskBranch("task-b", "b.txt");
    await w.req(["integrate", ID, "T2", "task-b", "feat: b"], w.repo, { TEAM_DRY_RUN: "1" });
    const notPushed = await w.req(["close", ID, "--handover"]);
    expect(notPushed.code).toBe(1);
    expect(notPushed.out).toContain(`RESULT ${ID} REFUSED not_pushed`);
    expect(await w.branchNow()).toBe(BR);

    expect((await w.req(["push", ID])).out).toContain("PUSHED");
    const tip = await w.head();
    const r = await w.req(["close", ID, "--handover"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`RESULT ${ID} CLOSED`);
    expect(await w.remoteSha(BR)).toBe(tip);
    expect(await w.git(w.repo, "branch", "--list", BR)).toBe("");
    expect(w.meta()).toContain("status=handed_over\n");
    expect((await w.req(["overlap"])).out).toContain(`BRANCH ${BR} files=2`);
  });

  /** After a merged PR, everything a refused close must leave as it was. */
  const kept = async (w: World) => ({
    branch: await w.branchNow(),
    local: await w.gitMaybe(w.repo, "rev-parse", "-q", "--verify", `refs/heads/${BR}`),
    remote: await w.remoteSha(BR),
    claim: await w.remoteSha("claim/db-schema"),
    status: /^status=.*$/m.exec(w.meta())?.[0],
  });
  const closeMerged = (w: World, head: string) =>
    w.req(["close", ID], w.repo, { STUB_GH_VIEW: view("MERGED", head) });

  it.each(["here", "on origin"])(
    "refuses when build/<id> has a commit %s that the merged PR did not have, and removes nothing",
    async (where) => {
      const w = await withTask();
      expect((await w.req(["claim", ID, "db-schema"])).out).toContain("CLAIMED");
      const prHead = await w.head();
      if (where === "here") await w.commit(w.repo, { "later.txt": "x\n" });
      else {
        const other = await w.clone("other", "-b", BR);
        await w.commit(other, { "later.txt": "x\n" });
        await w.git(other, "push", "-q", "origin", BR);
      }
      const before = await kept(w);
      const r = await closeMerged(w, prHead);
      expect([r.code, r.out]).toEqual([1, `RESULT ${ID} REFUSED unmerged_commits\n`]);
      expect(r.err).toBe(
        `build/${ID} has unmerged commits ${where}; nothing was removed. Open a pull request: request.sh pr ${ID}\n`,
      );
      expect(await kept(w)).toEqual(before);
      expect(before).toMatchObject({ branch: BR, status: "status=triage" });
      expect([before.local, before.remote, before.claim]).not.toContain("");
    },
  );

  /** The request with its pull request squash-merged into main; returns the merged head. */
  const squashed = async (w: World) => {
    const prHead = await w.head();
    await w.pushMain({ "a.txt": "x\n" });
    return prHead;
  };
  /** build/<id> takes in origin's newer main, as `request.sh sync` does, or with other options. */
  const lateMerge = async (w: World, cwd = w.repo, ...how: string[]) => {
    await w.git(cwd, "fetch", "-q", "origin", "main");
    await w.git(cwd, "merge", "-q", "--no-edit", ...how, "origin/main");
  };
  /** A merge made by hand: these two parents and the content of `content`, as build/<id>'s tip. */
  const mergeCommit = async (w: World, a: string, b: string, content: string) => {
    const tree = `${content}^{tree}`;
    const merge = await w.git(w.repo, "commit-tree", "-p", a, "-p", b, "-m", "merge", tree);
    await w.git(w.repo, "reset", "-q", "--hard", merge);
  };
  /** A merge of `a` and `b` whose content is that of the older main, one commit below the newest. */
  const takeBack = async (w: World, a: string, b: string, fetch = true) => {
    if (fetch) await w.git(w.repo, "fetch", "-q", "origin", "main");
    await mergeCommit(w, a, b, "origin/main~1");
  };
  const closed = async (w: World, r: Ran) => {
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(r.out).toContain(`RESULT ${ID} CLOSED\n`);
    expect(await w.gitMaybe(w.repo, "rev-parse", "-q", "--verify", `refs/heads/${BR}`)).toBe("");
    expect(await w.remoteSha(BR)).toBe("");
  };

  it("closes when build/<id> only has a late sync of main on top", async () => {
    const w = await withTask();
    const prHead = await squashed(w);
    expect((await w.req(["sync", ID])).out).toContain("SYNCED");
    expect(await w.head()).not.toBe(prHead);
    await closed(w, await closeMerged(w, prHead));
  });

  it("closes after two late syncs, also when main moved on once more after the last", async () => {
    const w = await withTask();
    const prHead = await squashed(w);
    expect((await w.req(["sync", ID])).out).toContain("SYNCED");
    await w.pushMain({ "m.txt": "main\n" });
    expect((await w.req(["sync", ID])).out).toContain("SYNCED");
    await w.pushMain({ "n.txt": "main\n" });
    await closed(w, await closeMerged(w, prHead));
  });

  it("closes when only origin's copy has the late merge of main", async () => {
    const w = await withTask();
    const prHead = await squashed(w);
    const github = await w.clone("github", "-b", BR);
    await lateMerge(w, github);
    await w.git(github, "push", "-q", "origin", BR);
    await closed(w, await closeMerged(w, prHead));
  });

  it.each<[string, (w: World) => Promise<unknown>]>([
    [
      "a merge of main with a change of its own",
      async (w) => {
        await lateMerge(w, w.repo, "--no-commit");
        write(w.repo, { "own.txt": "x\n" });
        await w.git(w.repo, "add", "-A");
        await w.git(w.repo, "commit", "-q", "--no-edit");
      },
    ],
    [
      "a merge of main followed by a commit",
      async (w) => {
        await lateMerge(w);
        await w.commit(w.repo, { "later.txt": "x\n" });
      },
    ],
    [
      "a commit of its own below a merge whose content is main's",
      async (w) => {
        await w.commit(w.repo, { "own.txt": "x\n" });
        await w.git(w.repo, "fetch", "-q", "origin", "main");
        const merge = await w.git(
          w.repo,
          ...["commit-tree", "-p", "HEAD", "-p", "origin/main", "-m", "merge main"],
          "origin/main^{tree}",
        );
        await w.git(w.repo, "reset", "-q", "--hard", merge);
      },
    ],
    // Its content is that of a parent, but not of the parent that main holds.
    [
      "a merge that keeps the branch's content instead of main's",
      (w) => lateMerge(w, w.repo, "-s", "ours"),
    ],
    [
      "an empty commit on top of main, which is no merge",
      async (w) => {
        await lateMerge(w);
        await w.git(w.repo, "reset", "-q", "--hard", "origin/main");
        await w.git(w.repo, "commit", "-q", "--allow-empty", "-m", "chore: nothing");
      },
    ],
    [
      "a merge that takes main back to an older state",
      (w) => takeBack(w, "origin/main", "origin/main~1"),
    ],
    [
      "a merge that takes main back, with the older parent first",
      (w) => takeBack(w, "origin/main~1", "origin/main"),
    ],
    [
      "a merge that takes back the main a late sync below it brought in",
      async (w) => {
        await lateMerge(w);
        await takeBack(w, "HEAD", "origin/main~1", false);
      },
    ],
  ])("refuses %s, and removes nothing", async (_, make) => {
    const w = await withTask();
    const prHead = await squashed(w);
    await w.pushMain({ "m.txt": "main\n" });
    await make(w);
    const before = await kept(w);
    const r = await closeMerged(w, prHead);
    expect([r.code, r.out]).toEqual([1, `RESULT ${ID} REFUSED unmerged_commits\n`]);
    expect(await kept(w)).toEqual(before);
  });

  it.each([
    ["older", "origin/main~1", "origin/main"],
    ["newer", "origin/main", "origin/main~1"],
  ])("closes a merge of two mains, the %s first, that has the newer's content", async (_, a, b) => {
    const w = await withTask();
    const prHead = await squashed(w);
    await w.pushMain({ "m.txt": "main\n" });
    await w.git(w.repo, "fetch", "-q", "origin", "main");
    await mergeCommit(w, a, b, "origin/main");
    await closed(w, await closeMerged(w, prHead));
  });

  it.each([
    ["shares no history", 1],
    ["cannot be read", 128],
  ])("removes nothing when git says a late merge's history %s", async (_, exit) => {
    const w = await withTask();
    const prHead = await squashed(w);
    expect((await w.req(["sync", ID])).out).toContain("SYNCED");
    const before = await kept(w);
    const real = (await exec("bash", ["-c", "command -v git"], w.tmp, w.env())).out.trim();
    write(join(w.tmp, "bin"), {
      git: `#!/usr/bin/env bash\n[ "$1 $2" = "merge-base --all" ] && exit ${exit}\nexec "${real}" "$@"\n`,
    });
    chmodSync(join(w.tmp, "bin", "git"), 0o755);
    const r = await closeMerged(w, prHead);
    rmSync(join(w.tmp, "bin", "git"));
    expect([r.code, r.out]).toEqual([1, `RESULT ${ID} REFUSED unmerged_commits\n`]);
    expect(await kept(w)).toEqual(before);
  });

  it.each(["x", "y"])(
    "refuses a merge that takes main back to %s, one of two sides the head took in",
    async (side) => {
      const w = await withTask();
      // Main is a merge of the sides x and y.
      const c = await w.clone("sides");
      const base = await w.head(c);
      const x = await w.commit(c, { "x.txt": "x\n" });
      await w.git(c, "reset", "-q", "--hard", base);
      const y = await w.commit(c, { "y.txt": "y\n" });
      await w.git(c, "merge", "-q", "--no-edit", x);
      await w.git(c, "push", "-q", "origin", "main");
      await w.git(w.repo, "fetch", "-q", "origin", "main");
      // The pull request's head took in both.
      const tree = "HEAD^{tree}";
      const both = await w.git(
        w.repo,
        ...["commit-tree", "-p", "HEAD", "-p", x, "-p", y, "-m", "merge", tree],
      );
      await w.git(w.repo, "reset", "-q", "--hard", both);
      const one = side === "x" ? x : y;
      await mergeCommit(w, "HEAD", one, one);
      const before = await kept(w);
      const r = await closeMerged(w, both);
      expect([r.code, r.out]).toEqual([1, `RESULT ${ID} REFUSED unmerged_commits\n`]);
      expect(await kept(w)).toEqual(before);
    },
  );

  /**
   * The builder's work from a shallow clone: main moved on twice, the branch took the newest in,
   * then got five commits, and its pull request was squash-merged.
   */
  const shallowed = async (depth: number) => {
    const w = await withTask();
    await w.pushMain({ "m1.txt": "main\n" });
    await w.pushMain({ "m2.txt": "main\n" });
    expect((await w.req(["sync", ID])).out).toContain("SYNCED");
    for (let n = 1; n <= 5; n++) await w.commit(w.repo, { [`more-${n}.txt`]: "x\n" });
    await w.git(w.repo, "push", "-q", "origin", BR);
    const prHead = await w.head();
    const files = ["a.txt", ...[1, 2, 3, 4, 5].map((n) => `more-${n}.txt`)];
    await w.pushMain(Object.fromEntries(files.map((f) => [f, "x\n"])));
    const dir = join(w.tmp, "shallow");
    await w.git(
      w.tmp,
      ...["clone", "-q", "--depth", `${depth}`, "--no-single-branch", `file://${w.origin}`, dir],
    );
    await w.git(dir, "switch", "-q", BR);
    cpSync(join(w.repo, ".build"), join(dir, ".build"), { recursive: true });
    expect(await w.git(dir, "rev-parse", "--is-shallow-repository")).toBe("true");
    const close = () => w.req(["close", ID], dir, { STUB_GH_VIEW: view("MERGED", prHead) });
    return { w, dir, prHead, close };
  };
  const SHALLOW =
    `This clone is shallow: what a merge in ${BR} took in cannot be told. Nothing was removed. ` +
    "Run git fetch --unshallow, then close again.\n";

  it("closes a squash-merged branch in a shallow clone", async () => {
    const { w, close } = await shallowed(1);
    const r = await close();
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(await w.remoteSha(BR)).toBe("");
  });

  it("removes nothing in a shallow clone for a merge that takes main back", async () => {
    const { w, dir, prHead, close } = await shallowed(4);
    // The older main, which the cut leaves without its tie to the branch.
    const older = await w.git(dir, "rev-parse", "origin/main~2");
    const merge = await w.git(
      dir,
      ...["commit-tree", "-p", "HEAD", "-p", older, "-m", "merge", `${older}^{tree}`],
    );
    await w.git(dir, "reset", "-q", "--hard", merge);
    const r = await close();
    expect([r.code, r.out]).toEqual([1, `RESULT ${ID} REFUSED shallow_clone\n`]);
    expect(await w.git(dir, "rev-parse", BR)).toBe(merge);
    expect(await w.remoteSha(BR)).toBe(prHead);
  });

  it("keeps an ordinary late sync in a shallow clone, and closes once history is whole", async () => {
    // Deep enough to merge in, and still not whole.
    const { w, dir, prHead, close } = await shallowed(7);
    await lateMerge(w, dir);
    const r = await close();
    expect([r.code, r.out]).toEqual([1, `RESULT ${ID} REFUSED shallow_clone\n`]);
    expect(r.err).toBe(SHALLOW);
    expect(await w.remoteSha(BR)).toBe(prHead);
    await w.git(dir, "fetch", "-q", "--unshallow");
    const again = await close();
    expect([again.code, again.err]).toEqual([0, ""]);
    expect(await w.remoteSha(BR)).toBe("");
  });

  const log = (w: World, id = ID) =>
    readFileSync(join(w.repo, ".build/requests", id, "log"), "utf8");

  it.each([
    ["close", "release", "pr_not_into_main", `request.sh pr ${ID}`],
    ["next", "release", "pr_not_into_main", `request.sh pr ${ID}`],
    ["close", null, "no_pr_base", "Run it again"],
    ["next", null, "no_pr_base", "Run it again"],
  ])(
    "%s refuses a pull request merged with base %j: %s, and removes, moves and logs nothing",
    async (command, base, word, advice) => {
      const w = await withTask();
      expect((await w.req(["claim", ID, "db-schema"])).out).toContain("CLAIMED");
      const prHead = await squashed(w);
      const before = [await kept(w), await w.head(), log(w), w.meta(), w.lastPush()];
      const r = await w.req([command, ID], w.repo, {
        STUB_GH_VIEW: view("MERGED", prHead, base),
      });
      expect([r.code, r.out]).toEqual([1, `RESULT ${ID} REFUSED ${word}\n`]);
      expect(w.ghCalls()).toBe(`pr view ${BR} --json state,headRefOid,baseRefName\n`);
      expect(r.err).toContain("nothing was removed");
      expect(r.err).toContain(advice);
      expect([await kept(w), await w.head(), log(w), w.meta(), w.lastPush()]).toEqual(before);
    },
  );

  /** A feature with a task, on main, asked to end without a pull request. */
  const noPr = (w: World) => w.req(["close", ID, "--no-pr"]);

  it.each(["here", "on origin"])(
    "--no-pr refuses a feature with commits %s that main does not have, and asks GitHub nothing",
    async (where) => {
      const w = await withTask();
      expect((await w.req(["claim", ID, "db-schema"])).out).toContain("CLAIMED");
      // Only one of the two copies keeps the task.
      if (where === "here") await w.git(w.origin, "update-ref", `refs/heads/${BR}`, "main");
      else await w.git(w.repo, "reset", "-q", "--hard", "main");
      const before = await kept(w);
      const r = await noPr(w);
      expect([r.code, r.out]).toEqual([1, `RESULT ${ID} REFUSED unmerged_commits\n`]);
      expect(r.err).toBe(
        `--no-pr is for a spike. Commits ${where} are not in main; nothing was removed. Open a pull request: request.sh pr ${ID}\n`,
      );
      expect(await kept(w)).toEqual(before);
      expect(w.ghCalls()).toBe("");
    },
  );

  it("--no-pr refuses a request whose meta names no kind, as it does a feature", async () => {
    const w = await withTask("--kind", "spike");
    const file = join(w.repo, ".build/requests", ID, "meta");
    writeFileSync(file, w.meta().replace("kind=spike\n", ""));
    expect((await noPr(w)).out).toContain("REFUSED unmerged_commits");
    expect(await w.remoteSha(BR)).not.toBe("");
  });

  it("--no-pr ends a feature with nothing of its own, and is OK when run again", async () => {
    const w = await started();
    for (const _ of [1, 2]) await closed(w, await noPr(w));
    expect(w.meta()).toContain("status=done\n");
    expect(w.ghCalls()).toBe("");
  });

  it("--no-pr keeps a commit that reaches a feature's branch on origin after the check", async () => {
    const w = await started();
    const restore = await meddle(w, "switch", lateCommit(w.origin));
    const r = await noPr(w);
    await restore();
    expect([r.code, r.out.split("\n").at(-2)]).toEqual([1, `RESULT ${ID} REFUSED branch_moved`]);
    expect(await late(w, w.origin)).toBe("late");
    expect(w.meta()).toContain("status=triage\n");
  });

  it("keeps each unmerged_commits line within 200 characters with an id of 50", async () => {
    const w = await world();
    const slug = "s".repeat(41);
    const id = `${TODAY}-${slug}`;
    expect(id).toHaveLength(50);
    expect((await w.req(["new", slug])).code).toBe(0);
    await w.commit(w.repo, { "later.txt": "x\n" });
    const merged = await w.req(["close", id], w.repo, {
      STUB_GH_VIEW: view("MERGED", await w.git(w.repo, "rev-parse", "main")),
    });
    // Origin's copy is the older one, so both refusals name "here".
    for (const r of [merged, await w.req(["close", id, "--no-pr"])]) {
      expect(r.out).toContain("REFUSED unmerged_commits");
      const line = r.err.trimEnd();
      expect(line.length).toBeLessThanOrEqual(200);
      expect(line).toContain("here");
      expect(line).toContain(`request.sh pr ${id}`);
      expect(line).not.toContain("--abandon");
    }
    await w.git(w.repo, "push", "-q", "origin", `build/${id}`);
    await w.git(w.repo, "reset", "-q", "--hard", "main");
    const origin = await w.req(["close", id, "--no-pr"]);
    expect(origin.err).toContain("on origin");
    expect(origin.err.trimEnd().length).toBeLessThanOrEqual(200);
  });

  it("closes when the local branch is behind the merged head, also after GitHub deleted the branch", async () => {
    const w = await withTask();
    const github = await w.clone("github", "-b", BR);
    const prHead = await w.commit(github, { "update.txt": "x\n" });
    // GitHub keeps the head of a merged pull request under refs/pull/ after deleting its branch.
    await w.git(github, "push", "-q", "origin", `${prHead}:refs/pull/7/head`, `:${BR}`);
    const r = await closeMerged(w, prHead);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(r.out).toContain(`RESULT ${ID} CLOSED\n`);
    expect(await w.gitMaybe(w.repo, "rev-parse", "-q", "--verify", BR)).toBe("");
  });

  it("is OK again after it worked, even when the answer then has no head", async () => {
    const w = await withTask();
    const prHead = await w.head();
    expect((await closeMerged(w, prHead)).code).toBe(0);
    for (const head of [prHead, ""]) {
      const again = await closeMerged(w, head);
      expect([again.code, again.err]).toEqual([0, ""]);
      expect(again.out).toContain(`RESULT ${ID} CLOSED\n`);
    }
  });

  it.each([
    ["the answer has no head", "", "no_pr_head"],
    ["the head cannot be fetched", "0".repeat(40), "pr_head_missing"],
  ])("refuses and removes nothing when %s", async (_, head, word) => {
    const w = await withTask();
    const before = await kept(w);
    const r = await closeMerged(w, head);
    expect([r.code, r.out]).toEqual([1, `RESULT ${ID} REFUSED ${word}\n`]);
    expect(r.err).toContain("nothing was removed");
    expect(await kept(w)).toEqual(before);
  });

  it("says FETCH_FAILED and removes nothing when origin's branches cannot be listed", async () => {
    const w = await withTask();
    const prHead = await w.head();
    const before = await kept(w);
    // Only `ls-remote` fails: the fetch of main still works.
    const real = (await exec("bash", ["-c", "command -v git"], w.tmp, w.env())).out.trim();
    write(join(w.tmp, "bin"), {
      git: `#!/usr/bin/env bash\n[ "$1" = ls-remote ] && exit 128\nexec "${real}" "$@"\n`,
    });
    chmodSync(join(w.tmp, "bin", "git"), 0o755);
    const r = await closeMerged(w, prHead);
    expect([r.code, r.out]).toEqual([1, `RESULT ${ID} FETCH_FAILED\n`]);
    rmSync(join(w.tmp, "bin", "git"));
    expect(await kept(w)).toEqual(before);
  });

  it("closes after `next` when nothing was added since, and refuses once something is", async () => {
    const w = await withTask();
    const prHead = await w.head();
    await w.pushMain({ "a.txt": "x\n" }); // the squash of the merged PR
    const gh = { STUB_GH_VIEW: view("MERGED", prHead) };
    expect((await w.req(["next", ID], w.repo, gh)).code).toBe(0);
    await w.commit(w.repo, { "later.txt": "x\n" });
    const refused = await closeMerged(w, prHead);
    expect(refused.out).toContain("REFUSED unmerged_commits");
    await w.git(w.repo, "reset", "-q", "--hard", "HEAD~1");
    const r = await closeMerged(w, prHead);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(await w.remoteSha(BR)).toBe("");
  });

  /** A `git` that runs `act` once, just before the first `git <command>`, then goes on as git. */
  const meddle = async (w: World, command: string, act: string) => {
    const real = (await exec("bash", ["-c", "command -v git"], w.tmp, w.env())).out.trim();
    const done = join(w.tmp, "meddled");
    write(join(w.tmp, "bin"), {
      git: `#!/usr/bin/env bash
if [ "$1" = ${command} ] && [ ! -e "${done}" ]; then
  : > "${done}"
  G="${real}"
  ${act}
fi
exec "${real}" "$@"
`,
    });
    chmodSync(join(w.tmp, "bin", "git"), 0o755);
    return async () => {
      expect(existsSync(done), "the moment never came").toBe(true);
      rmSync(join(w.tmp, "bin", "git"));
    };
  };
  /** Shell words that put one new commit on build/<id> of the repository in `dir`. */
  const lateCommit = (dir: string) =>
    `T=$("$G" -C "${dir}" rev-parse 'main^{tree}'); ` +
    `P=$("$G" -C "${dir}" rev-parse -q --verify refs/heads/${BR} || "$G" -C "${dir}" rev-parse main); ` +
    `"$G" -C "${dir}" update-ref refs/heads/${BR} $("$G" -C "${dir}" commit-tree -p $P -m late $T)`;

  /** Origin refused: what was added is kept, the request stays open, claims too. */
  const expectMoved = async (w: World, r: Ran, where: string, removed: string) => {
    expect([r.code, r.out.split("\n").at(-2)]).toEqual([1, `RESULT ${ID} REFUSED branch_moved`]);
    expect(r.err).toContain(`build/${ID} got new commits ${where} while it was being closed`);
    expect(r.err).toContain(`Already removed: ${removed}.`);
    expect(r.out).not.toContain("CLOSED");
    expect(w.meta()).toContain("status=triage\n");
    expect(await w.remoteSha("claim/db-schema")).not.toBe("");
  };
  const claimed = async () => {
    const w = await withTask();
    expect((await w.req(["claim", ID, "db-schema"])).out).toContain("CLAIMED");
    return { w, prHead: await w.head() };
  };
  const late = (w: World, dir: string) => w.git(dir, "log", "-1", "--format=%s", BR);

  it("keeps a commit that reaches origin between the check and the deletion", async () => {
    const { w, prHead } = await claimed();
    const restore = await meddle(w, "switch", lateCommit(w.origin));
    const r = await closeMerged(w, prHead);
    await restore();
    await expectMoved(w, r, "on origin", "nothing");
    expect(await late(w, w.origin)).toBe("late");
    expect(await w.git(w.repo, "rev-parse", BR)).toBe(prHead);
  });

  it.each(["switch", "update-ref"])(
    "keeps a commit made here after the check, just before `git %s`",
    async (moment) => {
      const { w, prHead } = await claimed();
      const restore = await meddle(w, moment, lateCommit(w.repo));
      const r = await closeMerged(w, prHead);
      await restore();
      await expectMoved(w, r, "here", `origin's build/${ID}`);
      expect(await late(w, w.repo)).toBe("late");
      expect(await w.remoteSha(BR)).toBe("");
    },
  );

  it.each(["switch", "update-ref"])(
    "closes when the local branch is gone just before `git %s`",
    async (moment) => {
      const { w, prHead } = await claimed();
      const restore = await meddle(w, moment, `"$G" -C "${w.repo}" update-ref -d refs/heads/${BR}`);
      const r = await closeMerged(w, prHead);
      await restore();
      expect([r.code, r.err]).toEqual([0, ""]);
      expect(r.out).toContain(`RESULT ${ID} CLOSED\n`);
      expect(await w.gitMaybe(w.repo, "rev-parse", "-q", "--verify", `refs/heads/${BR}`)).toBe("");
      expect(await w.remoteSha(BR)).toBe("");
      expect(await w.remoteSha("claim/db-schema")).toBe("");
      expect(w.meta()).toContain("status=done\n");
    },
  );

  it("keeps a branch that appears on origin after the check found none", async () => {
    const { w, prHead } = await claimed();
    await w.git(w.origin, "update-ref", "-d", `refs/heads/${BR}`);
    const restore = await meddle(w, "switch", lateCommit(w.origin));
    const r = await closeMerged(w, prHead);
    await restore();
    await expectMoved(w, r, "on origin", "nothing");
    expect(await late(w, w.origin)).toBe("late");
  });

  it("keeps a branch that appears here after the check found none", async () => {
    const { w, prHead } = await claimed();
    await w.git(w.repo, "switch", "-q", "main");
    await w.git(w.repo, "branch", "-q", "-D", BR);
    const restore = await meddle(w, "switch", lateCommit(w.repo));
    const r = await closeMerged(w, prHead);
    await restore();
    await expectMoved(w, r, "here", `origin's build/${ID}`);
    expect(await late(w, w.repo)).toBe("late");
  });

  it("keeps the branch another worktree holds, and says so only when it did not move", async () => {
    const { w, prHead } = await claimed();
    await w.git(w.repo, "switch", "-q", "main");
    const held = join(w.tmp, "wt-req");
    await w.git(w.repo, "worktree", "add", "-q", held, BR);
    const restore = await meddle(w, "switch", lateCommit(w.repo));
    const moved = await closeMerged(w, prHead);
    await restore();
    await expectMoved(w, moved, "here", `origin's build/${ID}`);
    await w.git(w.repo, "update-ref", `refs/heads/${BR}`, prHead);
    const r = await closeMerged(w, prHead);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(r.out).toContain(`RESULT ${ID} CLOSED branch_kept`);
    expect(await w.git(w.repo, "rev-parse", BR)).toBe(prHead);
  });

  it("removes the branch's settings with it", async () => {
    const w = await withTask();
    const remote = () => w.gitMaybe(w.repo, "config", "--get", `branch.${BR}.remote`);
    expect(await remote()).toBe("origin");
    expect((await closeMerged(w, await w.head())).code).toBe(0);
    expect(await remote()).toBe("");
  });

  it("still closes, with a note, when origin does not let the branch be deleted", async () => {
    const w = await withTask();
    write(join(w.origin, "hooks"), { "pre-receive": "#!/usr/bin/env bash\nexit 1\n" });
    chmodSync(join(w.origin, "hooks", "pre-receive"), 0o755);
    const r = await closeMerged(w, await w.head());
    expect(r.code).toBe(0);
    expect(r.err).toContain(`Note: could not delete origin's ${BR}.`);
    expect(r.out).toContain(`RESULT ${ID} CLOSED\n`);
  });

  it("says FETCH_FAILED when the deletion fails and origin cannot be asked why", async () => {
    const w = await withTask();
    const prHead = await w.head();
    const restore = await meddle(
      w,
      "push",
      `printf '#!/usr/bin/env bash\\n[ "$1" = ls-remote ] || [ "$1" = push ] && exit 128\\nexec %s "$@"\\n' "$G" > "$0"; exit 128`,
    );
    const r = await closeMerged(w, prHead);
    await restore();
    expect([r.code, r.out.split("\n").at(-2)]).toEqual([1, `RESULT ${ID} FETCH_FAILED`]);
    expect(w.meta()).toContain("status=triage\n");
    expect(await w.git(w.repo, "rev-parse", BR)).toBe(prHead);
    expect(await w.remoteSha(BR)).toBe(prHead);
  });

  it("says FETCH_FAILED and removes nothing when the newer commits cannot be listed", async () => {
    const { w, prHead } = await claimed();
    await w.commit(w.repo, { "later.txt": "x\n" });
    const tip = await w.head();
    const restore = await meddle(w, "rev-list", "exit 128");
    const r = await closeMerged(w, prHead);
    await restore();
    expect([r.code, r.out]).toEqual([1, `RESULT ${ID} FETCH_FAILED\n`]);
    expect(await w.git(w.repo, "rev-parse", BR)).toBe(tip);
    expect(await w.remoteSha(BR)).toBe(prHead);
  });

  it("does not take a branch name for the merged head", async () => {
    const w = await withTask();
    const before = await kept(w);
    const r = await closeMerged(w, BR);
    expect([r.code, r.out]).toEqual([1, `RESULT ${ID} REFUSED no_pr_head\n`]);
    expect(await kept(w)).toEqual(before);
  });

  it("--abandon still throws away commits that no pull request had", async () => {
    const w = await withTask();
    await w.commit(w.repo, { "later.txt": "x\n" });
    const r = await w.req(["close", ID, "--abandon"], w.repo, {
      STUB_GH_VIEW: view("MERGED", ""),
    });
    expect(r.code).toBe(0);
    expect(await w.gitMaybe(w.repo, "rev-parse", "-q", "--verify", BR)).toBe("");
  });
});

describe.concurrent("request.sh mark and status", () => {
  it("mark stores a known status for the loop script and refuses an unknown one", async () => {
    const w = await started();
    expect((await w.req(["mark", ID, "needs_user"])).out).toContain("MARKED needs_user");
    expect((await w.req(["status", ID])).out).toContain(`${ID} needs_user ${BR} pr=`);
    expect((await w.req(["mark", ID, "handed_over"])).out).toContain("MARKED handed_over");
    expect((await w.req(["mark", ID, "sleeping"])).code).toBe(2);
    expect((await w.req(["status"])).out).toContain(
      "The big picture of a request is in .build/requests/<id>/board.md.",
    );
  });
});

describe.concurrent("request.sh overlap (two builders)", () => {
  it("lists the other builder's open branch, its areas, and the files both requests change", async () => {
    const w = await world();
    await w.otherPushes("build/20260102-page-brief", [
      "apps/web/page.tsx",
      "packages/db/schema.ts",
    ]);
    expect((await w.req(["new", "demo"])).code).toBe(0);
    await w.taskBranch("task-a", "apps/web/page.tsx", "ours\n");
    expect((await w.req(["integrate", ID, "T1", "task-a", "feat(web): page"])).code).toBe(0);

    const r = await w.req(["overlap", ID]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/BRANCH build\/20260102-page-brief files=2 last=Test, /);
    expect(r.out).toContain("  AREA apps/web 1");
    expect(r.out).toContain("  AREA packages/db 1");
    expect(r.out).toContain("  SHARED apps/web/page.tsx");
    expect(r.out).not.toContain("SHARED packages/db/schema.ts");
    expect(r.out).toContain("RESULT overlap OK branches=1 shared=1");
    // Our own pushed branch is not "the other builder's".
    expect(r.out).not.toContain(`BRANCH ${BR}`);

    // Without an id there is nothing to compare with; --files lists every changed file.
    const all = await w.req(["overlap", "--files"]);
    expect(all.out).toContain("  FILE packages/db/schema.ts");
    expect(all.out).not.toContain("SHARED");
    expect(all.out).not.toContain(`BRANCH ${BR}`);
  });

  it("reports no branches when nobody else has one open, and NO_REMOTE without an origin", async () => {
    const w = await started();
    expect((await w.req(["overlap", ID])).out).toContain("RESULT overlap OK branches=0 shared=0");
    await w.git(w.repo, "remote", "remove", "origin");
    const r = await w.req(["overlap", ID]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("NO_REMOTE");
  });

  it("skips every request of this clone, also one run from another worktree", async () => {
    const w = await withTask();
    const wt2 = join(w.tmp, "wt-second");
    await w.git(w.repo, "worktree", "add", "-q", "--detach", wt2, "main");
    expect((await w.req(["new", "second"], wt2)).code).toBe(0);
    await w.commit(wt2, { "s.txt": "s\n" });
    expect((await w.req(["push", "20260105-second"], wt2)).out).toContain("PUSHED");
    const r = await w.req(["overlap"]);
    expect(r.out).not.toContain("BRANCH build/");
    expect(r.out).toContain("RESULT overlap OK branches=0");
  });

  it("drops a branch that was squash-merged but not deleted, and a branch equal to main", async () => {
    const w = await world();
    const other = await w.otherPushes("build/20260102-page-brief", ["apps/web/page.tsx"]);
    await w.git(w.repo, "push", "-q", "origin", "main:refs/heads/build/20260102-empty");
    expect((await w.req(["new", "demo"])).code).toBe(0);
    await w.taskBranch("task-a", "apps/web/page.tsx", "theirs\n");
    expect((await w.req(["integrate", ID, "T1", "task-a", "feat: page"])).code).toBe(0);
    expect((await w.req(["overlap", ID])).out).toContain("BRANCH build/20260102-page-brief");
    // GitHub squash-merges it; the branch stays.
    await w.git(other, "switch", "-q", "main");
    await w.git(other, "merge", "-q", "--squash", "build/20260102-page-brief");
    await w.git(other, "commit", "-q", "-m", "feat: theirs (#1)");
    await w.git(other, "push", "-q", "origin", "main");
    const r = await w.req(["overlap", ID]);
    expect(r.out).not.toContain("BRANCH build/20260102-page-brief");
    expect(r.out).not.toContain("20260102-empty");
    expect(r.out).toContain("RESULT overlap OK branches=0 shared=0");
  });

  it("says shared=n/a when this clone has no such request, and lists the claims", async () => {
    const w = await world();
    await w.otherPushes("build/20260102-page-brief", ["apps/web/page.tsx"]);
    expect((await w.req(["claim", "20260102-page-brief", "db-schema"])).out).toContain("CLAIMED");
    const r = await w.req(["overlap", "20260105-demo"]);
    expect(r.out).toMatch(/\nCLAIM db-schema 20260102-page-brief Test, \d+ seconds? ago\n/);
    expect(r.out).toContain("RESULT overlap OK branches=1 shared=n/a");
  });

  it("sees the other builder's branches from a single-branch clone too", async () => {
    const w = await world();
    await w.otherPushes("build/20260102-page-brief", ["apps/web/page.tsx"]);
    const single = await w.clone("single", "--single-branch", "-b", "main");
    const r = await w.req(["overlap"], single);
    expect(r.out).toContain("BRANCH build/20260102-page-brief files=1");
    expect(r.out).toContain("RESULT overlap OK branches=1");
  });
});

describe.concurrent("request.sh adopt (two builders)", () => {
  it("checks out a request the other builder pushed and makes its local folder", async () => {
    const w = await world();
    await w.otherPushes("build/20260102-page-brief", ["apps/web/page.tsx"]);
    const r = await w.req(["adopt", "20260102-page-brief", "--kind", "spike", "--size", "large"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("ID=20260102-page-brief");
    expect(await w.branchNow()).toBe("build/20260102-page-brief");
    expect(existsSync(join(w.repo, "apps/web/page.tsx"))).toBe(true);
    const m = w.meta("20260102-page-brief");
    expect(m).not.toContain("issue=");
    expect(m).toContain("kind=spike\n");
    expect(m).toContain("size=large\n");
    expect((await w.req(["status", "20260102-page-brief"])).out).toContain(
      "20260102-page-brief running build/20260102-page-brief",
    );
    // A request nobody pushed cannot be adopted; a kind that is not one is refused.
    await w.git(w.repo, "switch", "-q", "main");
    expect((await w.req(["adopt", "20260102-nothing"])).out).toContain("REFUSED no_remote_branch");
    expect((await w.req(["adopt", "20260102-nothing", "--kind", "feature"])).code).toBe(2);
  });

  it("works after the other builder replaced the branch, and remembers origin's tip as our last push", async () => {
    const w = await world();
    const other = await w.otherPushes("build/20260102-page-brief", ["apps/web/page.tsx"]);
    expect((await w.req(["overlap"])).out).toContain("BRANCH build/20260102-page-brief");
    await w.git(other, "commit", "-q", "--amend", "-m", "feat: theirs, again");
    await w.git(other, "push", "-q", "-f", "origin", "build/20260102-page-brief");
    const r = await w.req(["adopt", "20260102-page-brief"]);
    expect(r.code).toBe(0);
    expect(await w.head()).toBe(await w.head(other));
    expect(w.lastPush("20260102-page-brief")).toBe(await w.head(other));
  });

  it("refuses a dirty checkout, an existing folder and an existing branch", async () => {
    const w = await world();
    await w.otherPushes("build/20260102-page-brief", ["apps/web/page.tsx"]);
    const before = await w.head();
    writeFileSync(join(w.repo, "stray.txt"), "x\n");
    expect((await w.req(["adopt", "20260102-page-brief"])).out).toContain("REFUSED dirty");
    rmSync(join(w.repo, "stray.txt"));
    mkdirSync(join(w.repo, ".build", "requests", "20260102-page-brief"), { recursive: true });
    expect((await w.req(["adopt", "20260102-page-brief"])).out).toContain("REFUSED request_exists");
    rmSync(join(w.repo, ".build", "requests", "20260102-page-brief"), { recursive: true });
    await w.git(w.repo, "branch", "build/20260102-page-brief", "main");
    expect((await w.req(["adopt", "20260102-page-brief"])).out).toContain("REFUSED branch_exists");
    expect(await w.head()).toBe(before);
    expect(await w.branchNow()).toBe("main");
  });

  it("--again takes back a request this clone handed over, from origin's newer tip", async () => {
    const w = await world();
    // The other builder starts it and hands it to us; we work on it and hand it back.
    const other = await w.clone("other");
    expect((await w.req(["new", "brief"], other, { TEAM_TODAY: "20260103" })).code).toBe(0);
    await w.commit(other, { "o.txt": "o\n" });
    expect((await w.req(["push", "20260103-brief"], other)).out).toContain("PUSHED");
    expect((await w.req(["close", "20260103-brief", "--handover"], other)).out).toContain("CLOSED");
    expect((await w.req(["adopt", "20260103-brief"])).code).toBe(0);
    const ours = await w.commit(w.repo, { "r.txt": "r\n" });
    expect((await w.req(["push", "20260103-brief"])).out).toContain("PUSHED");
    expect((await w.req(["close", "20260103-brief", "--handover"])).out).toContain("CLOSED");

    expect((await w.req(["adopt", "20260103-brief"], other)).out).toContain(
      "REFUSED request_exists",
    );
    const r = await w.req(["adopt", "20260103-brief", "--again"], other);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/OLD_DIR=.*\.build\/requests\/20260103-brief\.old-\d{8}T\d{6}Z/);
    expect(await w.head(other)).toBe(ours);
    expect(w.meta("20260103-brief", other)).toContain("status=running\n");
    const old = readdirSync(join(other, ".build", "requests")).filter((d) =>
      d.startsWith("20260103-brief.old-"),
    );
    expect(old).toHaveLength(1);
    expect(w.lastPush("20260103-brief", other)).toBe(ours);
  });
});
