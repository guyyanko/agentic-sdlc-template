// A refusal that comes from the set-up, not from the issue: a lifecycle command answers FAILED, so
// that it is run again once the cause is fixed; `devflow linear` itself answers REFUSED as before.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createContext } from "../../../../scripts/devflow/core/context.ts";
import { readKey } from "../../../../scripts/devflow/core/key.ts";
import { Refusal, SetupRefusal } from "../../../../scripts/devflow/core/output.ts";
import { linearUrl, loadSettings, timeoutMs } from "../../../../scripts/devflow/core/settings.ts";
import { createState } from "../../../../scripts/devflow/core/state.ts";
import { linear } from "../../../../scripts/devflow/flow/linear.ts";
import { ACME_CONFIG, uid } from "../fake/index.ts";
import { cleanup, KEY, NOW, put, type Sandbox, sandbox } from "./helpers.ts";

vi.setConfig({ testTimeout: 180_000 });

/** While on, the key file looks like another file at the second look. Otherwise `fs` as it is. */
const swapped = vi.hoisted(() => ({ on: false }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const statSync = (path: string) => {
    const stat = fs.statSync(path);
    if (swapped.on) stat.ino += 1;
    return stat;
  };
  return { ...fs, statSync, default: { ...fs, statSync } };
});

const folders: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await cleanup();
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ME = `${uid(2, 1)},${uid(2, 2)}`;
const SET = ["set", "ACME-14", "state=done"];
const CLAIM = ["claim", "ACME-14", "--kind", "feat", "--size", "small", "--area", "web"];

async function viaLinear(s: Sandbox, args: string[], env: Record<string, string>) {
  const io = {
    cwd: s.cwd,
    env: {
      HOME: s.home,
      DEVFLOW_ME: ME,
      DEVFLOW_LINEAR_KEY: KEY,
      DEVFLOW_LINEAR_URL: s.fake?.url ?? "",
      ...env,
    },
    out: () => {},
    err: () => {},
    now: () => NOW,
  };
  return linear(
    createContext(io, "optional", () => {}),
    args,
  );
}

type Cause = {
  args?: string[];
  env?: Record<string, string>;
  make?: (s: Sandbox) => void;
};
const otherWorkspace = (s: Sandbox) => {
  s.world.workspace.urlKey = "other";
};
const config = (change: object) => (s: Sandbox) =>
  put(s.cwd, {
    "devflow.config.json": JSON.stringify({
      ...ACME_CONFIG,
      linear: { ...ACME_CONFIG.linear, ...change },
    }),
  });
const NOT_ME = { DEVFLOW_ME: uid(2, 3) };

const CAUSES: [string, string, Cause][] = [
  ["there is no key", "no Linear key", { env: { DEVFLOW_LINEAR_KEY: "" } }],
  ["the key is of another workspace", "the key opens the workspace", { make: otherWorkspace }],
  [
    "no workspace is named",
    "devflow.config.json names no workspace",
    { make: config({ workspace: undefined }) },
  ],
  ["a setting is wrong", "DEVFLOW_TIMEOUT_MS", { env: { DEVFLOW_TIMEOUT_MS: "soon" } }],
  [
    'the user is not in "me", for set',
    'the user of this key is not in "me"',
    { args: ["set", "ACME-14", "assignee=me"], env: NOT_ME },
  ],
  [
    'the user is not in "me", for claim',
    'the user of this key is not in "me"',
    { args: CLAIM, env: NOT_ME },
  ],
  [
    "a state name of the settings is missing",
    'no state "Shipped"',
    { make: config({ states: { ...ACME_CONFIG.linear.states, done: "Shipped" } }) },
  ],
  [
    "a label name of the settings is missing",
    'no label "gone"',
    {
      args: CLAIM,
      make: config({
        labels: { ...ACME_CONFIG.linear.labels, areas: { web: "gone" } },
      }),
    },
  ],
];

describe("a refusal that comes from the set-up", () => {
  it.each(CAUSES)("comes back from linear() as FAILED when %s", async (_, reason, cause) => {
    const s = await sandbox({ linear: true });
    cause.make?.(s);
    const answer = await viaLinear(s, cause.args ?? SET, cause.env ?? {});
    expect(answer.code).toBe(1);
    expect(answer.line.startsWith(`FAILED ${reason}`), answer.line).toBe(true);
  });

  // A missing name was FAILED already, on the command line too.
  it.each(CAUSES.filter(([name]) => !name.includes("is missing")))(
    "stays REFUSED with code 1 for `devflow linear` when %s",
    async (_, reason, cause) => {
      const s = await sandbox({ linear: true });
      cause.make?.(s);
      const run = await s.run(["linear", ...(cause.args ?? SET)], { env: cause.env ?? {} });
      expect(run.code).toBe(1);
      expect(run.out.startsWith(`REFUSED ${reason}`), run.out).toBe(true);
    },
  );

  it("leaves a refusal about the issue as REFUSED", async () => {
    const s = await sandbox({ linear: true });
    Object.assign(s.world.issues.find((i) => i.number === 14) as object, { trashed: true });
    expect(await viaLinear(s, SET, {})).toEqual({
      code: 1,
      line: "REFUSED ACME-14 is deleted in Linear",
    });
  });

  it("stops `start --issue` before anything is made", async () => {
    const s = await sandbox({ linear: true });
    const run = await s.run(
      ["start", "demo", "--kind", "feat", "--size", "small", "--issue", "ACME-14", "--area", "web"],
      { env: { DEVFLOW_LINEAR_KEY: "" } },
    );
    expect(run.code).toBe(1);
    expect(run.out).toMatch(/^FAILED no Linear key/);
    expect(await s.git("branch", "--list", "build/*")).toBe("");
    expect(await s.git("status", "--porcelain", "--ignored")).not.toContain(".build");
    expect(s.fake?.requests).toEqual([]);
  });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "devflow-setup-"));
  folders.push(dir);
  return dir;
}

