// What only a process of its own shows: a pipe in a file's place, a reader that stops, and an
// error outside every command.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { cleanup, home, minimal, put, SHAPED, temp } from "./helpers.ts";

afterAll(cleanup);

const DEVFLOW = join(import.meta.dirname, "../../../../scripts/devflow");
const CLI = join(DEVFLOW, "cli.ts");
const moduleUrl = (file: string) => JSON.stringify(pathToFileURL(join(DEVFLOW, file)).href);

function pipe(): string {
  const path = join(temp(), "pipe");
  execFileSync("mkfifo", ["-m", "600", path]);
  return path;
}

/** Runs the script in a new process, which is killed if it hangs. */
const node = (script: string) =>
  spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { HOME: temp(), TMPDIR: tmpdir() },
    encoding: "utf8",
    timeout: 4000,
  });

describe("a pipe in a file's place does not hang the command", () => {
  it("as the key file", () => {
    const env = JSON.stringify({ HOME: temp(), DEVFLOW_LINEAR_KEY_FILE: pipe() });
    const result = node(`
      const { readKey, knownKeys } = await import(${moduleUrl("core/key.ts")});
      console.log(knownKeys(${env}, "/").length);
      try { readKey(${env}); } catch (e) { console.log(e.message); }
    `);
    expect(result.stdout).toBe(
      "0\nthe file named by DEVFLOW_LINEAR_KEY_FILE is not a regular file\n",
    );
  });

  it("as a text to send", () => {
    const root = temp();
    put(join(root, "devflow.config.json"), JSON.stringify(minimal()));
    const path = pipe();
    const result = node(`
      const { createContext } = await import(${moduleUrl("core/context.ts")});
      const { readInput } = await import(${moduleUrl("core/files.ts")});
      const io = { cwd: ${JSON.stringify(root)}, env: { HOME: ${JSON.stringify(temp())} } };
      const ctx = createContext(io, true, () => {});
      try { readInput(ctx, ${JSON.stringify(path)}); } catch (e) { console.log(e.message); }
    `);
    expect(result.stdout).toBe(`not a regular file: ${path}\n`);
  });
});

describe("a reader that stops early is not a failure", () => {
  it.each([
    ["stdout", ["--help"], 0],
    ["stderr", ["nothing"], 2],
  ] as const)("on %s", async (stream, args, code) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: temp(),
      env: { HOME: temp() },
    });
    child[stream].destroy();
    const exit = await new Promise((done) => child.on("close", done));
    expect(exit).toBe(code);
  });
});

describe("an error outside every command", () => {
  /** Throws as soon as the command line has set up its last-resort handler. */
  function crash(message: string, env: Record<string, string>) {
    const preload = put(
      join(temp(), "preload.mjs"),
      `process.on("newListener", (name) => {
        if (name !== "uncaughtException") return;
        process.nextTick(() => { throw new Error(${JSON.stringify(message)}); });
      });`,
    );
    return spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, CLI, "--help"], {
      cwd: temp(),
      env: { HOME: temp(), ...env },
      encoding: "utf8",
    });
  }
  const lastLine = (text: string) => text.trimEnd().split("\n").at(-1);

  it("prints one FAILED line, no stack, and exits 1", () => {
    const result = crash("boom\nsecond", {});
    expect(result.status).toBe(1);
    expect(lastLine(result.stdout)).toBe("FAILED unexpected: boom second");
    expect(result.stderr).toBe("");
  });

  it("hides the key from the file and from the variable, and key-shaped text", () => {
    const fromFile = crash("boom test-key-not-real", { HOME: home() });
    expect(lastLine(fromFile.stdout)).toBe("FAILED unexpected: boom [key]");
    const fromVariable = crash(`boom canary-key-nr ${SHAPED}`, {
      DEVFLOW_LINEAR_KEY: "canary-key-nr",
    });
    expect(lastLine(fromVariable.stdout)).toBe("FAILED unexpected: boom [key] [key]");
  });

  it("leaves no part of a key that the line would cut", () => {
    const result = crash(`${"a".repeat(170)} test-key-not-real`, { HOME: home() });
    expect(result.stdout).not.toContain("test-k");
  });
});
