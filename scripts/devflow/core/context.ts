// What a command gets: its input and output, the project, and the things read only when asked.
import { randomUUID } from "node:crypto";
import { type Config, findRoot, isInside, loadConfig, realTarget } from "./config.ts";
import { readKey } from "./key.ts";
import { Failure, Refusal } from "./output.ts";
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
  config: Config;
  settings: Settings;
  state: State;
  clientOptions(): ClientOptions;
};
export type Command = {
  needsConfig: boolean;
  live: boolean;
  usage: string;
  run(ctx: Ctx, args: string[]): Promise<void>;
};

/** `onKey` is told the key when it is read, so output can be kept free of it. */
export function createContext(io: Io, needsConfig: boolean, onKey: (key: string) => void): Ctx {
  const root = needsConfig ? findRoot(io.cwd) : io.cwd;
  const config = needsConfig ? loadConfig(root) : null;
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
          throw new Refusal("the state folder must be outside the project");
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
