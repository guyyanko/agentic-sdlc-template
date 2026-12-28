import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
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
    for (const name of ["ids", "issues", "queue", "rejected", "fetched", "refused"])
      state.write(name, 1);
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

describe("a value with a broken key in it", () => {
  const MADE = ["lin", "api", "Zq9X".repeat(10)].join("_");

  it.each([
    ["a line end", `${MADE.slice(0, 20)}\n${MADE.slice(20)}`],
    ["a tab", `${MADE.slice(0, 20)}\t${MADE.slice(20)}`],
    ["backslashes", MADE.replaceAll("_", "\\_")],
    ["a backslash inside", `${MADE.slice(0, 20)}\\${MADE.slice(20)}`],
  ])("is still valid JSON after it was stored: %s", (_, key) => {
    const folder = fresh();
    createState(folder).write("queue", { text: `a ${key} z`, n: 1 });
    const text = readFileSync(join(folder, "queue.json"), "utf8");
    expect((JSON.parse(text) as { n: number }).n).toBe(1);
    expect(createState(folder).read<{ n: number }>("queue")?.n).toBe(1);
  });
});

describe("fetched texts", () => {
  it("hashes the text as it is, with null as empty", () => {
    expect(textHash(null)).toBe(textHash(""));
    expect(textHash("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(textHash("a\n")).not.toBe(textHash("a"));
  });

  const stored = (dir: string) =>
    JSON.parse(readFileSync(join(dir, "fetched.json"), "utf8")) as {
      version: number;
      files: Record<string, { id: string; hash: string }>;
    };
  /** A file that is there, as records of files that are gone are dropped. */
  const file = (dir: string, name: string) => put(join(dir, name), "x");

  it("remembers one text for each file, under its id only", () => {
    const state = createState(fresh());
    const dir = temp();
    const [one, two] = [file(dir, "one.md"), file(dir, "two.md")];
    rememberFetched(state, one, "first", "a");
    rememberFetched(state, two, "first", "b");
    expect(fetchedHash(state, one, "first")).toBe(textHash("a"));
    expect(fetchedHash(state, two, "first")).toBe(textHash("b"));
    expect(fetchedHash(state, one, "second")).toBeNull();
    expect(fetchedHash(state, file(dir, "three.md"), "first")).toBeNull();
    rememberFetched(state, one, "second", "c");
    expect(fetchedHash(state, one, "first")).toBeNull();
    expect(fetchedHash(state, one, "second")).toBe(textHash("c"));
  });

  it("drops the records of files that are gone", () => {
    const folder = fresh();
    const state = createState(folder);
    const dir = temp();
    const [gone, kept, added] = ["gone.md", "kept.md", "added.md"].map((n) => file(dir, n));
    rememberFetched(state, gone as string, "first", "a");
    rememberFetched(state, kept as string, "first", "b");
    rmSync(gone as string);
    rememberFetched(state, added as string, "first", "c");
    expect(Object.keys(stored(folder).files)).toEqual([kept, added]);
  });

  it("moves a renewed record to the newest place", () => {
    const folder = fresh();
    const state = createState(folder);
    const dir = temp();
    const [one, two] = ["one.md", "two.md"].map((n) => file(dir, n));
    rememberFetched(state, one as string, "first", "a");
    rememberFetched(state, two as string, "first", "b");
    rememberFetched(state, one as string, "first", "c");
    expect(Object.keys(stored(folder).files)).toEqual([two, one]);
  });

  it("keeps the 1,000 newest records, a renewed one among them", () => {
    const folder = fresh();
    const state = createState(folder);
    const dir = temp();
    const names = Array.from({ length: 1000 }, (_, i) => file(dir, `${i}.md`));
    const files = Object.fromEntries(names.map((n) => [n, { id: "first", hash: "h" }]));
    state.write("fetched", { version: 2, files });
    rememberFetched(state, names[0] as string, "first", "renewed");
    rememberFetched(state, file(dir, "new.md"), "first", "a");
    const left = Object.keys(stored(folder).files);
    expect(left).toHaveLength(1000);
    expect(left.slice(-2)).toEqual([names[0], join(dir, "new.md")]);
    expect(left).not.toContain(names[1]);
    // It writes 1,000 files: more than the 5 s default on a busy computer.
  }, 60_000);

  it.each([
    ["the older form", { first: textHash("a") }],
    ["an array", [1]],
    ["null", null],
    ["a number", 7],
    ["a string", "text"],
    ["another version", { version: 3, files: { PATH: { id: "first", hash: "h" } } }],
    ["files that are a number", { version: 2, files: 7 }],
    ["files that are an array", { version: 2, files: [{ id: "first", hash: "h" }] }],
    ["files that are null", { version: 2, files: null }],
    ["a record that is null", { version: 2, files: { PATH: null } }],
    ["a record with a number for an id", { version: 2, files: { PATH: { id: 1, hash: "h" } } }],
    ["a record with no hash", { version: 2, files: { PATH: { id: "first" } } }],
  ])("counts %s as nothing recorded, and replaces it", (_name, content) => {
    const folder = fresh();
    const state = createState(folder);
    const path = file(temp(), "a.md");
    state.write("fetched", JSON.parse(JSON.stringify(content).replace("PATH", path)));
    expect(fetchedHash(state, path, "first")).toBeNull();
    rememberFetched(state, path, "first", "a");
    expect(stored(folder)).toEqual({
      version: 2,
      files: { [path]: { id: "first", hash: textHash("a") } },
    });
  });
});
