import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { main } from "../../../../scripts/devflow/cli.ts";
import { createContext } from "../../../../scripts/devflow/core/context.ts";
import { cleanup, minimal, put, temp, thrown } from "./helpers.ts";

// Some tests start git, which takes long on a busy computer.
vi.setConfig({ testTimeout: 60_000 });
afterAll(cleanup);

/** A folder that looks like a git checkout to a search for `.git`. */
function checkout(config?: string): string {
  const root = temp();
  mkdirSync(join(root, ".git"));
  if (config !== undefined) put(join(root, "devflow.config.json"), config);
  return root;
}

const context = (cwd: string) =>
  createContext({ cwd, env: { HOME: cwd }, out: () => {}, err: () => {} }, "optional", () => {});

async function status(cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["status"], {
    cwd,
    env: { HOME: cwd },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return { code, out, err };
}

describe('needsConfig "optional"', () => {
  it("works without a settings file, and then has no settings", async () => {
    const root = checkout();
    const ctx = context(root);
    expect([ctx.root, ctx.hasConfig]).toEqual([root, false]);
    expect(thrown(() => ctx.config).message).toBe("this command has no project settings");
    expect((await status(root)).code).toBe(0);
  });

  it("reads a valid settings file at the top of the checkout", () => {
    const ctx = context(checkout(JSON.stringify(minimal())));
    expect([ctx.hasConfig, ctx.config.name]).toEqual([true, "acme-app"]);
  });

  it.each([
    ["is not JSON", "{", "REFUSED devflow.config.json cannot be read as JSON"],
    ["misses fields", '{"version":1}', /^REFUSED devflow\.config\.json has [0-9]+ problems/],
  ])("refuses a settings file that %s, with exit 1", async (_, text, answer) => {
    const run = await status(checkout(text));
    expect(run.code).toBe(1);
    expect(run.out).toEqual([expect.stringMatching(answer)]);
  });

  it("finds the top of the checkout from a sub-folder", () => {
    const root = checkout(JSON.stringify(minimal()));
    mkdirSync(join(root, "a/b"), { recursive: true });
    const ctx = context(join(root, "a/b"));
    expect([ctx.root, ctx.cwd, ctx.hasConfig]).toEqual([root, join(root, "a/b"), true]);
  });

  it("does not read a settings file below the top", () => {
    const root = checkout();
    put(join(root, "a/devflow.config.json"), "{");
    expect(context(join(root, "a")).hasConfig).toBe(false);
  });

  it("takes a git worktree, where .git is a file, as a checkout of its own", () => {
    const main_ = temp();
    const env = { PATH: process.env.PATH, HOME: main_, GIT_CONFIG_GLOBAL: "/dev/null" };
    const git = (...args: string[]) => execFileSync("git", args, { cwd: main_, env });
    git("init", "-q", "-b", "main");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-qm",
      "x",
      "--allow-empty",
    );
    const tree = join(temp(), "tree");
    git("worktree", "add", "-q", tree);
    expect(statSync(join(tree, ".git")).isFile()).toBe(true);
    expect(context(tree).root).toBe(tree);
  });

  it("refuses a folder outside git", async () => {
    const dir = temp();
    expect(existsSync(join(dir, ".git"))).toBe(false);
    expect(await status(dir)).toEqual({
      code: 1,
      out: ["REFUSED not inside a git checkout"],
      err: [],
    });
  });
});
