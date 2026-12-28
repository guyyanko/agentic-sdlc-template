import { execFileSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  mainCheckout,
  readInput,
  readInputFile,
  writeOutput,
  writeText,
} from "../../../../scripts/devflow/core/files.ts";
import {
  cleanup,
  context,
  home,
  KEY,
  minimal,
  project,
  put,
  SHAPED,
  temp,
  thrown,
} from "./helpers.ts";

afterAll(cleanup);

// A system file: in no project and in no temporary folder, on macOS and on Linux.
const OUTSIDE = "/etc/hosts";
// Temporary folders are always allowed, so tests about the other roots must work outside them.
const NOT_TEMPORARY = join(import.meta.dirname, "../../../../node_modules/.cache");

const at = (root: string, env: NodeJS.ProcessEnv = { HOME: home() }) => context(root, env);
const refused = (fn: () => unknown) => {
  const error = thrown(fn);
  expect(error.name).toBe("Refusal");
  return error.message;
};

function repo(dir: string): string {
  const env = { PATH: process.env.PATH, HOME: temp(), GIT_CONFIG_GLOBAL: "/dev/null" };
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=ada", "-c", "user.email=ada@example.com", ...args], {
      cwd: dir,
      env,
      stdio: "ignore",
    });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "first");
  git("worktree", "add", "-q", "wt");
  return join(dir, "wt");
}

describe("readInput and a broken key", () => {
  const broken = `${KEY.slice(0, 6)}\n${KEY.slice(6)}`;

  it.each([
    ["the known key without the shape, broken", broken],
    ["a shaped key, broken", `${SHAPED.slice(0, 12)}\n${SHAPED.slice(12)}`],
  ])("refuses %s", (_, key) => {
    const root = project();
    put(join(root, "c.md"), `found ${key} here\n`);
    expect(refused(() => readInput(at(root), "c.md"))).toContain("the text holds a Linear key");
  });

  it("writes a file without the known key, broken or not", () => {
    const root = project();
    const path = writeText(at(root), "x", `a ${broken} b ${KEY} c`);
    expect(readFileSync(path, "utf8")).toBe("a [key] b [key] c");
  });
});

