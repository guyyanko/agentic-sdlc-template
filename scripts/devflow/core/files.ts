// Files a caller names: which may be read, which may be written, and where long text goes.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  type Stats,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import {
  CONFIG_FILE,
  fold,
  isInside,
  isProtected,
  PROTECTED_LIST,
  realTarget,
  unfitFolder,
} from "./config.ts";
import type { Ctx } from "./context.ts";
import { keyFiles, knownKeys } from "./key.ts";
import { holdsKey, Refusal, redact } from "./output.ts";
import { replaceFile, writeNew } from "./state.ts";

const SLUG_MAX = 60;

function real(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/** The main checkout of the git repository that holds `root`, when there is one. */
export function mainCheckout(root: string): string | null {
  for (let dir = root; ; dir = dirname(dir)) {
    const dotGit = join(dir, ".git");
    let stat: Stats;
    try {
      stat = lstatSync(dotGit);
    } catch {
      if (dirname(dir) === dir) return null;
      continue;
    }
    if (stat.isDirectory()) return dir;
    try {
      // A linked worktree. Git records the link both ways; believe it only when both agree.
      const line = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1];
      if (line === undefined) return null;
      const gitDir = resolve(dir, line.trim());
      const back = readFileSync(join(gitDir, "gitdir"), "utf8").trim();
      if (real(resolve(gitDir, back)) !== real(dotGit)) return null;
      const common = resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim());
      return basename(common) === ".git" ? dirname(common) : null;
    } catch {
      return null;
    }
  }
}

const existing = (paths: (string | null)[]) =>
  paths.flatMap((p) => {
    const found = p === null ? null : real(p);
    return found === null ? [] : [found];
  });

const temporaryFolders = () => existing([tmpdir(), "/tmp"]);

function isKeyFile(ctx: Ctx, stat: Stats): boolean {
  return keyFiles(ctx.env, ctx.cwd).some((path) => isSameFile(path, stat));
}

function isSameFile(path: string, stat: Stats): boolean {
  try {
    const other = statSync(path);
    return other.ino === stat.ino && other.dev === stat.dev;
  } catch {
    return false;
  }
}

const isDotEnv = (name: string) => name === ".env" || name.startsWith(".env.");

/** The text of a file, for a write to Linear. */
export function readInput(ctx: Ctx, path: string): string {
  return readInputFile(ctx, path).text;
}

/** The same, with the real path of the very file that was checked and read. */
export function readInputFile(ctx: Ctx, path: string): { text: string; file: string } {
  const refuse = (why: string) => new Refusal(`${why}: ${path}`);
  const full = resolve(ctx.cwd, path);
  const target = real(full);
  if (target === null) throw refuse("no such file");
  const allowed = existing([
    ctx.root,
    mainCheckout(ctx.root),
    ...(ctx.env.DEVFLOW_FILE_ROOTS ?? "").split(":").filter((p) => p.startsWith(sep)),
  ]).concat(temporaryFolders());
  if (!allowed.some((base) => isInside(base, target))) {
    throw refuse("outside the project and the temporary folders");
  }
  for (const name of [fold(basename(full)), fold(basename(target))]) {
    if (isDotEnv(name) && name !== ".env.example") throw refuse("an .env file is never read");
  }
  if (fold(target).split(sep).includes(".git")) throw refuse("inside a .git folder");

  const max = ctx.config.limits.fileBytes;
  const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytes: Buffer;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw refuse("not a regular file");
    const now = real(full);
    const named = now === target ? statSync(target) : null;
    if (named === null || named.ino !== stat.ino || named.dev !== stat.dev) {
      throw refuse("the file changed while it was read");
    }
    if (isKeyFile(ctx, stat)) throw refuse("this is the key file");
    const buffer = Buffer.alloc(max + 1);
    let length = 0;
    while (length < buffer.length) {
      const n = readSync(fd, buffer, length, buffer.length - length, null);
      if (n === 0) break;
      length += n;
    }
    if (length > max) throw refuse(`over ${max} bytes`);
    bytes = buffer.subarray(0, length);
  } finally {
    closeSync(fd);
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw refuse("not UTF-8 text");
  }
  if (text.trim() === "") throw refuse("the file is empty");
  if (holdsKey(text, knownKeys(ctx.env, ctx.cwd))) {
    throw refuse("the text holds a Linear key");
  }
  return { text, file: target };
}

/** Linear's text as it goes into a file: with a line end, so that a line added after it stands alone. */
export const toFileText = (text: string): string =>
  text === "" || text.endsWith("\n") ? text : `${text}\n`;

/** The text of a file that replaces `live`: without the one line end that `toFileText` added. */
export const fromFileText = (text: string, live: string | null): string =>
  live && !live.endsWith("\n") && text.endsWith("\n") ? text.slice(0, -1) : text;

/** Text on its way to a file, without the key. */
const withoutKeys = (ctx: Ctx, text: string) => redact(text, knownKeys(ctx.env, ctx.cwd));

/**
 * Write text a caller asked for to a new file of the name the caller gave. Returns the file's
 * real path.
 */
export function writeOutput(ctx: Ctx, path: string, text: string): string {
  const refuse = (why: string) => new Refusal(`${why}: ${path}`);
  const full = resolve(ctx.cwd, path);
  const folder = real(dirname(full));
  if (folder === null) throw refuse("no such folder");
  const target = join(folder, basename(full));
  // The most specific folder that holds it: the project may itself lie in a temporary one.
  const base = existing([ctx.root])
    .concat(temporaryFolders())
    .filter((b) => isInside(b, target) && b !== target)
    .sort((a, b) => b.length - a.length)[0];
  if (base === undefined) throw refuse("outside the project and the temporary folders");
  const name = fold(basename(target));
  if (isProtected(base, target) || name === CONFIG_FILE || name.startsWith(".env")) {
    throw refuse("devflow never writes there");
  }
  let stat: Stats | null = null;
  try {
    stat = lstatSync(target);
  } catch {
    // A new file.
  }
  if (stat?.isSymbolicLink()) throw refuse("is a link");
  if (stat && !stat.isFile()) throw refuse("not a regular file");
  if (stat && isKeyFile(ctx, stat)) throw refuse("this is the key file");
  // Whatever it is called, a file that is the settings file is not written.
  if (stat && isSameFile(join(folder, CONFIG_FILE), stat))
    throw refuse("devflow never writes there");
  // One step that fails when the name is taken: of two commands at once, one is refused.
  try {
    writeNew(target, withoutKeys(ctx, text), 0o644);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    throw refuse("the file is there already; give a new name");
  }
  return realpathSync.native(target);
}

/** Keep a long text in a file under folders.out. Returns the file's path. */
export function writeText(ctx: Ctx, slug: string, text: string): string {
  const root = realpathSync.native(ctx.root);
  const folder = realTarget(join(root, ctx.config.folders.out));
  if (folder === null || !isInside(root, folder)) {
    throw new Refusal("folders.out leads outside the project");
  }
  // Again now: a link may have been made since the settings were read.
  if (unfitFolder(root, join(root, ctx.config.folders.out))) {
    throw new Refusal(`folders.out must not lie in ${PROTECTED_LIST}`);
  }
  const made = mkdirSync(folder, { recursive: true }) !== undefined;
  if (made) replaceFile(join(folder, ".gitignore"), "*\n", 0o600);
  const safe = slug.replace(/[^A-Za-z0-9-]+/g, "-").slice(0, SLUG_MAX);
  const path = join(folder, `${safe || "text"}.md`);
  replaceFile(path, withoutKeys(ctx, text), 0o600);
  return path;
}
