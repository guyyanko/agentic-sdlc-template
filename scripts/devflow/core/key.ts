// The Linear key: read from the environment or one private file, and never shown.
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { SetupRefusal } from "./output.ts";
import { configHome } from "./settings.ts";

const MAX_BYTES = 1024;
/** Shorter file content is not treated as a key when searching text for one. */
const MIN_SECRET = 8;
const VISIBLE = /^[\x21-\x7e]+$/;

const defaultKeyFile = (env: NodeJS.ProcessEnv) => join(configHome(env), "devflow", "linear.key");

/** Every place a key file may be: the named one and the default one. */
export function keyFiles(env: NodeJS.ProcessEnv, cwd: string): string[] {
  const named = env.DEVFLOW_LINEAR_KEY_FILE;
  return named ? [resolve(cwd, named), defaultKeyFile(env)] : [defaultKeyFile(env)];
}

/** How messages name the key file. The variable's value is never shown: it could be a key. */
function fileName(env: NodeJS.ProcessEnv): string {
  if (env.DEVFLOW_LINEAR_KEY_FILE) return "the file named by DEVFLOW_LINEAR_KEY_FILE";
  return env.XDG_CONFIG_HOME
    ? "devflow/linear.key in your XDG_CONFIG_HOME"
    : "~/.config/devflow/linear.key";
}

function check(raw: string, where: string): string {
  const key = raw.trim();
  if (key === "") throw new SetupRefusal(`no Linear key: ${where} is empty`);
  if (!VISIBLE.test(key)) {
    throw new SetupRefusal(`${where} must hold the key alone, on one line of plain characters`);
  }
  return key;
}

/** The first folder at or above `dir` that holds `.git`, as folder or file. */
function inRepository(dir: string): boolean {
  for (let at = dir; ; at = dirname(at)) {
    try {
      lstatSync(join(at, ".git"));
      return true;
    } catch {
      if (dirname(at) === at) return false;
    }
  }
}

function readUpTo(fd: number, max: number): string {
  const buffer = Buffer.alloc(max);
  let length = 0;
  while (length < max) {
    const n = readSync(fd, buffer, length, max - length, null);
    if (n === 0) break;
    length += n;
  }
  return buffer.toString("utf8", 0, length);
}

function fromFile(env: NodeJS.ProcessEnv, cwd: string): string {
  const where = fileName(env);
  const named = env.DEVFLOW_LINEAR_KEY_FILE;
  const path = named ? resolve(cwd, named) : defaultKeyFile(env);
  let fd: number;
  try {
    // Non-blocking, so a pipe in that place cannot hang the command.
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      throw new SetupRefusal(
        `no Linear key: save it as one line in ${where}, then chmod 600 that file`,
      );
    }
    throw new SetupRefusal(`${where} cannot be opened`);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new SetupRefusal(`${where} is not a regular file`);
    if (stat.uid !== process.getuid?.()) throw new SetupRefusal(`${where} belongs to another user`);
    if ((stat.mode & 0o077) !== 0) {
      throw new SetupRefusal(`others on this computer can open ${where}: run chmod 600 on it`);
    }
    if (stat.size >= MAX_BYTES) throw new SetupRefusal(`${where} is too large to be a key (1 KB)`);
    const real = existsSync(path) ? realpathSync.native(path) : null;
    const same = real === null ? null : statSync(real);
    if (real === null || same?.ino !== stat.ino || same.dev !== stat.dev) {
      throw new SetupRefusal(`${where} changed while it was read; try again`);
    }
    if (inRepository(dirname(real))) {
      throw new SetupRefusal(`${where} is inside a git repository; move the key out of it`);
    }
    return check(readUpTo(fd, MAX_BYTES), where);
  } finally {
    closeSync(fd);
  }
}

/** The key. Refuses with plain words that never hold any part of it. */
export function readKey(env: NodeJS.ProcessEnv, cwd: string = process.cwd()): string {
  const direct = env.DEVFLOW_LINEAR_KEY;
  if (direct) return check(direct, "DEVFLOW_LINEAR_KEY");
  return fromFile(env, cwd);
}

/**
 * Every value that may be the key, safe to read or not. Only for keeping it out of text:
 * never for sending it anywhere.
 */
export function knownKeys(env: NodeJS.ProcessEnv, cwd: string): string[] {
  const found = new Set<string>();
  const direct = env.DEVFLOW_LINEAR_KEY?.trim();
  if (direct) found.add(direct);
  for (const path of keyFiles(env, cwd)) {
    try {
      const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        if (!fstatSync(fd).isFile()) continue;
        const text = readUpTo(fd, MAX_BYTES);
        for (const part of text.split(/\s+/)) if (part.length >= MIN_SECRET) found.add(part);
      } finally {
        closeSync(fd);
      }
    } catch {
      // No such file: nothing to keep out.
    }
  }
  return [...found];
}