/** A home with `content` as the key file. */
function keyHome(content: string, mode = 0o600): string {
  const home = temp();
  mkdirSync(join(home, ".config/devflow"), { recursive: true });
  const path = join(home, ".config/devflow/linear.key");
  writeFileSync(path, content);
  chmodSync(path, mode);
  return home;
}

const thrownBy = (act: () => unknown): unknown => {
  try {
    act();
  } catch (error) {
    return error;
  }
  return undefined;
};
const isSetup = (act: () => unknown, words: string) => {
  const error = thrownBy(act);
  expect(error).toBeInstanceOf(SetupRefusal);
  expect((error as Error).message).toContain(words);
};

describe("what the set-up refuses is marked as such", () => {
  it("is still a Refusal by class and name", () => {
    const error = new SetupRefusal("x");
    expect(error).toBeInstanceOf(Refusal);
    expect(error.name).toBe("Refusal");
    expect(new Refusal("x")).not.toBeInstanceOf(SetupRefusal);
  });

  const key = (home: string) => () => readKey({ HOME: home }, home);

  it.each([
    ["is empty", "", 0o600, "is empty"],
    ["holds two words", "two words", 0o600, "on one line"],
    ["can be read by others", "made-up-value", 0o644, "others on this computer"],
    ["is too large", "x".repeat(2000), 0o600, "too large"],
    ["cannot be opened", "made-up-value", 0o000, "cannot be opened"],
  ])("a key file that %s", (_, content, mode, words) => {
    isSetup(key(keyHome(content, mode)), words);
  });

  it("a key file that is missing, is a folder, is in a repository or is another user's", () => {
    isSetup(key(temp()), "no Linear key");
    const folder = temp();
    mkdirSync(join(folder, ".config/devflow/linear.key"), { recursive: true });
    isSetup(key(folder), "not a regular file");
    const repository = keyHome("made-up-value");
    mkdirSync(join(repository, ".git"));
    isSetup(key(repository), "inside a git repository");
    const home = keyHome("made-up-value");
    vi.spyOn(process, "getuid").mockReturnValue(424_242);
    isSetup(key(home), "belongs to another user");
  });

  it("a key file that changed while it was read", () => {
    const home = keyHome("made-up-value");
    expect(key(home)()).toBe("made-up-value");
    swapped.on = true;
    try {
      isSetup(key(home), "changed while it was read");
    } finally {
      swapped.on = false;
    }
  });

  it("a wrong setting of the environment or of settings.json", () => {
    isSetup(() => timeoutMs({ DEVFLOW_TIMEOUT_MS: "0" }), "DEVFLOW_TIMEOUT_MS");
    isSetup(() => linearUrl({ DEVFLOW_LINEAR_URL: "https://example.com" }), "for tests only");
    isSetup(() => loadSettings({ DEVFLOW_ME: "x" }), "not a Linear user id");
    for (const [text, words] of [
      ["{", "not valid JSON"],
      ["[]", 'must hold {"me"'],
      ['{"other": 1}', "nothing else"],
    ]) {
      const home = temp();
      put(home, { ".config/devflow/settings.json": text as string });
      isSetup(() => loadSettings({ HOME: home }), words as string);
    }
    const unreadable = temp();
    mkdirSync(join(unreadable, ".config/devflow/settings.json"), { recursive: true });
    isSetup(() => loadSettings({ HOME: unreadable }), "cannot be read");
  });

  it("a state folder that is a link, another user's or inside the project", async () => {
    const dir = temp();
    symlinkSync(temp(), join(dir, "linked"));
    isSetup(() => createState(join(dir, "linked")).read("ids"), "is a link or a file");
    const s = await sandbox({ linear: true });
    const io = {
      cwd: s.cwd,
      env: { HOME: s.home, DEVFLOW_STATE_DIR: join(s.cwd, "state") },
      out: () => {},
      err: () => {},
    };
    isSetup(
      () => createContext(io, "optional", () => {}).state,
      "the state folder must be outside the project",
    );
    vi.spyOn(process, "getuid").mockReturnValue(424_242);
    isSetup(() => createState(temp()).read("ids"), "belongs to another user");
  });
});
