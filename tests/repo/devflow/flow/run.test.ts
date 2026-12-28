import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Ctx, createContext } from "../../../../scripts/devflow/core/context.ts";
import { Failure, Refusal } from "../../../../scripts/devflow/core/output.ts";
import {
  type GitRead,
  ghSignedIn,
  gitRead,
  type Step,
  type StepResult,
  step,
  stepFailed,
} from "../../../../scripts/devflow/flow/run.ts";
import { cleanup, KEY, put, type Sandbox, sandbox } from "./helpers.ts";

vi.setConfig({ testTimeout: 120_000 });
afterEach(cleanup);

function ctxFor(s: Sandbox, env: Record<string, string> = {}): Ctx {
  const io = { cwd: s.cwd, env: { ...s.env, HOME: s.home, ...env }, out() {}, err() {} };
  return createContext(io, "optional", () => {});
}

describe("what a started program is given", () => {
  it("sees no variable whose name starts with DEVFLOW_, though the key is set", async () => {
    const s = await sandbox({ stubRequest: true });
    put(s.cwd, { "scripts/team/request.sh": "env\n" });
    const result = await step(
      ctxFor(s, {
        DEVFLOW_LINEAR_KEY: KEY,
        DEVFLOW_ME: "someone",
        DEVFLOW_ANYTHING: "x",
        OTHER_DEVFLOW_X: "kept",
      }),
      "overlap",
    );
    expect(result.lines).toContain("OTHER_DEVFLOW_X=kept");
    expect(result.lines.filter((line) => line.startsWith("DEVFLOW_"))).toEqual([]);
    expect(result.lines.join("\n")).not.toContain(KEY);
  });

  it("gets arguments with spaces, quotes, $(...) and a leading dash as they were given", async () => {
    const s = await sandbox({ stubRequest: true });
    const args = [
      "a b",
      `say "it's"`,
      "$(touch ran)",
      "`touch ran`",
      "-n",
      "--title",
      "a;touch ran",
      "",
    ];
    await step(ctxFor(s), "pr", ...args);
    expect(s.requestCalls()).toEqual([["pr", ...args]]);
    expect(existsSync(join(s.cwd, "ran"))).toBe(false);
  });
});

describe("step", () => {
  it("takes the word and the rest of the last RESULT line, and keeps the other lines", async () => {
    const s = await sandbox({ stubRequest: true });
    s.answers("pr", {
      out: "RESULT x FIRST one\nnote\n\nRESULT 20260105-demo PR_OPEN https://example.com/1 more\n",
      err: "warned\n",
    });
    expect(await step(ctxFor(s), "pr", "20260105-demo")).toEqual({
      ok: true,
      word: "PR_OPEN",
      rest: "https://example.com/1 more",
      lines: ["RESULT x FIRST one", "note"],
      err: ["warned"],
    });
  });

  it("is not ok when the script exits with another code than 0", async () => {
    const s = await sandbox({ stubRequest: true });
    s.answers("close", { out: "RESULT x REFUSED dirty\n", code: 1 });
    expect(await step(ctxFor(s), "close", "x")).toMatchObject({ ok: false, word: "REFUSED" });
  });

  it("has no word when there is no RESULT line, as `new` prints none", async () => {
    const s = await sandbox({ stubRequest: true });
    s.answers("new", { out: "ID=x\n" });
    expect(await step(ctxFor(s), "new", "x")).toMatchObject({ word: "", lines: ["ID=x"] });
  });

  it("refuses a project without scripts/team/request.sh", async () => {
    const s = await sandbox({ stubRequest: true });
    rmSync(join(s.cwd, "scripts/team/request.sh"));
    await expect(step(ctxFor(s), "overlap")).rejects.toThrow(
      new Refusal("this project has no scripts/team/request.sh"),
    );
  });

  it.each(["integrate", "push", "sync", "mark", "claim", "--help"])(
    "does not run request.sh %s",
    async (name) => {
      const s = await sandbox({ stubRequest: true });
      await expect(step(ctxFor(s), name as Step)).rejects.toThrow(/not one that is run/);
      expect(s.requestCalls()).toEqual([]);
    },
  );
});

describe("stepFailed", () => {
  const result = (word: string, rest = "", lines: string[] = [], err: string[] = []) =>
    ({ ok: false, word, rest, lines, err }) satisfies StepResult;

  it("makes REFUSED a Refusal with the script's reason", () => {
    const error = stepFailed(result("REFUSED", "pr_not_merged"));
    expect(error).toBeInstanceOf(Refusal);
    expect(error.message).toBe("pr_not_merged");
  });

  it.each([
    ["CONFLICT", "", "CONFLICT"],
    ["CHECK_FAILED", "logs/pr.log", "CHECK_FAILED logs/pr.log"],
    ["NO_REMOTE", "", "NO_REMOTE"],
    ["GH_FAILED", "", "GH_FAILED"],
    ["", "", "request.sh failed without a result"],
    ["FAILED", "update_main", "update_main"],
    ["FAILED", "", "request.sh failed without a result"],
  ])("makes %j a Failure with the word and the rest", (word, rest, message) => {
    const error = stepFailed(result(word, rest));
    expect(error).toBeInstanceOf(Failure);
    expect(error.message).toBe(message);
  });

  it("gives every CONFLICT_FILE line and the last five stderr lines, each one answer line", () => {
    const files = Array.from({ length: 7 }, (_, i) => `CONFLICT_FILE f${i}`);
    const err = ["1", "2", "3", "4", "5", "6", `7${"x".repeat(300)}`];
    const error = stepFailed(result("CONFLICT", "", ["other", ...files], err)) as Failure & {
      details: string[];
    };
    expect(error.details.slice(0, -1)).toEqual([...files, "3", "4", "5", "6"]);
    expect(Array.from(error.details.at(-1) as string)).toHaveLength(200);
  });
});

