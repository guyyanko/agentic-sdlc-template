// The files of a request that may be opened: what was asked for by name, the newest review and a
// task's report. All of it was written by agents, so a name or a link may point anywhere. A path is
// checked before it is opened, and what was opened is checked again.
import {
  closeSync,
  constants,
  type Dirent,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  type Stats,
  statSync,
} from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { fold } from "../core/config.ts";
import type { Ctx } from "../core/context.ts";
import { keyFiles } from "../core/key.ts";
import { clean, Failure, printData, Refusal } from "../core/output.ts";
import { boardRows, type Request, readRequest } from "./request.ts";
import { gitRead } from "./run.ts";

export const MAX_FILE_BYTES = 1_000_000;
export const SAFE_BRANCH = /^[A-Za-z0-9._/-]+$/;
/**
 * A developer's own branch: never main or a request branch, never something git reads otherwise.
 * Capitals do not matter: some disks open `Main` as `main`.
 */
export const isTaskBranch = (name: string) =>
  name !== "" &&
  fold(name) !== "main" &&
  !fold(name).startsWith("build/") &&
  !name.startsWith("-") &&
  // `a~1` and the like name a commit, not a branch.
  !/[\s~^:]|@\{/.test(name);

const NAMES = 20;
const BLOCK_LINES = 80;
const BLOCK_CHARS = 4000;
export const CUT_AT = `cut at ${BLOCK_LINES} lines and ${BLOCK_CHARS} characters`;

export type Review = { path: string; round: number };

/**
 * Text of a request's files as data. Every line is indented by two spaces, so that none can look
 * like the end of the block or like an answer. At most 80 lines and 4000 characters inside.
 */
export function dataBlock(label: string, text: string[]): { lines: string[]; cut: boolean } {
  const inside: string[] = [];
  let cut = false;
  // Each line takes its own length and the line feed before it.
  let room = BLOCK_CHARS + 1;
  for (const one of text) {
    const line = `  ${one}`;
    const size = Array.from(line).length + 1;
    cut = inside.length === BLOCK_LINES || size > room;
    if (cut) {
      if (inside.length < BLOCK_LINES && room > 1) {
        inside.push(
          Array.from(line)
            .slice(0, room - 1)
            .join(""),
        );
      }
      break;
    }
    inside.push(line);
    room -= size;
  }
  const lines: string[] = [];
  printData((line) => lines.push(line), "written by an agent", label, inside);
  return { lines, cut };
}

const refuse = (why: string, what: string) => new Refusal(`${why}: ${clean(what, 120)}`);

/** Null when there is nothing there; a link counts as there. */
function entry(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

function real(path: string, what: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    throw refuse("no such file", what);
  }
}

/** Whether a name a caller gave may be part of a path. */
export function checkName(name: string): void {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point
  if (/[\x00-\x1f\x7f\\]/.test(name)) throw refuse("not a file name", name);
  if (name.startsWith("/") || name.startsWith("~")) {
    throw refuse("a name must not start with / or ~", name);
  }
  if (name.includes("..")) throw refuse("a name must not hold ..", name);
}

/** A dot file, or a file of settings with secrets. */
export const isHidden = (part: string) => part.startsWith(".") || fold(part).endsWith(".env");

function regular(stat: Stats, what: string): void {
  if (!stat.isFile()) throw refuse("not a regular file", what);
  // A second name of the same file may be a key, an .env or anything outside the folder.
  if (stat.nlink > 1) throw refuse("the file has a second hard link", what);
  if (stat.size > MAX_FILE_BYTES) throw refuse(`over ${MAX_FILE_BYTES} bytes`, what);
}

/** The folder of a request, or of its copy in a worktree, with no link below `top`. */
function folderBelow(top: string, parts: string[], what: string): string {
  const expected = join(real(top, what), ...parts);
  if (real(expected, what) !== expected) throw refuse("leaves its folder through a link", what);
  return expected;
}

const requestBase = (r: Request) => folderBelow(dirname(r.dir), [r.id], r.id);

/**
 * The real path of a regular file below `base`, a real path itself, that is reached through no
 * link: a link could lead to a name or a text that was not asked for. Nothing is opened.
 */
function within(base: string, path: string, what: string): string {
  let at = base;
  for (const part of relative(base, path).split(sep)) {
    at = join(at, part);
    if (entry(at)?.isSymbolicLink()) {
      throw refuse("a link is not followed in a request folder", what);
    }
  }
  const target = real(path, what);
  regular(statSync(target), what);
  return target;
}

const isKey = (ctx: Ctx, stat: Stats) =>
  keyFiles(ctx.env, ctx.cwd).some((path) => {
    try {
      const key = statSync(path);
      return key.ino === stat.ino && key.dev === stat.dev;
    } catch {
      return false;
    }
  });

/** The text of a file that was checked; `path` is its real path. */
export function readChecked(ctx: Ctx, path: string, what: string): string {
  const before = statSync(path);
  regular(before, what);
  // Looked at by its number, so that the key file is never opened.
  if (isKey(ctx, before)) throw refuse("this is the key file", what);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytes: Buffer;
  try {
    const opened = fstatSync(fd);
    // The file or a folder above it may have been swapped since it was checked.
    if (opened.ino !== before.ino || opened.dev !== before.dev || real(path, what) !== path) {
      throw refuse("the file changed while it was read", what);
    }
    regular(opened, what);
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const n = readSync(fd, buffer, length, buffer.length - length, null);
      if (n === 0) break;
      length += n;
    }
    if (length > MAX_FILE_BYTES) throw refuse(`over ${MAX_FILE_BYTES} bytes`, what);
    bytes = buffer.subarray(0, length);
  } finally {
    closeSync(fd);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw refuse("not UTF-8 text", what);
  }
}