describe("readInput", () => {
  it("reads a file in the project, named from the folder the command runs in", () => {
    const root = project();
    put(join(root, "sub/plan.md"), "## Plan\né\n");
    expect(readInput(at(join(root, "sub")), "plan.md")).toBe("## Plan\né\n");
  });

  it("reads from the temporary folder and from .env.example", () => {
    const root = project();
    const ctx = at(root);
    expect(readInput(ctx, put(join(temp(), "note.md"), "x"))).toBe("x");
    expect(readInput(ctx, put(join(root, ".env.example"), "y"))).toBe("y");
  });

  it("refuses a file outside, also through .. and through a link", () => {
    const root = project();
    symlinkSync(OUTSIDE, join(root, "innocent.md"));
    for (const path of [OUTSIDE, `${"../".repeat(20)}etc/hosts`, "innocent.md"]) {
      expect(refused(() => readInput(at(root), path))).toBe(
        `outside the project and the temporary folders: ${path}`,
      );
    }
  });

  it("reads a file outside the project from a folder named in DEVFLOW_FILE_ROOTS", () => {
    const root = project();
    const env = { HOME: home(), DEVFLOW_FILE_ROOTS: "/nowhere:/etc" };
    expect(readInput(at(root, env), OUTSIDE)).toContain("localhost");
  });

  it("reads from the main checkout of the project's repository when run in a worktree", () => {
    const main = temp(NOT_TEMPORARY);
    const worktree = repo(main);
    put(join(worktree, "devflow.config.json"), JSON.stringify(minimal()));
    const note = put(join(main, "note.md"), "from main");
    expect(mainCheckout(worktree)).toBe(main);
    expect(readInput(at(worktree), note)).toBe("from main");
  });

  it("does not trust a .git file that the other side does not point back to", () => {
    const main = temp(NOT_TEMPORARY);
    const worktree = repo(main);
    const forged = temp(NOT_TEMPORARY);
    put(join(forged, ".git"), readFileSync(join(worktree, ".git")));
    put(join(forged, "devflow.config.json"), JSON.stringify(minimal()));
    const note = put(join(main, "note.md"), "from main");
    expect(mainCheckout(forged)).toBeNull();
    expect(refused(() => readInput(at(forged), note))).toContain("outside the project");
  });

  it("ignores a DEVFLOW_FILE_ROOTS entry that is not an absolute path", () => {
    const env = { HOME: home(), DEVFLOW_FILE_ROOTS: relative(process.cwd(), "/etc") };
    expect(refused(() => readInput(at(project(), env), OUTSIDE))).toContain("outside the project");
  });

  it("refuses a link called .env that leads to a harmless file", () => {
    const root = project();
    symlinkSync(put(join(root, "notes.md"), "x"), join(root, ".env"));
    expect(refused(() => readInput(at(root), ".env"))).toContain("an .env file is never read");
  });

  it("refuses the key file and a copy of its key when the variable names it relatively", () => {
    const root = project();
    put(join(root, "sub/my.key"), "relative-key-not-real", 0o600);
    put(join(root, "sub/copy.md"), "relative-key-not-real");
    const ctx = at(join(root, "sub"), { HOME: temp(), DEVFLOW_LINEAR_KEY_FILE: "my.key" });
    expect(refused(() => readInput(ctx, "my.key"))).toContain("this is the key file");
    expect(refused(() => readInput(ctx, "copy.md"))).toContain("holds a Linear key");
  });

  it.each([".env", ".env.local", ".ENV", "sub/.env.production"])("refuses %s", (name) => {
    const root = project();
    put(join(root, name), "A=1");
    expect(refused(() => readInput(at(root), name))).toContain("an .env file is never read");
  });

  it("refuses a .env file behind a harmless name", () => {
    const root = project();
    symlinkSync(put(join(root, ".env"), "A=1"), join(root, "notes.md"));
    expect(refused(() => readInput(at(root), "notes.md"))).toContain(".env");
  });

  it("refuses anything inside a .git folder", () => {
    const root = project();
    put(join(root, ".git/config"), "x");
    expect(refused(() => readInput(at(root), ".git/config"))).toContain("inside a .git folder");
  });

  it("refuses a folder, a missing file, an empty file and a blank one", () => {
    const root = project();
    mkdirSync(join(root, "folder"));
    put(join(root, "empty.md"), "");
    put(join(root, "blank.md"), " \n\n");
    const ctx = at(root);
    expect(refused(() => readInput(ctx, "folder"))).toContain("not a regular file");
    expect(refused(() => readInput(ctx, "missing.md"))).toContain("no such file");
    expect(refused(() => readInput(ctx, "empty.md"))).toContain("the file is empty");
    expect(refused(() => readInput(ctx, "blank.md"))).toContain("the file is empty");
  });

  it("takes a file of exactly limits.fileBytes and refuses one byte more", () => {
    const root = project({ ...minimal(), limits: { fileBytes: 10 } });
    put(join(root, "at.md"), "a".repeat(10));
    put(join(root, "over.md"), "a".repeat(11));
    expect(readInput(at(root), "at.md")).toBe("a".repeat(10));
    expect(refused(() => readInput(at(root), "over.md"))).toBe("over 10 bytes: over.md");
  });

  it("refuses text that is not UTF-8", () => {
    const root = project();
    put(join(root, "bin.md"), Buffer.from([0x61, 0xff, 0xfe]));
    expect(refused(() => readInput(at(root), "bin.md"))).toContain("not UTF-8");
  });

  it("refuses the key file under another name, by link or hard link", () => {
    const root = project();
    const dir = home();
    const key = join(dir, ".config/devflow/linear.key");
    symlinkSync(key, join(root, "soft.md"));
    linkSync(key, join(root, "hard.md"));
    const ctx = at(root, { HOME: dir, DEVFLOW_FILE_ROOTS: dir });
    for (const path of ["soft.md", "hard.md", key]) {
      expect(refused(() => readInput(ctx, path))).toBe(`this is the key file: ${path}`);
    }
  });

  it("refuses a copy of the key inside a harmless-looking file, without showing it", () => {
    const root = project();
    put(join(root, "notes.md"), `some notes\n${KEY}\n`);
    const message = refused(() => readInput(at(root), "notes.md"));
    expect(message).toBe("the text holds a Linear key: notes.md");
  });

  it("refuses text shaped like a Linear key, with no key at hand", () => {
    const root = project();
    put(join(root, "notes.md"), `use ${SHAPED}`);
    expect(refused(() => readInput(at(root, { HOME: temp() }), "notes.md"))).toContain(
      "holds a Linear key",
    );
  });
});