describe("ghSignedIn and gitRead", () => {
  it("says whether gh auth status exits with 0, and asks nothing else", async () => {
    const s = await sandbox();
    expect(await ghSignedIn(ctxFor(s))).toBe(true);
    s.signOut();
    expect(await ghSignedIn(ctxFor(s))).toBe(false);
    expect(s.ghCalls()).toBe("auth status\nauth status\n");
  });

  it("answers for a program that is not there, instead of throwing", async () => {
    const s = await sandbox();
    const ctx = ctxFor(s, { PATH: join(s.cwd, "nothing") });
    expect(await ghSignedIn(ctx)).toBe(false);
    expect((await gitRead(ctx, "status")).code).toBe(127);
  });

  it("runs a reading git command in the root, with its arguments", async () => {
    const s = await sandbox();
    const read = await gitRead(ctxFor(s), "rev-parse", "--abbrev-ref", "HEAD");
    expect(read).toMatchObject({ code: 0, out: "main\n" });
    expect((await gitRead(ctxFor(s), "remote get-url", "origin")).out).toBe(`${s.origin}\n`);
  });

  it.each(["push", "commit", "config", "worktree add", "remote set-url"])(
    "does not run git %s",
    async (what) => {
      const s = await sandbox();
      await expect(gitRead(ctxFor(s), what as GitRead)).rejects.toThrow(/only reads/);
    },
  );

  it.each(
    [
      ["refs/heads/zz", "refs/heads/other"],
      ["--delete", "refs/heads/zz"],
      ["--del", "refs/heads/zz"],
      ["--dele", "refs/heads/zz"],
      ["-d", "refs/heads/zz"],
      ["-qd", "refs/heads/zz"],
      ["-dq", "refs/heads/zz"],
      ["-q", "--del", "refs/heads/zz"],
      ["-mwhy", "refs/heads/zz", "refs/heads/other"],
      ["-m", "why", "refs/heads/zz"],
      ["--", "refs/heads/zz"],
      ["-q"],
    ].map((args) => [args.join(" "), args] as const),
  )("does not let symbolic-ref through with %s, and the ref stays", async (_, args) => {
    const s = await sandbox();
    await s.git("symbolic-ref", "refs/heads/zz", "refs/heads/main");
    await expect(gitRead(ctxFor(s), "symbolic-ref", ...args)).rejects.toThrow(/only reads/);
    expect(await s.git("symbolic-ref", "refs/heads/zz")).toBe("refs/heads/main");
  });

  it.each([
    [["-q", "HEAD"], "refs/heads/main"],
    [["--quiet", "HEAD"], "refs/heads/main"],
    [["-q", "--short", "HEAD"], "main"],
  ])("lets symbolic-ref read with %j", async (args, out) => {
    const s = await sandbox();
    expect(await gitRead(ctxFor(s), "symbolic-ref", ...args)).toMatchObject({
      code: 0,
      out: `${out}\n`,
    });
  });
});

describe("gitRead with rev-list", () => {
  it.each([
    [["--max-count=1", "HEAD"]],
    [["--first-parent", "--parents", "HEAD"]],
    [["--format=%s", "HEAD"]],
    [["--max-count=1", "HEAD..HEAD"]],
  ])("lets through %j", async (args) => {
    const s = await sandbox();
    expect(await gitRead(ctxFor(s), "rev-list", ...args)).toMatchObject({ code: 0, err: "" });
  });

  it.each(
    [
      "--all",
      "--objects",
      "--stdin",
      "--max-count=2",
      "--max-count",
      "-n1",
      "--format=%H",
      "--pretty=%s",
      "--first",
      "--output=ran",
      "--",
    ].map((option) => [option] as const),
  )("does not let it through with %s", async (option) => {
    const s = await sandbox();
    await expect(gitRead(ctxFor(s), "rev-list", "HEAD", option)).rejects.toThrow(/only reads/);
  });
});

describe.each([
  ["merge-tree", ["--write-tree"]],
  ["diff-tree", ["-r", "--name-only", "--no-renames", "--ignore-submodules=none"]],
] as const)("gitRead with %s", (what, options) => {
  async function commit() {
    const s = await sandbox();
    return { ctx: ctxFor(s), sha: await s.git("rev-parse", "HEAD") };
  }

  it("lets through its options with two full commit ids", async () => {
    const { ctx, sha } = await commit();
    expect(await gitRead(ctx, what, ...options, sha, sha)).toMatchObject({ code: 0, err: "" });
  });

  it.each([
    ["no options", (sha: string) => [sha, sha]],
    ["one id", (sha: string) => [...options, sha]],
    ["three ids", (sha: string) => [...options, sha, sha, sha]],
    ["a name", (sha: string) => [...options, sha, "HEAD"]],
    ["a short id", (sha: string) => [...options, sha, sha.slice(0, 12)]],
    ["one more option", (sha: string) => [...options, "--stdin", sha, sha]],
    ["another option in place", (sha: string) => ["-z", ...options.slice(1), sha, sha]],
    ["an option as an id", (sha: string) => [...options, sha, "--stdin"]],
  ])("does not let it through with %s", async (_, args) => {
    const { ctx, sha } = await commit();
    await expect(gitRead(ctx, what, ...args(sha))).rejects.toThrow(/only reads/);
  });
});