/** `readRequest`, after making sure that the two files it opens lead nowhere else. */
export function openRequest(ctx: Ctx, id: string): Request {
  const dir = join(ctx.root, ".build", "requests", id);
  // A bad id is refused by readRequest, which opens nothing for it.
  if (/^[0-9]{8}-[a-z0-9-]+$/.test(id)) {
    if (entry(dir)?.isSymbolicLink()) throw refuse("leaves its folder through a link", id);
    for (const name of ["meta", "issue"]) {
      const stat = entry(join(dir, name));
      if (stat !== null) regular(stat, `${id}/${name}`);
    }
  }
  return readRequest(ctx, id);
}

function entries(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
}

/** Some of the files a folder holds, one folder deep, each name on one line. */
export function namesIn(dir: string, wanted: (name: string) => boolean = () => true): string[] {
  const names = entries(dir)
    .filter((e) => !isHidden(e.name))
    .flatMap((e) => {
      if (e.isFile()) return [e.name];
      if (!e.isDirectory()) return [];
      return entries(join(dir, e.name))
        .filter((f) => f.isFile() && !isHidden(f.name))
        .map((f) => `${e.name}/${f.name}`);
    })
    .filter(wanted)
    .sort();
  const shown = names.slice(0, NAMES).map((name) => clean(name, 100));
  if (names.length > NAMES) shown.push(`... and ${names.length - NAMES} more`);
  return shown;
}

/** Lines for stderr: the names in a request folder, which agents chose, as data. */
export function requestNames(r: Request): string[] {
  const { lines } = dataBlock(`.build/requests/${r.id}`, namesIn(requestBase(r)));
  return ["the files that are there:", ...lines];
}

/** The checked real path of a file of the request folder, named with or without ".md". */
export function requestFile(r: Request, name: string): string {
  checkName(name);
  const parts = name.split("/");
  if (parts.length > 2 || parts.includes("")) throw refuse("at most one folder deep", name);
  if (parts.some(isHidden)) throw refuse("a dot file or .env", name);
  const base = requestBase(r);
  const candidates = name.endsWith(".md") ? [name] : [`${name}.md`, name];
  const found = candidates.find((candidate) => {
    const stat = entry(join(base, candidate));
    return stat !== null && !stat.isDirectory();
  });
  if (found === undefined) {
    throw new Refusal(`no file ${clean(name, 100)} in ${r.id}`, requestNames(r));
  }
  return within(base, join(base, found), name);
}

