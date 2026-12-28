import { execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Ctx, createContext } from "../../../../scripts/devflow/core/context.ts";
import {
  newestReview,
  openRequest,
  readChecked,
  requestFile,
  SAFE_BRANCH,
  taskReport,
} from "../../../../scripts/devflow/flow/files.ts";
import { cleanup, put, type Sandbox, sandbox } from "./helpers.ts";

// Run before a file is opened, or before its first bytes are read: to change it in the moment
// between a check and the read.
const swap = vi.hoisted(() => ({
  run: null as null | (() => void),
  reading: null as null | (() => void),
}));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const openSync: typeof fs.openSync = (...args) => {
    const run = swap.run;
    swap.run = null;
    run?.();
    return fs.openSync(...args);
  };
  const readSync = ((...args: Parameters<typeof fs.readSync>) => {
    const run = swap.reading;
    swap.reading = null;
    run?.();
    return fs.readSync(...args);
  }) as typeof fs.readSync;
  return { ...fs, default: { ...fs, openSync, readSync }, openSync, readSync };
});

vi.setConfig({ testTimeout: 120_000 });
afterEach(async () => {
  swap.run = null;
  swap.reading = null;
  await cleanup();
});

const ID = "20260101-first";

function ctxFor(s: Sandbox): Ctx {
  const io = { cwd: s.cwd, env: { ...s.env, HOME: s.home }, out() {}, err() {} };
  return createContext(io, "optional", () => {});
}

const board = (branch: string, task = "T3") =>
  [
    "| Task | Title | Group | Status | Rounds | Branch |",
    "|---|---|---|---|---|---|",
    `| ${task} | x | G1 | dev | 0 | ${branch} |`,
  ].join("\n");

async function request(files: Record<string, string> = {}) {
  const s = await sandbox({ origin: false });
  s.writeRequest(ID, {}, files);
  const ctx = ctxFor(s);
  return { s, ctx, r: openRequest(ctx, ID), dir: s.request(ID) };
}

/** What is thrown, with the lines for stderr. */
async function refused(run: () => unknown): Promise<string> {
  try {
    await run();
  } catch (error) {
    const { message, details = [] } = error as Error & { details?: string[] };
    return [message, ...details].join("\n");
  }
  throw new Error("nothing was thrown");
}

