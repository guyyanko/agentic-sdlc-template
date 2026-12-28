// What a command gets: its input and output, the project, and the things read only when asked.
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_FILE, type Config, findRoot, isInside, loadConfig, realTarget } from "./config.ts";
import { readKey } from "./key.ts";
import { Failure, Refusal, SetupRefusal } from "./output.ts";
import { linearUrl, loadSettings, type Settings, stateDir, timeoutMs } from "./settings.ts";
import { createState } from "./state.ts";

export type Io = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  out(line: string): void;
  err(line: string): void;
  now?(): Date;
  newId?(): string;
};
export type JsonStore = {
  read<T>(name: string): T | null;
  write(name: string, value: unknown): void;
};
export type State = JsonStore & {
  dir: string;
  lock<T>(name: string, fn: () => Promise<T>): Promise<T>;
};
export type ClientOptions = { key: string; url: string; timeoutMs: number; maxWaitSec: number };
export type Ctx = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  out(line: string): void;
  err(line: string): void;
  now(): Date;
  /** UUID v4 */
  newId(): string;
  root: string;
  /** Whether there is a settings file; without one, `config` throws. */
  hasConfig: boolean;
  config: Config;
  settings: Settings;
  state: State;
  clientOptions(): ClientOptions;
};
export type Command = {
  /** "optional": runs in any git checkout; the settings are read when its top has the file. */
  needsConfig: boolean | "optional";
  live: boolean;
  usage: string;
  run(ctx: Ctx, args: string[]): Promise<void>;
};

/** The nearest folder at or above `cwd` with a `.git` entry: a folder, or a file in a worktree. */
function checkoutTop(cwd: string): string {
  for (let dir = cwd; ; dir = dirname(dir)) {
    try {
      lstatSync(join(dir, ".git"));
      return dir;
    } catch {
      if (dirname(dir) === dir) throw new Refusal("not inside a git checkout");
    }
  }
}

/** `onKey` is told the key when it is read, so output can be kept free of it. */
export function createContext(
  io: Io,
  needsConfig: Command["needsConfig"],
  onKey: (key: string) => void,
): Ctx {
  let root = io.cwd;
  if (needsConfig === true) root = findRoot(io.cwd);
  if (needsConfig === "optional") root = checkoutTop(io.cwd);
  const hasConfig =
    needsConfig === true || (needsConfig === "optional" && existsSync(join(root, CONFIG_FILE)));
  const config = hasConfig ? loadConfig(root) : null;
  let settings: Settings | null = null;
  let state: State | null = null;
  const project = (): Config => {
    if (config === null) throw new Failure("this command has no project settings");
    return config;
  };
  return {
    cwd: io.cwd,
    env: io.env,
    out: io.out,
    err: io.err,
    now: () => io.now?.() ?? new Date(),
    newId: () => io.newId?.() ?? randomUUID(),
    root,
    hasConfig,
    get config() {
      return project();
    },
    get settings() {
      settings ??= loadSettings(io.env);
      return settings;
    },
    get state() {
      if (state === null) {
        const dir = stateDir(io.env, io.cwd, project().name);
        const real = realTarget(dir);
        const realRoot = realTarget(root);
        if (real === null || realRoot === null || isInside(realRoot, real)) {
          throw new SetupRefusal("the state folder must be outside the project");
        }
        state = createState(dir);
      }
      return state;
    },
    clientOptions() {
      const { limits } = project();
      const key = readKey(io.env, io.cwd);
      onKey(key);
      return {
        key,
        url: linearUrl(io.env),
        timeoutMs: timeoutMs(io.env),
        maxWaitSec: limits.maxWaitSec,
      };
    },
  };
}