/** The review with the highest round: r10 is after r9. `stem` is "T3" or "request-security". */
export function newestReview(r: Request, stem: string): Review | null {
  if (!/^[A-Za-z0-9-]+$/.test(stem)) throw refuse("not a name of a review", stem);
  const name = new RegExp(`^${stem}-r([0-9]+)\\.md$`);
  let newest: Review | null = null;
  for (const e of entries(join(r.dir, "reviews"))) {
    const round = Number(name.exec(e.name)?.[1] ?? Number.NaN);
    if (!(round <= (newest?.round ?? -1)) && !Number.isNaN(round)) {
      newest = { path: join(r.dir, "reviews", e.name), round };
    }
  }
  if (newest === null) return null;
  const base = requestBase(r);
  const path = join(base, "reviews", basename(newest.path));
  return { ...newest, path: within(base, path, `reviews/${stem}`) };
}

/** The folder of the worktree that has the branch checked out; null when there is none there. */
export async function worktreeOf(ctx: Ctx, branch: string): Promise<string | null> {
  const ran = await gitRead(ctx, "worktree list", "--porcelain");
  if (ran.code !== 0) throw new Failure(`git worktree list failed: ${clean(ran.err.trim(), 120)}`);
  for (const block of ran.out.split("\n\n")) {
    const lines = block.split("\n");
    if (lines.includes(`branch refs/heads/${branch}`)) {
      // A path with a line break in it goes on over the lines before HEAD: taken whole, not cut.
      const head = lines.findIndex((line) => line.startsWith("HEAD "));
      if (head < 0 || !lines[0]?.startsWith("worktree ")) return null;
      const path = lines.slice(0, head).join("\n").slice("worktree ".length);
      // Git still lists a folder that was removed by hand.
      return entry(path) !== null ? path : null;
    }
  }
  return null;
}

/**
 * The developer's report: in the worktree that holds the task's branch, where it is until the task
 * is merged, else in the request folder. `branch` is "" when board.md names none.
 */
export async function taskReport(
  ctx: Ctx,
  r: Request,
  task: string,
): Promise<{ path: string; branch: string; worktree: string | null } | null> {
  if (!/^(?:WP-[0-9]+-)?T[0-9]+$/.test(task)) throw refuse("not a task", task);
  if (entry(join(r.dir, "board.md")) !== null) {
    const base = requestBase(r);
    within(base, join(base, "board.md"), `${r.id}/board.md`);
  }
  const rows = boardRows(r).filter((one) => one.task.replace(/[*_~`]/g, "") === task);
  if (rows.length > 1) throw new Refusal(`board.md has ${rows.length} rows for ${task}`);
  const [row] = rows;
  const cell = (row?.branch ?? "").replace(/^`(.*)`$/, "$1");
  const branch = cell === "-" ? "" : cell;
  if (branch !== "" && !SAFE_BRANCH.test(branch)) {
    // The name is not quoted: it is text of a request's file.
    throw new Refusal(
      `the branch name of ${task} in board.md holds characters that are not allowed`,
    );
  }
  const what = `reports/${task}.md`;
  const worktree = branch === "" ? null : await worktreeOf(ctx, branch);
  if (worktree !== null) {
    const parts = [".build", "requests", r.id];
    if (entry(join(worktree, ...parts, what)) !== null) {
      const base = folderBelow(worktree, parts, what);
      return { path: within(base, join(base, what), what), branch, worktree };
    }
  }
  if (entry(join(r.dir, what)) === null) return null;
  const base = requestBase(r);
  return { path: within(base, join(base, what), what), branch, worktree };
}
