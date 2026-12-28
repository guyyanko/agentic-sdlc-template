// `devflow install`, only ever into temporary folders made here.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { HELP, main } from "../../../../scripts/devflow/cli.ts";
import { cleanup, put, temp } from "../core/helpers.ts";
import { ACME_CONFIG, acmeWorld, startFakeLinear, uid } from "../fake/index.ts";

// Lets one test make the last move fail; without it every rename is the real one.
const broken = vi.hoisted(() => ({ rename: null as null | ((from: string) => boolean) }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  return {
    ...real,
    renameSync: (from: string, to: string) => {
      if (broken.rename?.(from)) throw Object.assign(new Error("made to fail"), { code: "EIO" });
      real.renameSync(from, to);
    },
  };
});

afterEach(() => {
  broken.rename = null;
});
afterAll(cleanup);

const ROOT = join(import.meta.dirname, "../../../..");
const TOOL = join(ROOT, "scripts/devflow");

const sha = (path: string) => createHash("sha256").update(fs.readFileSync(path)).digest("hex");

/** Every file below `dir`, with its content; a link as its target. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (below: string) => {
    for (const entry of fs.readdirSync(join(dir, below), { withFileTypes: true })) {
      const name = below === "" ? entry.name : `${below}/${entry.name}`;
      if (entry.isDirectory()) walk(name);
      else if (entry.isSymbolicLink()) out[name] = `-> ${fs.readlinkSync(join(dir, name))}`;
      else out[name] = fs.readFileSync(join(dir, name), "utf8");
    }
  };
  walk("");
  return out;
}

const tsFiles = (dir: string) =>
  (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts"));
/** The version of the tool under test. */
const VERSION = fs.readFileSync(join(TOOL, "VERSION"), "utf8").trim();
/** A made-up version that a changed copy of the tool carries, newer than the tool under test. */
const NEWER = "9.0.0";
const BESIDE = ["README.md", "VERSION", "devflow.config.example.json", "devflow.sh"];
const EXPECTED = [...tsFiles(TOOL), ...BESIDE, "package.json"].sort();

/** An empty folder that looks like the top of a git checkout. */
function checkout(): string {
  const dir = temp();
  fs.mkdirSync(join(dir, ".git"));
  return dir;
}

/** A copy of the tool that a test may change: another version, stray files. */
function toolCopy(): string {
  const dir = join(temp(), "devflow");
  fs.cpSync(TOOL, dir, { recursive: true });
  return dir;
}