describe("readInputFile", () => {
  it("gives the text and the real path of the file that was read, also through a link", () => {
    const root = project();
    const path = put(join(root, "notes.md"), "text");
    symlinkSync(path, join(root, "link.md"));
    expect(readInputFile(at(root), "link.md")).toEqual({ text: "text", file: path });
    expect(readInput(at(root), "link.md")).toBe("text");
  });
});

describe("writeOutput", () => {
  it("makes a new file in the project and in a temporary folder, and returns its real path", () => {
    const root = project();
    const ctx = at(root);
    for (const path of [join(root, "doc.md"), join(temp(), "doc.md")]) {
      expect(writeOutput(ctx, path, "one")).toBe(path);
      expect(readFileSync(path, "utf8")).toBe("one");
    }
    mkdirSync(join(root, "sub"));
    symlinkSync(join(root, "sub"), join(root, "way"));
    expect(writeOutput(ctx, "way/doc.md", "one")).toBe(join(root, "sub/doc.md"));
  });

  it("refuses a name that is taken, and leaves the file as it is", () => {
    const root = project();
    const path = put(join(root, "doc.md"), "keep");
    expect(refused(() => writeOutput(at(root), "doc.md", "x"))).toBe(
      "the file is there already; give a new name: doc.md",
    );
    expect(readFileSync(path, "utf8")).toBe("keep");
  });

  it("passes on an error that is not about a taken name", () => {
    const root = project();
    mkdirSync(join(root, "locked"), { mode: 0o500 });
    const error = thrown(() => writeOutput(at(root), "locked/doc.md", "x"));
    expect(error.message).toContain("EACCES");
    expect(error.name).not.toBe("Refusal");
  });

  it("refuses outside the project and the temporary folders", () => {
    const path = "/etc/devflow-test-never-written.md";
    expect(refused(() => writeOutput(at(project()), path, "x"))).toContain("outside the project");
    expect(existsSync(path)).toBe(false);
  });

  it.each([
    ".git/hooks/pre-push",
    ".claude/settings.json",
    ".githooks/pre-push",
    ".GitHub/workflows/ci.yml",
    "scripts/devflow/cli.ts",
    "sub/.claude/x.md",
    "devflow.config.json",
    // No settings file in this folder: only the name can refuse these.
    "sub/devflow.config.json",
    "sub/devflow.config.j\u017fon",
    "DEVFLOW.CONFIG.JSON",
    // Long s and two ligatures: a Mac disk opens each as the plain name.
    "devflow.config.j\u017fon",
    "dev\ufb02ow.config.json",
    "devflow.con\ufb01g.json",
    "script\u017f/dev\ufb02ow/x.ts",
    ".env",
    ".env.example",
  ])("never writes %s", (name) => {
    const root = project();
    mkdirSync(dirname(join(root, name)), { recursive: true });
    const before = existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8") : null;
    expect(refused(() => writeOutput(at(root), name, "x"))).toContain("devflow never writes there");
    expect(existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8") : null).toBe(
      before,
    );
  });

  it("never writes a file that is the settings file under another name", () => {
    const root = project();
    linkSync(join(root, "devflow.config.json"), join(root, "other.md"));
    expect(refused(() => writeOutput(at(root), "other.md", "x"))).toContain("never writes there");
  });

  it("gives a written file mode 644", () => {
    const root = project();
    const before = process.umask(0);
    try {
      writeOutput(at(root), "doc.md", "x");
    } finally {
      process.umask(before);
    }
    expect(statSync(join(root, "doc.md")).mode & 0o777).toBe(0o644);
  });

  it("writes in a project that itself lies below .claude/worktrees", () => {
    const root = join(temp(), ".claude/worktrees/agent");
    put(join(root, "devflow.config.json"), JSON.stringify(minimal()));
    writeOutput(at(root), "doc.md", "x");
    expect(readFileSync(join(root, "doc.md"), "utf8")).toBe("x");
  });

  it("never writes through a link, to a file or into a protected folder", () => {
    const root = project();
    const target = put(join(root, "real.md"), "keep");
    symlinkSync(target, join(root, "link.md"));
    mkdirSync(join(root, ".git"));
    symlinkSync(join(root, ".git"), join(root, "shortcut"));
    symlinkSync("/etc", join(root, "out"));
    expect(refused(() => writeOutput(at(root), "link.md", "x"))).toContain("is a link");
    expect(refused(() => writeOutput(at(root), "shortcut/config", "x"))).toContain("never writes");
    expect(refused(() => writeOutput(at(root), "out/x.md", "x"))).toContain("outside");
    expect(readFileSync(target, "utf8")).toBe("keep");
  });

  it("refuses a folder, a missing folder and the key file", () => {
    const root = project();
    mkdirSync(join(root, "folder"));
    const dir = home();
    linkSync(join(dir, ".config/devflow/linear.key"), join(root, "key.md"));
    const ctx = at(root, { HOME: dir });
    expect(refused(() => writeOutput(ctx, "folder", "x"))).toContain("not a regular file");
    expect(refused(() => writeOutput(ctx, "none/x.md", "x"))).toContain("no such folder");
    expect(refused(() => writeOutput(ctx, "key.md", "x"))).toContain("this is the key file");
  });

  it("writes [key] in place of the key and of key-shaped text", () => {
    const root = project();
    writeOutput(at(root), "doc.md", `${KEY} ${SHAPED}`);
    expect(readFileSync(join(root, "doc.md"), "utf8")).toBe("[key] [key]");
  });
});

