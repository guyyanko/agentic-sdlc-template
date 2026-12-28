import { chmodSync, linkSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { knownKeys, readKey } from "../../../../scripts/devflow/core/key.ts";
import { configHome, stateHome } from "../../../../scripts/devflow/core/settings.ts";
import { cleanup, home, KEY, put, temp, thrown } from "./helpers.ts";

afterAll(cleanup);
afterEach(() => vi.restoreAllMocks());

const keyFile = (dir: string) => join(dir, ".config/devflow/linear.key");
const refusal = (env: NodeJS.ProcessEnv) => {
  const error = thrown(() => readKey(env));
  expect(error.name).toBe("Refusal");
  expect(error.message).not.toContain("test-key");
  return error.message;
};
const named = (path: string) => ({ HOME: temp(), DEVFLOW_LINEAR_KEY_FILE: path });
const file = (text: string, mode = 0o600) => put(join(temp(), "linear.key"), text, mode);

describe("where the key comes from", () => {
  it("is the default file when no variable is set", () => {
    expect(readKey({ HOME: home() })).toBe(KEY);
  });

  it("follows XDG_CONFIG_HOME", () => {
    const config = temp();
    put(join(config, "devflow/linear.key"), KEY, 0o600);
    expect(readKey({ HOME: temp(), XDG_CONFIG_HOME: config })).toBe(KEY);
  });

  it("prefers DEVFLOW_LINEAR_KEY, then DEVFLOW_LINEAR_KEY_FILE, then the default file", () => {
    const env = { HOME: home(), DEVFLOW_LINEAR_KEY_FILE: file("from-named-file") };
    expect(readKey({ ...env, DEVFLOW_LINEAR_KEY: "  from-variable\n" })).toBe("from-variable");
    expect(readKey(env)).toBe("from-named-file");
  });

  it("says in plain words where to put a missing key", () => {
    expect(refusal({ HOME: temp() })).toBe(
      "no Linear key: save it as one line in ~/.config/devflow/linear.key, then chmod 600 that file",
    );
  });

  it("does not repeat the value of DEVFLOW_LINEAR_KEY_FILE, which could be a key", () => {
    expect(refusal(named("/nowhere/test-key-not-real"))).toContain(
      "the file named by DEVFLOW_LINEAR_KEY_FILE",
    );
  });
});

describe("the key file", () => {
  it.each([0o640, 0o604, 0o644, 0o660, 0o601])("is refused with mode %o", (mode) => {
    expect(refusal({ HOME: home(KEY, mode) })).toContain("chmod 600");
  });

  it.each([0o600, 0o400])("is accepted with mode %o", (mode) => {
    expect(readKey({ HOME: home(KEY, mode) })).toBe(KEY);
  });

  it("is refused when it is a folder", () => {
    const dir = temp();
    mkdirSync(keyFile(dir), { recursive: true, mode: 0o700 });
    expect(refusal({ HOME: dir })).toContain("is not a regular file");
  });

  it("is refused when it is a link to a file others can read", () => {
    const link = join(temp(), "link");
    symlinkSync(file(KEY, 0o644), link);
    expect(refusal(named(link))).toContain("chmod 600");
  });

  it("is refused when it belongs to another user", () => {
    const uid = process.getuid?.() as number;
    vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
    expect(refusal({ HOME: home() })).toContain("belongs to another user");
  });

  it.each(["folder", "file"])("is refused in a repository (.git as a %s)", (form) => {
    const repo = temp();
    if (form === "folder") mkdirSync(join(repo, ".git"));
    else put(join(repo, ".git"), "gitdir: elsewhere\n");
    const path = put(join(repo, "deep/er/linear.key"), KEY, 0o600);
    expect(refusal(named(path))).toContain("inside a git repository");
  });

  it("is refused when a link from outside leads into a repository", () => {
    const repo = temp();
    mkdirSync(join(repo, ".git"));
    const link = join(temp(), "link");
    symlinkSync(put(join(repo, "linear.key"), KEY, 0o600), link);
    expect(refusal(named(link))).toContain("inside a git repository");
  });

  it.each(["", " \n\t\n"])("is refused when empty (%j)", (text) => {
    expect(refusal(named(file(text)))).toContain("is empty");
  });

  it.each(["test-key\n-not-real", "test-key not-real", "test-key\u0007", "test-key-é"])(
    "is refused, without being shown, with a character outside visible ASCII (%j)",
    (text) => {
      expect(refusal(named(file(text)))).toContain("one line of plain characters");
    },
  );

  it("is refused at 1 KB and accepted one byte below", () => {
    expect(refusal(named(file("k".repeat(1024))))).toContain("too large");
    expect(readKey(named(file("k".repeat(1023))))).toBe("k".repeat(1023));
  });

  it("has its surrounding white space cut", () => {
    expect(readKey(named(file(`\n  ${KEY} \r\n\n`)))).toBe(KEY);
  });

  it("is checked the same way for DEVFLOW_LINEAR_KEY", () => {
    expect(refusal({ HOME: temp(), DEVFLOW_LINEAR_KEY: "test-key\nnot" })).toContain(
      "DEVFLOW_LINEAR_KEY must hold the key alone",
    );
  });

  it("stays the same file under another name", () => {
    const dir = home();
    const other = join(temp(), "other");
    linkSync(keyFile(dir), other);
    chmodSync(other, 0o600);
    expect(readKey(named(other))).toBe(KEY);
  });
});

describe("an environment without HOME", () => {
  it("never falls back to the account's own home folder", () => {
    // Stands for the real home: os.homedir() reads the process's HOME.
    vi.stubEnv("HOME", home("planted-key-not-real"));
    try {
      expect(thrown(() => readKey({})).message).toContain("no Linear key");
      expect(knownKeys({}, temp())).toEqual([]);
      expect(configHome({})).toBe("/nonexistent/.config");
      expect(stateHome({})).toBe("/nonexistent/.local/state");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("a relative DEVFLOW_LINEAR_KEY_FILE", () => {
  it("is the same file for reading and for keeping it out of text: from the command's folder", () => {
    const cwd = temp();
    put(join(cwd, "my.key"), "relative-key-not-real", 0o600);
    const env = { HOME: temp(), DEVFLOW_LINEAR_KEY_FILE: "my.key" };
    expect(readKey(env, cwd)).toBe("relative-key-not-real");
    expect(knownKeys(env, cwd)).toEqual(["relative-key-not-real"]);
  });
});

describe("a key file that cannot be opened", () => {
  it("is refused in plain words", () => {
    const path = join(file("x"), "below-a-file");
    expect(refusal(named(path))).toBe("the file named by DEVFLOW_LINEAR_KEY_FILE cannot be opened");
  });
});

describe("knownKeys", () => {
  it("finds the values in the variable and in every key file, safe to read or not", () => {
    const env = {
      HOME: home("default-key-not-real", 0o644),
      DEVFLOW_LINEAR_KEY_FILE: file("named-key-not-real"),
      DEVFLOW_LINEAR_KEY: "variable-key-not-real",
    };
    expect(knownKeys(env, temp()).sort()).toEqual([
      "default-key-not-real",
      "named-key-not-real",
      "variable-key-not-real",
    ]);
  });

  it("is empty when there is no key", () => {
    expect(knownKeys({ HOME: temp() }, temp())).toEqual([]);
  });
});