async function install(dir: string, cwd = temp()) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["install", dir], {
    cwd,
    env: { HOME: temp() },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** The same, run from a copy of the tool. */
function installFrom(tool: string, dir: string) {
  const run = spawnSync(process.execPath, [join(tool, "cli.ts"), "install", dir], {
    cwd: temp(),
    env: { PATH: process.env.PATH as string, HOME: temp() },
    encoding: "utf8",
  });
  return { code: run.status, out: run.stdout.trim(), err: run.stderr.trim() };
}

const copyOf = (dir: string) => join(dir, "scripts/devflow");
const manifest = (dir: string) =>
  JSON.parse(fs.readFileSync(join(copyOf(dir), "INSTALLED.json"), "utf8")) as {
    version: string;
    files: Record<string, string>;
  };

/** No work folder is left in DIR. */
const leftovers = (dir: string) => fs.readdirSync(dir).filter((f) => f.startsWith(".devflow-"));

describe("install into a fresh checkout", () => {
  it("copies the list and writes each file's SHA-256 and the version", async () => {
    const dir = checkout();
    const run = await install(dir);
    expect(run.out).toBe(`OK "${dir}" devflow ${VERSION} installed (${EXPECTED.length} files)`);
    expect(run.code).toBe(0);
    expect(run.err).toContain("devflow.config.example.json to devflow.config.json");
    expect(run.err).toContain("commit the folder scripts/devflow");
    expect(Object.keys(tree(copyOf(dir))).sort()).toEqual([...EXPECTED, "INSTALLED.json"].sort());
    expect(manifest(dir).version).toBe(VERSION);
    expect(Object.keys(manifest(dir).files).sort()).toEqual(EXPECTED);
    for (const [name, hash] of Object.entries(manifest(dir).files)) {
      expect(sha(join(copyOf(dir), name)), name).toBe(hash);
      if (name !== "package.json") expect(sha(join(TOOL, name)), name).toBe(hash);
    }
    expect(leftovers(dir)).toEqual([]);
  });

  it("takes a path relative to where it is run, and a .git file as well as a folder", async () => {
    const parent = temp();
    put(join(parent, "acme/.git"), "gitdir: elsewhere\n");
    expect((await install("acme", parent)).code).toBe(0);
    expect(fs.existsSync(join(parent, "acme/scripts/devflow/cli.ts"))).toBe(true);
  });

  it("brings nothing else along from the tool's folder", () => {
    const tool = toolCopy();
    for (const stray of ["linear.key", ".env", "notes.md", "linear/README.md", "core/x.json"]) {
      put(join(tool, stray), "stray\n");
    }
    put(join(tool, ".hidden/x.ts"), "stray\n");
    put(join(tool, "node_modules/x/x.ts"), "stray\n");
    fs.symlinkSync(join(tool, "cli.ts"), join(tool, "linked.ts"));
    const dir = checkout();
    expect(installFrom(tool, dir).code).toBe(0);
    expect(Object.keys(tree(copyOf(dir))).sort()).toEqual([...EXPECTED, "INSTALLED.json"].sort());
  });

  it("answers already, and writes nothing, the second time", async () => {
    const dir = checkout();
    await install(dir);
    const before = fs.statSync(join(copyOf(dir), "INSTALLED.json")).ino;
    const run = await install(dir);
    expect(run).toEqual({ code: 0, out: `OK "${dir}" devflow is already ${VERSION}`, err: "" });
    expect(fs.statSync(join(copyOf(dir), "INSTALLED.json")).ino).toBe(before);
  });

  it("never writes, changes or makes devflow.config.json", async () => {
    const dir = checkout();
    await install(dir);
    expect(fs.existsSync(join(dir, "devflow.config.json"))).toBe(false);
    expect(fs.existsSync(join(copyOf(dir), "devflow.config.json"))).toBe(false);

    const other = checkout();
    const own = '{ "mine":   true }';
    put(join(other, "devflow.config.json"), own);
    await install(other);
    const tool = toolCopy();
    put(join(tool, "VERSION"), `${NEWER}\n`);
    put(join(tool, "devflow.config.json"), "{}");
    expect(installFrom(tool, other).code).toBe(0);
    expect(fs.readFileSync(join(other, "devflow.config.json"), "utf8")).toBe(own);
  });
});

describe("an update", () => {
  it("removes what the old list has and the new version lacks, and nothing else", async () => {
    const dir = checkout();
    const tool = toolCopy();
    put(join(tool, "core/old-part.ts"), "export const old = 1;\n");
    expect(installFrom(tool, dir).code).toBe(0);
    put(join(copyOf(dir), "my-notes.md"), "mine\n");
    put(join(copyOf(dir), "core/mine.ts"), "mine\n");

    fs.rmSync(join(tool, "core/old-part.ts"));
    put(join(tool, "core/new-part.ts"), "export const fresh = 1;\n");
    put(join(tool, "VERSION"), `${NEWER}\n`);
    const run = installFrom(tool, dir);
    expect(run.out).toBe(`OK "${dir}" devflow updated from ${VERSION} to ${NEWER}`);
    expect(Object.keys(tree(copyOf(dir))).sort()).toEqual(
      [...EXPECTED, "INSTALLED.json", "core/mine.ts", "core/new-part.ts", "my-notes.md"].sort(),
    );
    expect(manifest(dir).version).toBe(NEWER);
    expect(manifest(dir).files["core/old-part.ts"]).toBeUndefined();
    expect(leftovers(dir)).toEqual([]);
  });

  it("accepts a file of one's own that already holds what the new version writes", async () => {
    const dir = checkout();
    await install(dir);
    put(join(copyOf(dir), "core/new-part.ts"), "same\n");
    const tool = toolCopy();
    put(join(tool, "core/new-part.ts"), "same\n");
    expect(installFrom(tool, dir).code).toBe(0);
    expect(manifest(dir).files["core/new-part.ts"]).toBeDefined();
  });

  it("gives each file the mode it has in the tool, so devflow.sh stays executable", async () => {
    const tool = toolCopy();
    fs.chmodSync(join(tool, "devflow.sh"), 0o755);
    fs.chmodSync(join(tool, "cli.ts"), 0o644);
    const dir = checkout();
    const modes = () =>
      ["devflow.sh", "cli.ts"].map((name) => fs.statSync(join(copyOf(dir), name)).mode & 0o777);
    expect(installFrom(tool, dir).code).toBe(0);
    expect(modes()).toEqual([0o755, 0o644]);
    fs.chmodSync(join(copyOf(dir), "devflow.sh"), 0o644);
    put(join(tool, "VERSION"), `${NEWER}\n`);
    expect(installFrom(tool, dir).code).toBe(0);
    expect(modes()).toEqual([0o755, 0o644]);
  });

  it("puts back a listed file that was deleted", async () => {
    const dir = checkout();
    await install(dir);
    fs.rmSync(join(copyOf(dir), "cli.ts"));
    expect((await install(dir)).out).toContain(`updated from ${VERSION} to ${VERSION}`);
    expect(sha(join(copyOf(dir), "cli.ts"))).toBe(sha(join(TOOL, "cli.ts")));
  });
});

describe("install refuses and writes nothing", () => {
  /** Runs it and checks that DIR is as it was. */
  async function refused(dir: string, why: string | RegExp) {
    const before = tree(dir);
    const run = await install(dir);
    expect(run.out).toMatch(why);
    expect(run.out).toMatch(/^REFUSED /);
    expect(run.code).toBe(1);
    expect(tree(dir)).toEqual(before);
  }

  it("a file that was changed by hand, naming at most five", async () => {
    const dir = checkout();
    await install(dir);
    const names = ["VERSION", "cli.ts", "core/config.ts", "core/context.ts", "core/files.ts"];
    for (const name of [...names, "core/key.ts", "core/state.ts"]) {
      fs.appendFileSync(join(copyOf(dir), name), "// mine\n");
    }
    await refused(dir, `nothing was written: ${names.join(", ")} and 2 more`);
  });

  it("a file of its own where the new version writes one", async () => {
    const dir = checkout();
    await install(dir);
    put(join(copyOf(dir), "core/new-part.ts"), "mine\n");
    const tool = toolCopy();
    put(join(tool, "core/new-part.ts"), "theirs\n");
    const run = installFrom(tool, dir);
    expect(run.out).toContain("core/new-part.ts");
    expect(run.code).toBe(1);
    expect(fs.readFileSync(join(copyOf(dir), "core/new-part.ts"), "utf8")).toBe("mine\n");
  });

  it("a listed file replaced by a link, also one that holds the same text", async () => {
    const dir = checkout();
    await install(dir);
    fs.rmSync(join(copyOf(dir), "cli.ts"));
    fs.symlinkSync(join(TOOL, "cli.ts"), join(copyOf(dir), "cli.ts"));
    await refused(dir, /changed by hand.*cli\.ts/);
  });

  it("a folder of the copy that is a link out of it", async () => {
    const dir = checkout();
    await install(dir);
    const outside = temp();
    fs.cpSync(join(copyOf(dir), "core"), outside, { recursive: true });
    fs.rmSync(join(copyOf(dir), "core"), { recursive: true });
    fs.symlinkSync(outside, join(copyOf(dir), "core"));
    const before = tree(outside);
    await refused(dir, /changed by hand/);
    expect(tree(outside)).toEqual(before);
  });

  it("an existing scripts/devflow without INSTALLED.json, naming what is there", async () => {
    const dir = checkout();
    for (const name of ["a", "b", "c", "d", "e", "f"]) put(join(copyOf(dir), name), "x");
    await refused(dir, "without INSTALLED.json, so it is left alone: a, b, c, d, e and 1 more");
  });

  it.each([
    ["an absolute path", "/etc/hosts"],
    ["a path with ..", "core/../../../x"],
    ["..", ".."],
  ])("an INSTALLED.json that lists %s", async (_, path) => {
    const dir = checkout();
    await install(dir);
    const list = manifest(dir);
    list.files[path] = "0".repeat(64);
    put(join(copyOf(dir), "INSTALLED.json"), JSON.stringify(list));
    await refused(dir, "names a path outside scripts/devflow");
  });

  it("an INSTALLED.json that is a link, also to a good list", async () => {
    const dir = checkout();
    await install(dir);
    const path = join(copyOf(dir), "INSTALLED.json");
    const elsewhere = join(temp(), "list.json");
    fs.renameSync(path, elsewhere);
    fs.symlinkSync(elsewhere, path);
    await refused(dir, "INSTALLED.json there is damaged");
  });

  it.each([
    ["a backslash", "core\\..\\x.ts"],
    ["a null byte", "x\0.ts"],
    ["an empty name", ""],
  ])("an INSTALLED.json that lists a path with %s", async (_, path) => {
    const dir = checkout();
    await install(dir);
    const list = manifest(dir);
    list.files[path] = "0".repeat(64);
    put(join(copyOf(dir), "INSTALLED.json"), JSON.stringify(list));
    await refused(dir, "names a path outside scripts/devflow");
  });

  it.each([
    "{",
    "null",
    '{"version":"0.1.0"}',
    '{"version":1,"files":{}}',
    '{"version":"0.1.0","files":[]}',
    '{"version":"0.1.0","files":{"cli.ts":1}}',
    '{"version":"0.1.0 and more","files":{}}',
  ])("a damaged INSTALLED.json: %s", async (text) => {
    const dir = checkout();
    put(join(copyOf(dir), "INSTALLED.json"), text);
    await refused(dir, "INSTALLED.json there is damaged");
  });

  it("a folder that is not there, a file, and one without .git", async () => {
    const dir = temp();
    expect((await install(join(dir, "none"))).out).toMatch(/^REFUSED no such folder/);
    put(join(dir, "file"), "x");
    expect((await install(join(dir, "file"))).out).toMatch(/^REFUSED not a folder/);
    await refused(dir, "not the top of a git checkout");
    put(join(dir, ".git/HEAD"), "x");
    fs.mkdirSync(join(dir, "sub"));
    await refused(join(dir, "sub"), "not the top of a git checkout");
  });

  it("a folder inside node_modules, also when reached through a link", async () => {
    const dir = join(temp(), "node_modules/acme");
    put(join(dir, ".git/HEAD"), "x");
    await refused(dir, "inside node_modules");
    const link = join(temp(), "acme");
    fs.symlinkSync(dir, link);
    expect((await install(link)).out).toMatch(/^REFUSED inside node_modules/);
  });

  it("the tool's own folder, a folder below it and its own checkout", async () => {
    const tool = toolCopy();
    const own = join(tool, "..");
    fs.mkdirSync(join(own, ".git"));
    put(join(tool, "core/.git"), "x");
    for (const dir of [own, join(tool, "core")]) {
      const before = tree(own);
      const run = installFrom(tool, dir);
      expect(run.out, dir).toMatch(/^REFUSED this is the tool's own folder or checkout/);
      expect(tree(own)).toEqual(before);
    }
    expect((await install(ROOT)).out).toMatch(/^REFUSED this is the tool's own/);
  });

  it.each(["scripts", "scripts/devflow"])("%s as a link that leads out of DIR", async (name) => {
    const dir = checkout();
    const outside = temp();
    fs.mkdirSync(join(dir, name, ".."), { recursive: true });
    fs.symlinkSync(outside, join(dir, name));
    await refused(dir, `${name} is a link that leads out of the folder`);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it("scripts as a link to nothing, scripts as a file, scripts/devflow as a link inside", async () => {
    const dir = checkout();
    fs.symlinkSync(join(dir, "none"), join(dir, "scripts"));
    await refused(dir, "scripts is a link that leads nowhere");
    fs.rmSync(join(dir, "scripts"));
    put(join(dir, "scripts"), "x");
    await refused(dir, "scripts is not a folder");
    fs.rmSync(join(dir, "scripts"));
    fs.mkdirSync(join(dir, "scripts"));
    fs.mkdirSync(join(dir, "tools"));
    fs.symlinkSync(join(dir, "tools"), join(dir, "scripts/devflow"));
    await refused(dir, "scripts/devflow is a link");
  });

  it.each([
    ["node_modules/x", "scripts leads into node_modules"],
    [".git/hooks", "scripts leads into .git"],
  ])("scripts as a link to %s inside DIR", async (to, why) => {
    const dir = checkout();
    fs.mkdirSync(join(dir, to), { recursive: true });
    fs.symlinkSync(join(dir, to), join(dir, "scripts"));
    await refused(dir, why);
  });

  it("scripts as a link to the tool's own folder inside DIR", () => {
    const dir = checkout();
    // The tool lies in a checkout of its own inside DIR, so DIR is not the tool's checkout.
    const tool = join(dir, "vendor/devflow");
    fs.cpSync(TOOL, tool, { recursive: true });
    fs.mkdirSync(join(dir, "vendor/.git"));
    fs.symlinkSync(tool, join(dir, "scripts"));
    const before = tree(dir);
    const run = installFrom(tool, dir);
    expect(run.out).toMatch(/^REFUSED scripts leads into the tool's own folder/);
    expect(tree(dir)).toEqual(before);
  });

  it("but follows a scripts link that stays inside DIR", async () => {
    const dir = checkout();
    fs.mkdirSync(join(dir, "tools"));
    fs.symlinkSync(join(dir, "tools"), join(dir, "scripts"));
    expect((await install(dir)).code).toBe(0);
    expect(fs.existsSync(join(dir, "tools/devflow/cli.ts"))).toBe(true);
    expect(fs.lstatSync(join(dir, "scripts")).isSymbolicLink()).toBe(true);
  });

  it.each([[[]], [["a", "b"]], [["--force"]]])("answers %j with usage and exit 2", async (args) => {
    const out: string[] = [];
    const err: string[] = [];
    const io = { cwd: temp(), env: {}, out: (l: string) => out.push(l) };
    expect(await main(["install", ...args], { ...io, err: (l) => err.push(l) })).toBe(2);
    expect(out).toEqual([]);
    expect(err[0]).toBe("install takes one folder");
  });
});

describe("a failure while installing", () => {
  /** A copy noted as older than the tool, so that an update has work to do. */
  async function installed() {
    const dir = checkout();
    await install(dir);
    const list = manifest(dir);
    // As if an older version had been installed, so that there is something to do.
    list.version = "0.0.9";
    put(join(copyOf(dir), "INSTALLED.json"), JSON.stringify(list));
    return dir;
  }

  it("says that nothing was changed when DIR cannot be written", async () => {
    const dir = checkout();
    fs.chmodSync(dir, 0o555);
    try {
      const run = await install(dir);
      expect(run.out).toBe("FAILED nothing was changed: EACCES while writing");
      expect(run.code).toBe(1);
      expect(fs.readdirSync(dir)).toEqual([".git"]);
    } finally {
      fs.chmodSync(dir, 0o755);
    }
  });

  it("leaves the old version as it was when the new one cannot be moved into place", async () => {
    const dir = await installed();
    const before = tree(dir);
    broken.rename = (from) => from.endsWith("new");
    const run = await install(dir);
    expect(run.out).toBe("FAILED nothing was changed: EIO while writing");
    expect(run.code).toBe(1);
    expect(tree(dir)).toEqual(before);
    expect(leftovers(dir)).toEqual([]);
  });

  it("keeps the old version and says where when it cannot be moved back", async () => {
    const dir = await installed();
    const before = tree(copyOf(dir));
    broken.rename = (from) => from.endsWith("new") || from.endsWith("old");
    const run = await install(dir);
    expect(run.out).toMatch(
      /^FAILED the old scripts\/devflow is now in \.devflow-install-\S+\/old;/,
    );
    const [work] = leftovers(dir);
    expect(tree(join(dir, work as string, "old"))).toEqual(before);
  });
});

describe("the installed copy", () => {
  /** Git with nothing of this computer's settings. */
  function git(cwd: string, ...args: string[]) {
    const run = spawnSync(
      "git",
      [
        "-c",
        "user.name=ada",
        "-c",
        "user.email=ada@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      {
        cwd,
        env: {
          PATH: process.env.PATH as string,
          HOME: temp(),
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
        encoding: "utf8",
      },
    );
    expect(run.status, run.stderr).toBe(0);
  }

  function node(script: string, args: string[], cwd: string, env: Record<string, string>) {
    const child = spawn("bash", [script, ...args], {
      cwd,
      env: { PATH: process.env.PATH as string, ...env },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    return new Promise<{ code: number | null; out: string; err: string }>((done) =>
      child.on("close", (code) => done({ code, out, err })),
    );
  }

  it("runs from a worktree and reaches the fake, in a project that says commonjs", async () => {
    const dir = temp();
    git(dir, "init", "-q");
    put(join(dir, "package.json"), '{ "type": "commonjs" }\n');
    put(join(dir, "devflow.config.json"), JSON.stringify(ACME_CONFIG));
    expect((await install(dir)).code).toBe(0);
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "add devflow");
    const tree2 = join(temp(), "wt");
    git(dir, "worktree", "add", "-q", tree2);

    const home = temp();
    const help = await node(join(tree2, "scripts/devflow/devflow.sh"), ["--help"], tree2, {
      HOME: home,
    });
    expect(help).toEqual({ code: 0, out: `${HELP}\n`, err: "" });

    const fake = await startFakeLinear(acmeWorld());
    try {
      const check = await node(join(dir, "scripts/devflow/devflow.sh"), ["check"], dir, {
        HOME: home,
        DEVFLOW_LINEAR_URL: fake.url,
        DEVFLOW_LINEAR_KEY: "test-key-not-real",
        DEVFLOW_ME: `${uid(2, 1)},${uid(2, 2)}`,
      });
      expect(check).toMatchObject({ code: 0, err: "" });
      expect(check.out).toMatch(/^OK check workspace acme, you are ada /);
      expect(fake.requests.length).toBeGreaterThan(0);
    } finally {
      await fake.close();
    }
  });

  it("starts by a relative path although CDPATH is exported", () => {
    // With "." in CDPATH, `cd` prints the folder it went to.
    const run = spawnSync("bash", ["scripts/devflow/devflow.sh", "--help"], {
      cwd: ROOT,
      env: { PATH: process.env.PATH as string, HOME: temp(), CDPATH: ".:/" },
      encoding: "utf8",
    });
    expect(run).toMatchObject({ status: 0, stdout: `${HELP}\n`, stderr: "" });
  });
});
