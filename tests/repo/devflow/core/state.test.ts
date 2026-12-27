import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  createState,
  fetchedHash,
  rememberFetched,
  textHash,
} from "../../../../scripts/devflow/core/state.ts";
import { cleanup, put, SHAPED, temp, thrown } from "./helpers.ts";

afterAll(cleanup);
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const mode = (path: string) => statSync(path).mode & 0o777;
const fresh = () => join(temp(), "devflow/acme-app");
const STATE_TS = pathToFileURL(
  join(import.meta.dirname, "../../../../scripts/devflow/core/state.ts"),
).href;
/** A pid of a process that has ended. */
const deadPid = () =>
  Number(execFileSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"]));

describe("the state folder", () => {
  it("has mode 700 and its files 600, and leaves no temporary file", () => {
    const dir = fresh();
    const state = createState(dir);
    expect(state.read("ids")).toBeNull();
    state.write("ids", { team: "ACME" });
    expect(state.read("ids")).toEqual({ team: "ACME" });
    expect(mode(dir)).toBe(0o700);
    expect(mode(join(dir, "ids.json"))).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["ids.json"]);
  });

  it("is closed to others again when it was opened", () => {
    const dir = fresh();
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o755);
    createState(dir).write("ids", 1);
    expect(mode(dir)).toBe(0o700);
  });

  it("is refused when it is a link", () => {
    const link = join(temp(), "link");
    const target = temp();
    symlinkSync(target, link);
    expect(thrown(() => createState(link).write("ids", 1)).message).toContain("is a link");
    expect(readdirSync(target)).toEqual([]);
  });

  it("is refused when it belongs to someone else", () => {
    const dir = temp();
    const uid = process.getuid?.() as number;
    vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
    expect(thrown(() => createState(dir).read("ids")).message).toContain("another user");
  });

  it("holds only the fixed names", () => {
    const state = createState(fresh());
    for (const name of ["ids", "issues", "queue", "rejected", "fetched"]) state.write(name, 1);
    expect(thrown(() => state.write("../x", 1)).message).toBe("no state file is called ../x");
    expect(thrown(() => state.read("other")).name).toBe("Failure");
  });

  it("does not read a state file that is a link", () => {
    const dir = temp();
    symlinkSync(put(join(temp(), "elsewhere.json"), '{"a":1}'), join(dir, "ids.json"));
    expect(thrown(() => createState(dir).read("ids")).message).toBe(
      "the state file ids.json cannot be opened",
    );
  });

  it("says which file is damaged", () => {
    const dir = temp();
    put(join(dir, "ids.json"), "{half");
    expect(thrown(() => createState(dir).read("ids")).message).toContain("ids.json is damaged");
  });

  it("stores key-shaped text as [key]", () => {
    const dir = temp();
    createState(dir).write("issues", { body: `a ${SHAPED}` });
    expect(createState(dir).read("issues")).toEqual({ body: "a [key]" });
  });

  it.each(["writeSync", "renameSync"])(
    "keeps the old file whole when the process is killed at %s",
    (call) => {
      const dir = temp();
      createState(dir).write("queue", ["old"]);
      const script = `
        import fs from "node:fs";
        import { syncBuiltinESMExports } from "node:module";
        const real = fs.writeSync;
        fs.${call} = (fd, bytes, offset) => {
          if ("${call}" === "writeSync") real(fd, bytes, offset, 5);
          process.kill(process.pid, "SIGKILL");
        };
        syncBuiltinESMExports();
        const { createState } = await import(${JSON.stringify(STATE_TS)});
        createState(${JSON.stringify(dir)}).write("queue", ["new", "x".repeat(1000)]);
      `;
      expect(() =>
        execFileSync(process.execPath, ["--input-type=module", "-e", script], { stdio: "pipe" }),
      ).toThrow(expect.objectContaining({ signal: "SIGKILL" }));
      expect(readFileSync(join(dir, "queue.json"), "utf8")).toBe('["old"]\n');
    },
  );
});

describe("the lock", () => {
  it("runs two parallel calls one after the other", async () => {
    const state = createState(fresh());
    const seen: string[] = [];
    const job = (name: string) =>
      state.lock("queue", async () => {
        seen.push(`${name} in`);
        await new Promise((done) => setTimeout(done, 120));
        seen.push(`${name} out`);
        return name;
      });
    expect(await Promise.all([job("a"), job("b")])).toEqual(["a", "b"]);
    expect(seen).toEqual(["a in", "a out", "b in", "b out"]);
  });

  it.each(["../x", "Queue", "", "a.b"])("refuses %j as a lock name", async (name) => {
    const work = vi.fn(async () => {});
    await expect(createState(fresh()).lock(name, work)).rejects.toThrow(`not a lock name: ${name}`);
    expect(work).not.toHaveBeenCalled();
  });

  it("is given up when the work throws, and the error comes through", async () => {
    const dir = fresh();
    const state = createState(dir);
    await expect(
      state.lock("queue", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("is taken over from a process that is gone, also a half-finished takeover", async () => {
    const dir = temp();
    put(join(dir, "queue.lock"), `${deadPid()} x`);
    put(join(dir, "queue.lock.take"), `${deadPid()} y`);
    await expect(createState(dir).lock("queue", async () => "ran")).resolves.toBe("ran");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("waits 30 seconds for a living process, then gives up without running", async () => {
    const dir = temp();
    put(join(dir, "queue.lock"), `${process.pid} other`);
    vi.useFakeTimers({ now: new Date("2026-01-05T12:00:00Z") });
    const work = vi.fn(async () => {});
    let failure: Error | null = null;
    const waiting = createState(dir)
      .lock("queue", work)
      .catch((e: Error) => {
        failure = e;
      });
    await vi.advanceTimersByTimeAsync(29_900);
    expect(failure).toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    await waiting;
    expect(failure).toMatchObject({
      name: "Failure",
      message: "another devflow command is still running; nothing changed",
    });
    expect(work).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "queue.lock"))).toBe(true);
    // 600 looks at a real file: slow on a loaded computer.
  }, 20_000);
});

describe("fetched texts", () => {
  it("hashes the text as it is, with null as empty", () => {
    expect(textHash(null)).toBe(textHash(""));
    expect(textHash("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(textHash("a\n")).not.toBe(textHash("a"));
  });

  it("remembers one hash for each id", () => {
    const state = createState(fresh());
    rememberFetched(state, "one", "a");
    rememberFetched(state, "two", "b");
    expect(fetchedHash(state, "one")).toBe(textHash("a"));
    expect(fetchedHash(state, "two")).toBe(textHash("b"));
    expect(fetchedHash(state, "three")).toBeNull();
  });
});