describe("requestFile", () => {
  it("finds a name with or without .md, and one folder deep", async () => {
    const { r, dir } = await request({ "plan.md": "p", "reports/T3.md": "r", notes: "n" });
    expect(requestFile(r, "plan")).toBe(join(dir, "plan.md"));
    expect(requestFile(r, "plan.md")).toBe(join(dir, "plan.md"));
    expect(requestFile(r, "reports/T3")).toBe(join(dir, "reports/T3.md"));
    expect(requestFile(r, "notes")).toBe(join(dir, "notes"));
  });

  it.each([
    ["../secret", "must not hold .."],
    ["a..b", "must not hold .."],
    ["/etc/hosts", "must not start with / or ~"],
    ["~/x", "must not start with / or ~"],
    ["a\\b", "not a file name"],
    ["a\nb", "not a file name"],
    [".env", "a dot file or .env"],
    ["reports/.hidden", "a dot file or .env"],
    ["prod.ENV", "a dot file or .env"],
    ["a/b/c", "at most one folder deep"],
    ["reports/", "at most one folder deep"],
  ])("refuses the name %j", async (name, why) => {
    const { r } = await request({ "reports/T3.md": "r", "reports/.hidden": "h", "prod.ENV": "e" });
    expect(await refused(() => requestFile(r, name))).toContain(why);
  });

  it("names at most 20 of the files that are there, without dot files", async () => {
    const files = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`f${10 + i}.md`, "x"]));
    const { r } = await request({ ...files, ".secret": "s", "reports/T1.md": "r" });
    const text = await refused(() => requestFile(r, "nothing"));
    expect(text).toContain("no file nothing in 20260101-first");
    expect(text).toContain("\n  f10.md\n");
    expect(text).not.toContain(".secret");
    // meta and f10 to f28 are the first 20; six more are left.
    expect(text.split("\n").filter((l) => /^ {2}(f|meta|reports)/.test(l))).toHaveLength(20);
    expect(text).toContain("... and 7 more");
  });

  it.each([
    ["a link to a file outside", "out"],
    ["a link to the .env of the project", "env"],
    ["a link to a dot file inside the folder", "dot"],
    ["a folder that is a link out", "dir/x"],
    ["a hard link", "hard"],
    ["a folder of that name", "folder"],
    ["a pipe", "pipe"],
    ["a file over 1000000 bytes", "big"],
  ])("refuses %s", async (_, name) => {
    const { s, r, dir } = await request({ ".hidden.md": "h" });
    put(s.cwd, { ".env": "SECRET=made-up\n" });
    put(s.home, { "outside.md": "o", "dir/x.md": "x" });
    symlinkSync(join(s.home, "outside.md"), join(dir, "out.md"));
    symlinkSync(join(s.cwd, ".env"), join(dir, "env.md"));
    symlinkSync(join(dir, ".hidden.md"), join(dir, "dot.md"));
    symlinkSync(join(s.home, "dir"), join(dir, "dir"));
    linkSync(join(s.home, "outside.md"), join(dir, "hard.md"));
    mkdirSync(join(dir, "folder.md"));
    execFileSync("mkfifo", [join(dir, "pipe.md")]);
    writeFileSync(join(dir, "big.md"), "x".repeat(1_000_001));
    const why: Record<string, string> = {
      out: "a link is not followed",
      env: "a link is not followed",
      dot: "a link is not followed",
      "dir/x": "a link is not followed",
      hard: "second hard link",
      folder: "no file folder",
      pipe: "not a regular file",
      big: "over 1000000 bytes",
    };
    expect(await refused(() => requestFile(r, name))).toContain(why[name]);
  });

  it.each(["inside.md", "sub/x", "reviews/T3-r1.md"])(
    "refuses %s when it is reached through a link that stays inside the folder",
    async (name) => {
      const { r, dir } = await request({ "plan.md": "p", "real/x.md": "x" });
      symlinkSync(join(dir, "plan.md"), join(dir, "inside.md"));
      symlinkSync(join(dir, "real"), join(dir, "sub"));
      mkdirSync(join(dir, "reviews"));
      symlinkSync(join(dir, "plan.md"), join(dir, "reviews/T3-r1.md"));
      expect(await refused(() => requestFile(r, name))).toContain("a link is not followed");
    },
  );

  it("refuses a request folder that is a link", async () => {
    const s = await sandbox({ origin: false });
    const ctx = ctxFor(s);
    s.writeRequest(ID, {}, { "plan.md": "p" });
    renameSync(s.request(ID), join(s.home, "moved"));
    symlinkSync(join(s.home, "moved"), s.request(ID));
    expect(await refused(() => openRequest(ctx, ID))).toContain("leaves its folder through a link");
  });

  it("names no file of a request folder that is a link, also for a caller that read it", async () => {
    const { s, r, dir } = await request({ "private-name.md": "p" });
    renameSync(dir, join(s.home, "moved"));
    symlinkSync(join(s.home, "moved"), dir);
    const text = await refused(() => requestFile(r, "nothing"));
    expect(text).toContain("leaves its folder through a link");
    expect(text).not.toContain("private-name");
  });

  it.each(["meta", "issue"])("does not open %s when it is a link", async (name) => {
    const { s, ctx, dir } = await request();
    put(s.home, { other: "status=done\n" });
    rmSync(join(dir, name), { force: true });
    symlinkSync(join(s.home, "other"), join(dir, name));
    expect(await refused(() => openRequest(ctx, ID))).toContain(
      `not a regular file: ${ID}/${name}`,
    );
  });
});

