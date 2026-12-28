// The private state folder: small JSON files, written whole or not at all, and a lock.
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import type { JsonStore, State } from "./context.ts";
import { Failure, redact, SetupRefusal } from "./output.ts";

const NAMES = new Set(["ids", "issues", "queue", "rejected", "fetched", "refused"]);
const LOCK_NAME = /^[a-z][a-z-]*$/;
const LOCK_WAIT_MS = 30_000;
const LOCK_POLL_MS = 50;

/** Write a new private file, all of it, before anything can see it under its final name. */
export function writeNew(path: string, text: string, mode: number): void {
  const fd = openSync(path, "wx", mode);
  try {
    const bytes = Buffer.from(text, "utf8");
    let done = 0;
    while (done < bytes.length) done += writeSync(fd, bytes, done, bytes.length - done);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Replace `path` in one step. */
export function replaceFile(path: string, text: string, mode: number): void {
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeNew(temp, text, mode);
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** True when the lock file is there and the process that made it is not. */
function stale(path: string): boolean {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return false;
  }
  const pid = Number(text.split(" ")[0]);
  return !Number.isInteger(pid) || pid <= 0 || processGone(pid);
}

/** Make the lock with its content in one step; false when it is there already. */
function tryLock(path: string, content: string): boolean {
  // Waiting costs one look, not a written file, each time.
  if (existsSync(path)) return false;
  const temp = `${path}.${randomUUID()}.tmp`;
  writeNew(temp, content, 0o600);
  try {
    linkSync(temp, path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  } finally {
    rmSync(temp, { force: true });
  }
}

/** Remove a dead process's lock. Only one process at a time may, or it could remove a new one. */
function takeOver(path: string, content: string): void {
  const guard = `${path}.take`;
  if (tryLock(guard, content)) {
    try {
      if (stale(path)) rmSync(path, { force: true });
    } finally {
      rmSync(guard, { force: true });
    }
  } else if (stale(guard)) rmSync(guard, { force: true });
}

export function createState(dir: string): State {
  const ensure = () => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(dir);
    if (!stat.isDirectory()) throw new SetupRefusal(`the state folder is a link or a file: ${dir}`);
    if (stat.uid !== process.getuid?.()) {
      throw new SetupRefusal(`the state folder belongs to another user: ${dir}`);
    }
    if ((stat.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
  };
  const fileOf = (name: string) => {
    if (!NAMES.has(name)) throw new Failure(`no state file is called ${name}`);
    ensure();
    return join(dir, `${name}.json`);
  };
  const store: JsonStore = {
    read<T>(name: string): T | null {
      const path = fileOf(name);
      let fd: number;
      try {
        fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw new Failure(`the state file ${name}.json cannot be opened`);
      }
      try {
        return JSON.parse(readFileSync(fd, "utf8")) as T;
      } catch {
        throw new Failure(`the state file ${name}.json is damaged; remove it from ${dir}`);
      } finally {
        closeSync(fd);
      }
    },
    write(name: string, value: unknown): void {
      replaceFile(fileOf(name), `${redact(JSON.stringify(value), null)}\n`, 0o600);
    },
  };
  return {
    dir,
    ...store,
    async lock<T>(name: string, fn: () => Promise<T>): Promise<T> {
      if (!LOCK_NAME.test(name)) throw new Failure(`not a lock name: ${name}`);
      ensure();
      const path = join(dir, `${name}.lock`);
      const content = `${process.pid} ${randomUUID()}`;
      const deadline = Date.now() + LOCK_WAIT_MS;
      while (!tryLock(path, content)) {
        if (stale(path)) takeOver(path, content);
        if (Date.now() >= deadline) {
          throw new Failure("another devflow command is still running; nothing changed");
        }
        await new Promise((done) => setTimeout(done, LOCK_POLL_MS));
      }
      try {
        return await fn();
      } finally {
        rmSync(path, { force: true });
      }
    },
  };
}

/** SHA-256 of a text exactly as Linear returned it; null counts as empty. */
export function textHash(text: string | null): string {
  return createHash("sha256")
    .update(text ?? "", "utf8")
    .digest("hex");
}

/** How many files are remembered; the oldest go first. */
const FETCHED_KEPT = 1000;

type Fetched = { id: string; hash: string };

/**
 * What was read, by the real path of the file it was saved to, oldest first. A file of the older
 * form, or any content of another shape, holds nothing.
 */
function records(state: JsonStore): [string, Fetched][] {
  const all = state.read<{ version?: unknown; files?: unknown } | null>("fetched");
  const files = all?.version === 2 ? all.files : null;
  if (typeof files !== "object" || files === null || Array.isArray(files)) return [];
  return Object.entries(files as Record<string, Partial<Fetched> | null>).filter(
    (e): e is [string, Fetched] => typeof e[1]?.id === "string" && typeof e[1].hash === "string",
  );
}

/** `file` is the real path the text was saved to; it stands for one text only. */
export function rememberFetched(
  state: JsonStore,
  file: string,
  id: string,
  text: string | null,
): void {
  const others = records(state).filter(([path]) => path !== file && existsSync(path));
  const kept = [...others, [file, { id, hash: textHash(text) }] as const].slice(-FETCHED_KEPT);
  state.write("fetched", { version: 2, files: Object.fromEntries(kept) });
}

/** The hash of what `file` was saved from, when that was the text of `id`. */
export function fetchedHash(state: JsonStore, file: string, id: string): string | null {
  const found = records(state).find(([path]) => path === file)?.[1];
  return found?.id === id ? found.hash : null;
}

/** How many refused texts are remembered; the oldest go first. */
const REFUSED_KEPT = 100;

/** Hashes only, never a text: of the refused text, and of what it was made from. */
type Refused = { id: string; hash: string; from: string };

/** Oldest first. Any content of another shape holds nothing. */
function refusals(state: JsonStore): Refused[] {
  const all = state.read<unknown>("refused");
  if (!Array.isArray(all)) return [];
  return (all as (Partial<Refused> | null)[]).filter(
    (r): r is Refused =>
      typeof r?.id === "string" && typeof r.hash === "string" && typeof r.from === "string",
  );
}

/** White space at its ends does not make it another text: Linear is compared the same way. */
const refusedHash = (text: string) => textHash(text.trim());

/** `text` for the record `id` was refused; `from` is the hash of what it was made from. */
export function rememberRefused(state: JsonStore, id: string, text: string, from: string): void {
  const hash = refusedHash(text);
  const others = refusals(state).filter((r) => r.id !== id || r.hash !== hash || r.from !== from);
  state.write("refused", [...others, { id, hash, from }].slice(-REFUSED_KEPT));
}

/**
 * Whether `text` for `id` was refused when it was made from something else than `from`. Made
 * from the same again means that the other change was undone, so then it may be sent.
 */
export function wasRefused(state: JsonStore, id: string, text: string, from: string): boolean {
  const hash = refusedHash(text);
  return refusals(state).some((r) => r.id === id && r.hash === hash && r.from !== from);
}
