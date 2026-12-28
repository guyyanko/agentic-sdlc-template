// The builder's own settings: who "me" is, where state lives, and what the environment may set.
import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { SetupRefusal } from "./output.ts";

export type Settings = { me: string[] };

export const LINEAR_API_URL = "https://api.linear.app/graphql";
const DEFAULT_TIMEOUT_MS = 20_000;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Only the HOME of the environment that was given: never the account's own, so a caller with a
 * made-up environment can never reach the real key, settings or state.
 */
export function homeDir(env: NodeJS.ProcessEnv): string {
  return env.HOME || "/nonexistent";
}

/** An XDG variable counts only when it is an absolute path. */
function xdg(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const set = env[name];
  return set && isAbsolute(set) ? set : join(homeDir(env), fallback);
}

export const configHome = (env: NodeJS.ProcessEnv) => xdg(env, "XDG_CONFIG_HOME", ".config");
export const stateHome = (env: NodeJS.ProcessEnv) => xdg(env, "XDG_STATE_HOME", ".local/state");

/** The state folder of one project. */
export function stateDir(env: NodeJS.ProcessEnv, cwd: string, name: string): string {
  const base = env.DEVFLOW_STATE_DIR
    ? resolve(cwd, env.DEVFLOW_STATE_DIR)
    : join(stateHome(env), "devflow");
  return join(base, name);
}

export function timeoutMs(env: NodeJS.ProcessEnv): number {
  const set = env.DEVFLOW_TIMEOUT_MS;
  if (!set) return DEFAULT_TIMEOUT_MS;
  if (!/^[1-9][0-9]{0,8}$/.test(set)) {
    throw new SetupRefusal("DEVFLOW_TIMEOUT_MS must be a whole number of milliseconds above 0");
  }
  return Number(set);
}

/** Linear's address. Another one is for tests only, and only on this computer. */
export function linearUrl(env: NodeJS.ProcessEnv): string {
  const set = env.DEVFLOW_LINEAR_URL;
  if (set === undefined) return LINEAR_API_URL;
  const url = URL.canParse(set) ? new URL(set) : null;
  if (
    url === null ||
    url.protocol !== "http:" ||
    !LOOPBACK.has(url.hostname) ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new SetupRefusal(
      "DEVFLOW_LINEAR_URL is for tests only: http to 127.0.0.1, localhost or [::1]",
    );
  }
  return url.href;
}

function fromFile(env: NodeJS.ProcessEnv): string[] {
  let text: string;
  try {
    text = readFileSync(join(configHome(env), "devflow", "settings.json"), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new SetupRefusal("your devflow settings.json cannot be read");
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SetupRefusal("your devflow settings.json is not valid JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SetupRefusal('your devflow settings.json must hold {"me": [ids]}');
  }
  const { me = [], ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || !Array.isArray(me)) {
    throw new SetupRefusal('your devflow settings.json must hold {"me": [ids]} and nothing else');
  }
  return me.map((id) => String(id));
}

export function loadSettings(env: NodeJS.ProcessEnv): Settings {
  const listed = env.DEVFLOW_ME
    ? env.DEVFLOW_ME.split(",")
        .map((id) => id.trim())
        .filter((id) => id !== "")
    : fromFile(env);
  const bad = listed.filter((id) => !UUID.test(id)).length;
  if (bad > 0) {
    const where = env.DEVFLOW_ME ? "DEVFLOW_ME" : 'your devflow settings.json ("me")';
    throw new SetupRefusal(`${where}: ${bad} of the ids is not a Linear user id (a UUID)`);
  }
  return { me: listed.map((id) => id.toLowerCase()) };
}