describe("readChecked", () => {
  it("returns the text, and refuses bytes that are not UTF-8", async () => {
    const { ctx, r, dir } = await request({ "a.md": "made-up ü" });
    expect(readChecked(ctx, requestFile(r, "a"), "a")).toBe("made-up ü");
    writeFileSync(join(dir, "b.md"), Buffer.from([0x61, 0xff]));
    expect(await refused(() => readChecked(ctx, join(dir, "b.md"), "b"))).toContain("not UTF-8");
  });

  it.each([
    [
      "the file is swapped for another one",
      (dir: string) => {
        writeFileSync(join(dir, "new"), "other");
        renameSync(join(dir, "new"), join(dir, "sub/a.md"));
      },
    ],
    [
      "its folder is swapped for a link",
      (dir: string) => {
        renameSync(join(dir, "sub"), join(dir, "moved"));
        symlinkSync(join(dir, "moved"), join(dir, "sub"));
      },
    ],
  ])("refuses when %s between the check and the read", async (_, change) => {
    const { ctx, r, dir } = await request({ "sub/a.md": "made-up" });
    const path = requestFile(r, "sub/a");
    swap.run = () => change(dir);
    expect(await refused(() => readChecked(ctx, path, "a"))).toContain("changed while it was read");
  });

  it("does not follow a link put in place of the file just before the read", async () => {
    const { s, ctx, r, dir } = await request({ "a.md": "made-up" });
    put(s.home, { secret: "made-up secret" });
    const path = requestFile(r, "a");
    swap.run = () => {
      rmSync(join(dir, "a.md"));
      symlinkSync(join(s.home, "secret"), join(dir, "a.md"));
    };
    expect(await refused(() => readChecked(ctx, path, "a"))).toContain("ELOOP");
  });
});

describe("readChecked, when the file changes while it is opened or read", () => {
  it("does not wait for a pipe put in place of the file", async () => {
    const { s, ctx, r, dir } = await request({ "a.md": "made-up" });
    const path = requestFile(r, "a");
    const marker = join(s.home, "waited");
    // A read that waits for the pipe is let go after half a minute by a writer, which says so.
    const writer = `const fs = require("node:fs"); setTimeout(() => {
      fs.writeFileSync(process.argv[1], ""); fs.closeSync(fs.openSync(process.argv[2], "w"));
    }, 30000)`;
    let child: ReturnType<typeof spawn> | null = null;
    swap.run = () => {
      // Moved, not removed: Linux can give the number of a removed file to the pipe made next,
      // which then passes for the file that was checked.
      renameSync(path, join(s.home, "old"));
      execFileSync("mkfifo", [path]);
      child = spawn(process.execPath, ["-e", writer, marker, join(dir, "a.md")], {
        stdio: "ignore",
      });
    };
    try {
      expect(await refused(() => readChecked(ctx, path, "a"))).toContain("changed while");
      expect(existsSync(marker)).toBe(false);
    } finally {
      (child as ReturnType<typeof spawn> | null)?.kill();
    }
  });

  it("refuses a second hard link made just before the file is opened", async () => {
    const { s, ctx, r } = await request({ "a.md": "made-up" });
    const path = requestFile(r, "a");
    swap.run = () => linkSync(path, join(s.home, "second"));
    expect(await refused(() => readChecked(ctx, path, "a"))).toContain("second hard link");
  });

  it("refuses a file that grows past the limit while it is read", async () => {
    const { ctx, r } = await request({ "a.md": "made-up" });
    const path = requestFile(r, "a");
    swap.reading = () => appendFileSync(path, "x".repeat(1_000_001));
    expect(await refused(() => readChecked(ctx, path, "a"))).toContain("over 1000000 bytes");
  });
});

describe("newestReview", () => {
  it("takes the highest round as a number, only of that stem", async () => {
    const { r, dir } = await request(
      Object.fromEntries(
        ["T3-r9", "T3-r10", "T3-r2", "T30-r99", "WP-1-T3-r50", "request-security-r2"].map((n) => [
          `reviews/${n}.md`,
          "x",
        ]),
      ),
    );
    expect(newestReview(r, "T3")).toEqual({ path: join(dir, "reviews/T3-r10.md"), round: 10 });
    expect(newestReview(r, "request-security")?.round).toBe(2);
    expect(newestReview(r, "T4")).toBeNull();
    expect(() => newestReview(r, "T3.*")).toThrow("not a name of a review");
  });

  it("refuses a newest review that is a link out of the request folder", async () => {
    const { s, r, dir } = await request({ "reviews/T3-r1.md": "x" });
    put(s.home, { "outside.md": "o" });
    symlinkSync(join(s.home, "outside.md"), join(dir, "reviews/T3-r2.md"));
    expect(await refused(() => newestReview(r, "T3"))).toContain("a link is not followed");
  });
});

