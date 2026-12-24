// The only code graph file that writes graphs and the build lock (read side: common.ts).
// Run with Node 24.
import { mkdirSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LockHolder } from "./common.ts";
import { graphPath, isAlive, listGraphs, lockPath, readLock, SHA_RE, utcSecond } from "./common.ts";

/** An unparsable lock younger than this may still be mid-write, so it is respected. */
export const STALE_LOCK_MS = 60_000;
/** A real build takes about 7 minutes; a lock older than this is taken over even if its pid looks alive. */
export const MAX_BUILD_MS = 3_600_000;

export type AcquireResult = { ok: true } | { ok: false; holder: LockHolder };

const lockText = (pid: number, sha: string, time: string) => `${pid} ${sha} ${time}\n`;

function isCode(e: unknown, code: string): boolean {
  return (e as NodeJS.ErrnoException).code === code;
}

function tryCreate(path: string, text: string): boolean {
  try {
    writeFileSync(path, text, { flag: "wx" });
    return true;
  } catch (e) {
    if (isCode(e, "EEXIST")) return false;
    throw e;
  }
}

/** Whether a lock nobody is entitled to hold any more may be taken over (C6). */
function takeoverAllowed(holder: LockHolder, now: number): boolean {
  if (holder.pid === null) return now - holder.mtimeMs > STALE_LOCK_MS;
  if (!isAlive(holder.pid)) return true;
  const started = holder.time === null ? Number.NaN : Date.parse(holder.time);
  return now - started > MAX_BUILD_MS;
}

/** Take the one build lock of this cache folder. `now` is for tests. */
export function acquireLock(
  dir: string,
  pid: number,
  sha: string,
  now: number = Date.now(),
): AcquireResult {
  if (!SHA_RE.test(sha)) throw new Error(`not a 40-hex sha: ${sha}`);
  mkdirSync(dir, { recursive: true });
  const path = lockPath(dir);
  const text = lockText(pid, sha, utcSecond(new Date(now)));
  if (tryCreate(path, text)) return { ok: true };

  const holder = readLock(dir);
  if (holder !== null && !takeoverAllowed(holder, now)) return { ok: false, holder };

  if (holder !== null) {
    const stale = join(dir, `build.lock.stale.${pid}`);
    try {
      renameSync(path, stale);
      unlinkSync(stale);
    } catch (e) {
      if (!isCode(e, "ENOENT")) throw e;
    }
  }
  if (tryCreate(path, text)) return { ok: true };
  return {
    ok: false,
    holder: readLock(dir) ?? { pid: null, sha: null, time: null, mtimeMs: now },
  };
}

/** Hand the lock from one pid to another. Only while the lock names `fromPid`. */
export function setLockPid(dir: string, fromPid: number, toPid: number, sha: string): boolean {
  if (!SHA_RE.test(sha)) throw new Error(`not a 40-hex sha: ${sha}`);
  const holder = readLock(dir);
  if (holder === null || holder.pid !== fromPid) return false;
  // Keep the original time, so the one-hour cap counts from when the build began.
  const time = holder.time ?? utcSecond();
  const tmp = join(dir, `build.lock.tmp-${fromPid}`);
  writeFileSync(tmp, lockText(toPid, sha, time));
  renameSync(tmp, lockPath(dir));
  return true;
}

/** Remove the lock only if it names `pid`. */
export function releaseLock(dir: string, pid: number): boolean {
  const holder = readLock(dir);
  if (holder === null || holder.pid !== pid) return false;
  try {
    unlinkSync(lockPath(dir));
    return true;
  } catch {
    return false;
  }
}

/** Write a graph to a temp name and rename it into place. Returns the final path. */
export function writeGraphAtomic(dir: string, sha: string, json: string): string {
  if (!SHA_RE.test(sha)) throw new Error(`not a 40-hex sha: ${sha}`);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${sha}.json.tmp-${process.pid}`);
  const dest = graphPath(dir, sha);
  try {
    writeFileSync(tmp, json);
    renameSync(tmp, dest);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to clean up
    }
    throw e;
  }
  return dest;
}

const TMP_RE = /^\.[0-9a-f]{40}\.json\.tmp-(\d+)$/;

/** Keep `keepSha` and the 2 newest other graphs. Also removes dead builds' temp files. */
export function pruneGraphs(dir: string, keepSha: string): string[] {
  const removed: string[] = [];
  const drop = (path: string) => {
    try {
      unlinkSync(path);
      removed.push(path);
    } catch {
      // already gone
    }
  };
  let others = 0;
  for (const g of listGraphs(dir)) {
    if (g.sha === keepSha) continue;
    if (++others > 2) drop(g.path);
  }
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return removed;
  }
  for (const name of names) {
    const m = TMP_RE.exec(name);
    if (m && !isAlive(Number(m[1]))) drop(join(dir, name));
  }
  return removed;
}