describe("writeText", () => {
  it("keeps only letters, digits and dashes, at most 60, inside folders.out", () => {
    const ctx = at(project());
    const path = writeText(ctx, `../../x/\0 ${"y".repeat(100)}`, "t");
    expect(dirname(path)).toBe(join(ctx.root, ".build/devflow"));
    expect(path.slice(dirname(path).length + 1)).toBe(`-x-${"y".repeat(57)}.md`);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("adds no .gitignore to a folder that was there already", () => {
    const root = project();
    mkdirSync(join(root, ".build/devflow"), { recursive: true });
    writeText(at(root), "a", "t");
    expect(existsSync(join(root, ".build/devflow/.gitignore"))).toBe(false);
  });

  it("refuses when folders.out has become a link leading out", () => {
    const root = project();
    const ctx = at(root);
    void ctx.config;
    const away = temp();
    symlinkSync(away, join(root, ".build"));
    expect(refused(() => writeText(ctx, "a", "t"))).toContain("leads outside");
    expect(readdirSync(away)).toEqual([]);
  });

  it.each([".claude/commands", "scripts"])(
    "refuses when folders.out has become a link into %s after the settings were read",
    (target) => {
      const root = project();
      const ctx = at(root);
      void ctx.config;
      mkdirSync(join(root, target), { recursive: true });
      mkdirSync(join(root, ".build"));
      symlinkSync(join(root, target), join(root, ".build/devflow"));
      expect(refused(() => writeText(ctx, "a", "t"))).toContain("must not lie in");
      expect(readdirSync(join(root, target))).toEqual([]);
    },
  );

  it("writes in a project that itself lies below .claude/worktrees", () => {
    const root = join(temp(), ".claude/worktrees/agent");
    put(join(root, "devflow.config.json"), JSON.stringify(minimal()));
    expect(readFileSync(writeText(at(root), "a", "t"), "utf8")).toBe("t");
  });
});