describe("taskReport", () => {
  const report = `.build/requests/${ID}/reports/T3.md`;

  it("finds the report of a task that is not merged in its real worktree", async () => {
    const { s, ctx, r, dir } = await request({ "board.md": board("`worktree-agent-x1`") });
    const tree = join(s.home, "tree");
    await s.git("worktree", "add", "-q", "-b", "worktree-agent-x1", tree);
    put(tree, { [report]: "## Summary\nfrom the worktree\n" });
    const found = await taskReport(ctx, r, "T3");
    expect(found).toEqual({
      path: join(realpathSync(tree), report),
      branch: "worktree-agent-x1",
      worktree: realpathSync(tree),
    });
    // The worktree wins over a copy in the request folder.
    put(dir, { "reports/T3.md": "old" });
    expect((await taskReport(ctx, r, "T3"))?.worktree).toBe(realpathSync(tree));
  });

  it("falls back to the request folder, and is null when there is no report at all", async () => {
    const { ctx, r, dir } = await request({ "board.md": board("worktree-gone") });
    expect(await taskReport(ctx, r, "T3")).toBeNull();
    put(dir, { "reports/T3.md": "x" });
    expect(await taskReport(ctx, r, "T3")).toEqual({
      path: join(dir, "reports/T3.md"),
      branch: "worktree-gone",
      worktree: null,
    });
  });

  it.each(["-", ""])("names no branch for the cell %j", async (cell) => {
    const { ctx, r } = await request({ "board.md": board(cell), "reports/T3.md": "x" });
    expect((await taskReport(ctx, r, "T3"))?.branch).toBe("");
  });

  it.each(["a b", "a;touch x", "$(x)", "a'b", "a|b", "ü"])(
    "refuses the branch name %j",
    async (name) => {
      const cell = name.replaceAll("|", "\\|");
      const { ctx, r } = await request({ "board.md": board(cell), "reports/T3.md": "x" });
      const text = await refused(() => taskReport(ctx, r, "T3"));
      expect(text).toBe("the branch name of T3 in board.md holds characters that are not allowed");
    },
  );

  it("accepts letters, digits and ._/- in a branch name", () => {
    expect(SAFE_BRANCH.test("build/a.b_c-9")).toBe(true);
    expect(SAFE_BRANCH.test("a b")).toBe(false);
  });

  it("refuses a report in a worktree that leads out of it", async () => {
    const { s, ctx, r } = await request({ "board.md": board("b1") });
    const tree = join(s.home, "tree");
    await s.git("worktree", "add", "-q", "-b", "b1", tree);
    put(s.home, { "outside.md": "o", "elsewhere/reports/T3.md": "e" });
    mkdirSync(join(tree, `.build/requests/${ID}/reports`), { recursive: true });
    symlinkSync(join(s.home, "outside.md"), join(tree, report));
    expect(await refused(() => taskReport(ctx, r, "T3"))).toContain("a link is not followed");
    // Nor when the folder of the request in the worktree is the link.
    rmSync(join(tree, `.build/requests/${ID}`), { recursive: true });
    symlinkSync(join(s.home, "elsewhere"), join(tree, `.build/requests/${ID}`));
    expect(await refused(() => taskReport(ctx, r, "T3"))).toContain("leaves its folder");
  });

  it("does not open a board.md that is a link out, and refuses what is no task", async () => {
    const { s, ctx, r, dir } = await request();
    put(s.home, { "board.md": board("b1") });
    symlinkSync(join(s.home, "board.md"), join(dir, "board.md"));
    expect(await refused(() => taskReport(ctx, r, "T3"))).toContain("a link is not followed");
    expect(await refused(() => taskReport(ctx, r, "../T3"))).toContain("not a task");
  });
});
