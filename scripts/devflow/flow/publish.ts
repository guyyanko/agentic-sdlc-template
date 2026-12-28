// `devflow publish`: says all that keeps a request from its pull request, and only when nothing
// does, has request.sh open or update it. What cannot be read clearly counts as not ready. It can
// never merge.
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Command, Ctx } from "../core/context.ts";
import {
  ANSWER_MAX,
  clean,
  Failure,
  hasKeyShape,
  ok,
  Refusal,
  UsageError,
} from "../core/output.ts";
import { linear } from "./linear.ts";
import { outsideCode, readable, templateSlot } from "./markdown.ts";
import { boardRows, isOpen, openItems, type Request, readRequest, readText } from "./request.ts";
import { gitRead, step, stepFailed } from "./run.ts";

/** The pattern of request.sh, which would refuse the title after all the checks. */
export const TITLE = /^(feat|fix|docs|refactor|test|chore|perf|build|ci)(\([a-z0-9./-]+\))?!?: .+/;
const MILESTONE = /^M[0-9]+$/;
const KINDS = ["feat", "bug-fix", "refactor", "security", "infra-deploy", "spike", "chore"];
const SIZES = ["small", "medium", "large"];
const SHARED_LINES = 20;

type Args = { id: string | undefined; title?: string; milestone?: string; check: boolean };

function parse(args: string[]): Args {
  const found: Args = { id: undefined, check: false };
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (!arg.startsWith("-")) {
      if (found.id !== undefined) throw new UsageError("publish takes one request id");
      found.id = arg;
      continue;
    }
    if (seen.has(arg)) throw new UsageError(`${clean(arg, 40)} is there twice`);
    seen.add(arg);
    if (arg === "--check") {
      found.check = true;
    } else if (arg === "--title" || arg === "--milestone") {
      const value = args[++i];
      if (value === undefined) throw new UsageError(`${arg} needs a value`);
      found[arg === "--title" ? "title" : "milestone"] = value;
    } else throw new UsageError(`publish does not know ${clean(arg, 40)}`);
  }
  if (found.check && found.title !== undefined) {
    throw new UsageError("--check takes no --title");
  }
  if (!found.check && found.title === undefined) throw new UsageError("publish needs --title");
  if (found.title !== undefined && (!TITLE.test(found.title) || /[\r\n]/.test(found.title))) {
    throw new UsageError('the title is one line like "feat(scope): what changed"');
  }
  // Not quoted: it would go to a public pull request.
  if (found.title !== undefined && hasKeyShape(found.title)) {
    throw new UsageError("the title holds a Linear key or text like one");
  }
  if (found.milestone !== undefined && !MILESTONE.test(found.milestone)) {
    throw new UsageError("--milestone is M and digits, such as M1");
  }
  return found;
}

/** A file that is there and cannot be read is a reason, not a crash. */
function read(r: Request, name: string, reasons: string[]): string | null | undefined {
  try {
    return readText(join(r.dir, name));
  } catch {
    reasons.push(`${name} cannot be read`);
    return undefined;
  }
}

const REPLACED_STATUS = /^\W*replaced\b/i;
// A mark, not the word in a sentence: "replaced: ...", "... (replaced ...)", "... replaced by T7".
const REPLACED_TITLE = /(?:^\W*|[([]\s*)replaced\b|\breplaced by (?:WP-\d+-)?T\d+\b/i;
const TASK_LINE = /^\s*\|?\s*[*_~`]*((?:WP-\d+-)?T\d+)[*_~`]*\s*\|/;

const BRIEF = /^((?:WP-\d+-)?T\d+)\.md$/;
const bare = (task: string) => task.replace(/[*_~`]/g, "");

/** A task with a brief and no row would be forgotten without a word. */
function briefs(r: Request, rows: string[], reasons: string[]): void {
  let names: string[];
  try {
    names = readdirSync(join(r.dir, "tasks"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") reasons.push("tasks/ cannot be read");
    return;
  }
  for (const name of names.sort()) {
    const task = BRIEF.exec(name)?.[1];
    if (task !== undefined && !rows.includes(task)) {
      reasons.push(`tasks/${name} has no row for ${task} in board.md`);
    }
  }
}

/** Returns the ids of the tasks that are marked merged. */
function tasks(r: Request, reasons: string[]): string[] {
  const board = read(r, "board.md", reasons);
  if (board === undefined) return [];
  const rows = boardRows(r);
  const counted = rows.filter(
    (row) => !REPLACED_STATUS.test(row.status) && !REPLACED_TITLE.test(row.title),
  );
  for (const row of counted) {
    if (row.status !== "merged") {
      const task = row.task || "a row without a task id";
      reasons.push(`task ${task} is ${row.status || "without a status"}, not merged`);
    }
  }
  if (counted.length === 0) reasons.push("board.md has no task");
  // The table ends at its first line without a pipe in front; a task row after that is not lost.
  briefs(
    r,
    rows.map((row) => bare(row.task)),
    reasons,
  );
  const inTable = rows.map((row) => bare(row.task));
  for (const line of (board ?? "").split(/\r?\n/)) {
    const task = TASK_LINE.exec(line)?.[1];
    if (task === undefined) continue;
    const at = inTable.indexOf(task);
    if (at >= 0) inTable.splice(at, 1);
    else reasons.push(`board.md has a row for ${task} outside its task table`);
  }
  return counted.filter((row) => row.status === "merged").map((row) => bare(row.task));
}

/** The markdown marks that may stand before the words of a result line. */
const LEAD = /^[\s#>*_`~+-]+/;

/** The first line that begins with `start`, also when markdown marks stand before it. */
const firstLine = (text: string, start: RegExp) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => start.test(line.replace(LEAD, "")));

/** Also what may stand before a line of a list: "1.", "(2)", "a)" or a checkbox. */
const LISTED = /^(?:[\s#>*_`~+-]|\[[ x]?\]|\(?\d+[.)]|\(?[a-z][.)](?=\s))+/i;

/** A cell that is a result, not a word that only begins like one. */
const BAD_CELL = /^[\s*_`~]*(?:fail(?:ed)?|blocked|request[\s_-]*changes)(?![a-z])/i;

/**
 * The first line that holds a bad result, as it is: at its start, in a table cell, or with the
 * label in one cell and the result in the next.
 */
const badLine = (text: string, bad: RegExp) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => {
      const cells = line.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(LISTED, ""));
      return cells.some((cell, i) => {
        const next = cells[i + 1] ?? "";
        const pair = `${cell.replace(/[\s*_`~:]+$/, "")}: ${next}`;
        return bad.test(cell) || (BAD_CELL.test(next) && bad.test(pair));
      });
    });

/** `start` begins the lines that count, `pass` says if one passes, `bad` finds one that must not be. */
type Rule = { start: RegExp; pass: (line: string) => boolean; wanted: string; bad: RegExp };

/** The first such line that is neither code nor a comment must pass, and no line at all be bad. */
function result(text: string, name: string, rule: Rule, reasons: string[]): void {
  const line = firstLine(readable(text), rule.start);
  if (line === undefined) reasons.push(`${name} has no "${rule.wanted}" line`);
  else if (!rule.pass(line)) {
    reasons.push(`${name} says "${clean(line, 60)}", not "${rule.wanted}"`);
  } else {
    // Also in a comment or in code: nothing hides a fail. The second copy, without the comments,
    // shows a fail that stands behind one on its line.
    const shown = text.replace(/<!--[\s\S]*?-->/g, "");
    const bad = badLine(`${text.replaceAll("<!--", " ")}\n${shown}`, rule.bad);
    if (bad !== undefined) reasons.push(`${name} also says "${clean(bad, 60)}"`);
  }
}

/** A line such as "Verify: pass". `label` is what stands before the colon. */
const passLine = (label: string, wanted: string): Rule => ({
  start: new RegExp(`^${label}\\s*:`, "i"),
  pass: (line) => line === wanted,
  wanted,
  bad: new RegExp(`^${label}[\\s*_\`~]*:[\\s*_\`~]*(?:fail|blocked)`, "i"),
});

const REVIEWED: Rule = {
  start: /^verdict[\s*_`~]*:/i,
  // "approve" alone: the end of the line or a full stop, then any words.
  pass: (line) =>
    /^verdict[\s*_`~]*:[\s*_`~]*approve[*_`~]*(?:$|\.(?![^\s*_`~]))/i.test(line.replace(LEAD, "")),
  wanted: "Verdict: approve",
  bad: /^verdict[\s*_`~]*:[\s*_`~]*(?:request[\s_-]*changes|blocked)/i,
};

const MERGED = /^(\S+) integrate (\S+) merged\b/;
const NEXT = /^(\S+) next: /;

/** The text of `log`, or nothing when it is not there or cannot be read. */
type Log = string | null | undefined;

/**
 * A result from before the last task came in, or from before `request.sh next` began this
 * milestone, says nothing about what would be published.
 */
function stale(r: Request, log: Log, names: string[], reasons: string[]): void {
  if (typeof log !== "string" || names.length === 0) return;
  const lines = log.split(/\r?\n/);
  const last = (pattern: RegExp) =>
    lines.map((line) => pattern.exec(line)).findLast((found) => found !== null);
  const merged = last(MERGED);
  const next = last(NEXT);
  const task = clean(merged?.[2] ?? "", 20);
  const since = [
    {
      found: merged,
      older: `is older than the last merged task, ${task}`,
      unread: `log does not say when ${task} was merged`,
    },
    {
      found: next,
      older: "is older than the start of this milestone",
      unread: "log does not say when this milestone started",
    },
  ];
  for (const { found, older, unread } of since) {
    if (!found) continue;
    const time = Date.parse(found[1] as string);
    if (Number.isNaN(time)) reasons.push(unread);
    else {
      for (const name of names) {
        if (statSync(join(r.dir, name)).mtimeMs < time) reasons.push(`${name} ${older}`);
      }
    }
  }
}

/** A result that counts, whose "Commit:" line is still to be checked. */
type Checked = { name: string; text: string };

function verify(r: Request, log: Log, reasons: string[]): Checked[] {
  const text = read(r, "verify.md", reasons);
  if (text === null) reasons.push("verify.md is missing");
  if (typeof text !== "string") return [];
  result(text, "verify.md", passLine("verify", "Verify: pass"), reasons);
  stale(r, log, ["verify.md"], reasons);
  return [{ name: "verify.md", text }];
}

/** The result with the highest run number, as a number: r10 is after r9. */
function gate(r: Request, milestone: string, log: Log, reasons: string[]): Checked[] {
  const prefix = `gate-${milestone}-result`;
  const run = new RegExp(`^${prefix}-r([0-9]+)\\.md$`);
  let names: string[];
  try {
    names = readdirSync(r.dir);
  } catch {
    reasons.push("the request folder cannot be listed");
    return [];
  }
  const results: { name: string; k: number }[] = [];
  for (const name of names.sort()) {
    // Capitals too: "Gate-M1-result-r2.md" may not be passed over.
    const lower = name.toLowerCase();
    if (!lower.startsWith(prefix.toLowerCase()) || !lower.endsWith(".md")) continue;
    const k = run.exec(name)?.[1];
    if (k === undefined) reasons.push(`${clean(name, 60)} is not named ${prefix}-r<k>.md`);
    else results.push({ name, k: Number(k) });
  }
  if (results.length === 0) {
    reasons.push(`${prefix}-r<k>.md is missing`);
    return [];
  }
  const highest = Math.max(...results.map((found) => found.k));
  // Any milestone's line: a fail of another one in this file is no pass.
  const rule = passLine("gate\\s+m[0-9]+", `Gate ${milestone}: pass`);
  const counted: Checked[] = [];
  // All of them, should two names carry the same number.
  for (const { name, k } of results) {
    if (k !== highest) continue;
    const text = read(r, name, reasons);
    if (text === null) reasons.push(`${name} cannot be read`);
    else if (text !== undefined) {
      result(text, name, rule, reasons);
      counted.push({ name, text });
    }
  }
  stale(
    r,
    log,
    counted.map((found) => found.name),
    reasons,
  );
  return counted;
}

function walk(r: Request, reasons: string[]): void {
  const text = read(r, "walk.md", reasons);
  if (typeof text === "string") {
    result(text, "walk.md", passLine("product walk", "Product walk: pass"), reasons);
  }
}

const REVIEW = /^request-([a-z][a-z0-9-]*)-r([0-9]+)\.md$/;

/** The whole-request reviews a kind cannot do without: one of these names. */
const NEEDED: Record<string, string[]> = {
  security: ["security"],
  "infra-deploy": ["infra", "infra-deploy"],
};

/**
 * The newest whole-request review of each sort must approve and be newer than the work. Task
 * reviews are not looked at.
 */
function reviews(r: Request, log: Log, reasons: string[]): void {
  let names: string[] = [];
  try {
    names = readdirSync(join(r.dir, "reviews"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      reasons.push("reviews/ cannot be read");
      return;
    }
  }
  const found: { name: string; kind: string; k: number }[] = [];
  for (const name of names.sort()) {
    if (!/^request-.*\.md$/i.test(name)) continue;
    const [, kind, k] = REVIEW.exec(name) ?? [];
    if (kind === undefined) {
      reasons.push(`reviews/${clean(name, 60)} is not named request-<kind>-r<k>.md`);
    } else found.push({ name: `reviews/${name}`, kind, k: Number(k) });
  }
  const needed = NEEDED[r.kind];
  if (needed !== undefined && !found.some((review) => needed.includes(review.kind))) {
    reasons.push(`reviews/request-${needed[0]}-r<k>.md is missing`);
  }
  const newest: string[] = [];
  const unsaid = new Set(reasons);
  for (const { name, kind, k } of found) {
    // All of the highest number, should two names carry it.
    if (found.some((other) => other.kind === kind && other.k > k)) continue;
    const text = read(r, name, reasons);
    if (text === null) reasons.push(`${name} cannot be read`);
    else if (text !== undefined) {
      result(text, name, REVIEWED, reasons);
      newest.push(name);
    }
  }
  // What is wrong with `log` itself was said already, for the result.
  const late: string[] = [];
  stale(r, log, newest, late);
  reasons.push(...late.filter((reason) => !unsaid.has(reason)));
}

/** The branch a pull request goes into, as this computer last saw it. */
async function baseRef(ctx: Ctx): Promise<string> {
  const origin = await gitRead(ctx, "remote get-url", "origin");
  return origin.code === 0 ? "refs/remotes/origin/main" : "refs/heads/main";
}

const shortName = (ref: string) => ref.replace(/^refs\/(?:heads|remotes)\//, "");

/** Git is asked, not `log`: a request taken over from another computer has no such lines there. */
async function onBranch(
  ctx: Ctx,
  r: Request,
  tip: string,
  merged: string[],
  reasons: string[],
): Promise<void> {
  if (merged.length === 0) return;
  const base = await baseRef(ctx);
  const range = `${base}..${tip}`;
  const list = await gitRead(ctx, "rev-list", "--format=%s", range);
  if (list.code !== 0) {
    reasons.push(`git cannot list the commits of build/${r.id} beyond ${shortName(base)}`);
    return;
  }
  const subjects = list.out.split("\n").filter((line) => !/^commit [0-9a-f]{40,64}$/.test(line));
  for (const task of merged) {
    if (subjects.some((subject) => subject.endsWith(`[${task}]`))) continue;
    const named = clean(task, 20);
    reasons.push(
      `task ${named} is merged in board.md, but no commit on build/${r.id} ends in [${named}]`,
    );
  }
}

const COMMIT_START = /^commit[\s*_`~]*:/i;
const COMMIT_LINE = /^Commit: ([0-9a-fA-F]{40})$/;
const WANTED_COMMIT = '"Commit: <40 hex digits>"';
const short = (sha: string) => sha.slice(0, 12);

/** The commit a result names, or null with the reason why there is none. */
function namedCommit({ name, text }: Checked, reasons: string[]): string | null {
  const line = firstLine(readable(text), COMMIT_START);
  if (line === undefined) {
    reasons.push(`${name} has no ${WANTED_COMMIT} line`);
    return null;
  }
  const sha = COMMIT_LINE.exec(line)?.[1];
  if (sha === undefined) reasons.push(`${name} says "${clean(line, 60)}", not ${WANTED_COMMIT}`);
  return sha?.toLowerCase() ?? null;
}

/** The one file that request.sh rebuilds in a merge of main. */
const LOCKFILE = "pnpm-lock.yaml";
const CONFLICTED = /^[0-7]{6} [0-9a-f]+ [123]\t(.*)$/;

/**
 * Whether the merge holds what git itself makes of its two parents. Only the lockfile may differ,
 * or be in conflict. Null when it holds more, or when git cannot say.
 */
async function cleanMerge(ctx: Ctx, merge: string, first: string, second: string) {
  const made = await gitRead(ctx, "merge-tree", "--write-tree", first, second);
  // 1 is a conflict: then git names the files, up to the first empty line.
  if (made.code !== 0 && made.code !== 1) return null;
  const [tree = "", ...rest] = made.out.split("\n");
  if (!/^[0-9a-f]{40}$/.test(tree)) return null;
  if (made.code === 1) {
    const files = rest.slice(0, rest.indexOf("")).map((line) => CONFLICTED.exec(line)?.[1]);
    if (files.length === 0 || files.some((file) => file !== LOCKFILE)) return null;
  }
  const real = await gitRead(ctx, "rev-parse", "-q", "--verify", `${merge}^{tree}`);
  if (real.code !== 0) return null;
  if (real.out.trim() === tree) return { lockfile: false };
  const differs = await gitRead(
    ctx,
    "diff-tree",
    "-r",
    "--name-only",
    "--no-renames",
    "--ignore-submodules=none",
    tree,
    real.out.trim(),
  );
  const files = differs.out.split("\n").filter((line) => line !== "");
  // Trees that differ and no name means that git did not say what differs.
  const only = files.length > 0 && files.every((file) => file === LOCKFILE);
  return differs.code === 0 && only ? { lockfile: true } : null;
}

/** What came in after the checked commit: nothing, or merges of main. */
type Since = { merged: boolean; lockfile: boolean };

/**
 * The commit that was checked must be `head`, or `head` must follow from it by clean merges of main
 * only, which request.sh makes itself.
 */
async function sinceChecked(
  ctx: Ctx,
  found: Checked,
  head: string,
  base: string,
  reasons: string[],
): Promise<Since> {
  const since: Since = { merged: false, lockfile: false };
  const sha = namedCommit(found, reasons);
  if (sha === null) return since;
  const { name } = found;
  const refuse = (why: string) => {
    reasons.push(why);
    return since;
  };
  const known = await gitRead(ctx, "rev-parse", "-q", "--verify", `${sha}^{commit}`);
  if (known.code !== 0) return refuse(`${name} checked ${short(sha)}, which git does not know`);
  if (head === sha) return since;
  const notInHead = `${name} checked ${short(sha)}, which is not in HEAD`;
  /** Whether git says that `to` holds nothing that `from` lacks. */
  const nothing = async (from: string, to: string) => {
    const list = await gitRead(ctx, "rev-list", "--max-count=1", `${from}..${to}`);
    return list.code === 0 && list.out === "";
  };
  if (!(await nothing(head, sha))) return refuse(notInHead);
  const list = await gitRead(ctx, "rev-list", "--first-parent", "--parents", `${sha}..${head}`);
  if (list.code !== 0) return refuse(notInHead);
  const parents = new Map(
    list.out.split("\n").map((line) => {
      const [commit = "", ...rest] = line.split(" ");
      return [commit, rest] as const;
    }),
  );
  // Down the first parents, from HEAD to the checked commit.
  for (let at = head; at !== sha; ) {
    const [first, second, ...more] = parents.get(at) ?? [];
    if (first === undefined) return refuse(notInHead);
    if (second === undefined) {
      return refuse(`commit ${short(at)} was made after ${name} checked ${short(sha)}`);
    }
    const clean =
      more.length === 0 && (await nothing(base, second))
        ? await cleanMerge(ctx, at, first, second)
        : null;
    if (clean === null) {
      const merge = `merge ${short(at)} after ${name} checked ${short(sha)}`;
      return refuse(`${merge} holds more than a clean merge of main: run Verify again`);
    }
    since.merged = true;
    since.lockfile ||= clean.lockfile;
    at = first;
  }
  return since;
}

/** Returns the text that was checked: it, and not the file, is what GitHub gets. */
function body(r: Request, reasons: string[]): string {
  const text = read(r, "pr.md", reasons);
  if (text === undefined) return "";
  if (text === null) {
    reasons.push("pr.md is missing");
    return "";
  }
  const last = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .findLast((line) => line !== "");
  if (last === undefined) {
    reasons.push("pr.md is empty");
    return text;
  }
  if (last !== `Request: ${r.id}`) reasons.push(`the last line of pr.md is not "Request: ${r.id}"`);
  // Also inside code: the whole file goes to GitHub. Only the shape, so no key file is opened.
  if (hasKeyShape(text)) reasons.push("pr.md holds a Linear key or text like one");
  const plain = outsideCode(text);
  const slot = templateSlot(plain);
  if (slot !== undefined) reasons.push(`pr.md still holds template text: ${clean(slot, 60)}`);
  if (plain.includes("<!--")) reasons.push("pr.md still holds an HTML comment");
  return text;
}

/** Everything that is missing, from local files and git only, and the text of pr.md. */
async function missing(ctx: Ctx, r: Request, milestone: string | undefined) {
  const reasons: string[] = [];
  const branch = (await gitRead(ctx, "symbolic-ref", "-q", "HEAD")).out.trim();
  const checkedOut = branch === `refs/heads/build/${r.id}`;
  if (!checkedOut) reasons.push(`build/${r.id} is not checked out`);
  // Read once: every check looks at this commit, and request.sh gets this one to publish.
  const head = checkedOut
    ? (await gitRead(ctx, "rev-parse", "-q", "--verify", "HEAD")).out.trim()
    : "";
  if (checkedOut && head === "") throw new Failure("git cannot read HEAD");
  const tip = checkedOut ? head : `refs/heads/build/${r.id}`;
  const status = await gitRead(ctx, "status", "--porcelain");
  if (status.code !== 0) throw new Failure(`git status failed: ${clean(status.err.trim(), 120)}`);
  if (status.out.trim() !== "") reasons.push("there is uncommitted work");
  if (!isOpen(r)) reasons.push(`the request is closed: its status is ${r.status}`);
  if (!KINDS.includes(r.kind)) reasons.push("meta has no known kind");
  if (r.kind === "spike") reasons.push("a spike ends with: devflow finish ID --no-pr");
  const log = read(r, "log", reasons);
  if (log === null) reasons.push("log is missing");
  let checked: Checked[] = [];
  if (!SIZES.includes(r.size)) reasons.push("meta has no known size");
  else if (r.size === "large") checked = gate(r, milestone as string, log, reasons);
  else {
    await onBranch(ctx, r, tip, tasks(r, reasons), reasons);
    checked = verify(r, log, reasons);
  }
  const since: Since = { merged: false, lockfile: false };
  // With another branch checked out there is no HEAD to compare with, and that is a reason already.
  if (checkedOut && checked.length > 0) {
    const base = await baseRef(ctx);
    for (const found of checked) {
      const one = await sinceChecked(ctx, found, head, base, reasons);
      since.merged ||= one.merged;
      since.lockfile ||= one.lockfile;
    }
  }
  walk(r, reasons);
  reviews(r, log, reasons);
  const text = body(r, reasons);
  return { reasons, head, text, since };
}

function noteWaiting(ctx: Ctx, r: Request): void {
  let waiting: number;
  try {
    waiting = openItems(r).length;
  } catch {
    ctx.err("note: needs-user.md cannot be read");
    return;
  }
  if (waiting === 0) return;
  ctx.err(`note: ${waiting} ${waiting === 1 ? "thing waits" : "things wait"} in needs-user.md`);
}

/** Which files another open request changes too. It never stops the pull request. */
async function noteShared(ctx: Ctx, id: string): Promise<void> {
  const note = (text: string) => ctx.err(clean(`note: ${text}`, 160));
  try {
    const result = await step(ctx, "overlap", id);
    if (!result.ok) {
      note(`overlap not checked (${`${result.word} ${result.rest}`.trim() || "it failed"})`);
      return;
    }
    let branch = "";
    const shared: string[] = [];
    for (const line of result.lines) {
      branch = /^BRANCH (\S+)/.exec(line)?.[1] ?? branch;
      const file = /^ *SHARED (.*)$/.exec(line)?.[1];
      if (file !== undefined) shared.push(`SHARED ${file} (${branch || "another branch"})`);
    }
    for (const line of shared.slice(0, SHARED_LINES)) note(line);
    if (shared.length > SHARED_LINES) note(`... and ${shared.length - SHARED_LINES} more SHARED`);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    note(`overlap not checked (${error.message})`);
  }
}

/**
 * request.sh checks for minutes before gh reads the file, so it gets a copy of the checked text,
 * in a new folder that only this user can enter.
 */
async function pullRequest(ctx: Ctx, id: string, title: string, text: string, head: string) {
  const dir = mkdtempSync(join(tmpdir(), "devflow-pr-"));
  try {
    const file = join(dir, "pr.md");
    writeFileSync(file, text, { mode: 0o600, flag: "wx" });
    return await step(ctx, "pr", id, "--title", title, "--body-file", file, "--commit", head);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function open(
  ctx: Ctx,
  r: Request,
  title: string,
  text: string,
  head: string,
): Promise<string> {
  const result = await pullRequest(ctx, r.id, title, text, head);
  if (!result.ok) {
    if (result.word === "NO_REMOTE") {
      throw new Failure(
        `there is no remote, so there is no pull request; the branch build/${r.id} is only on this computer`,
      );
    }
    throw stepFailed(result);
  }
  const url = result.rest.trim();
  if (result.word !== "PR_OPEN" || url === "") {
    const said = `${result.word} ${result.rest}`.trim() || "no result";
    throw new Failure(`request.sh pr did not say that a pull request is open (${clean(said, 80)})`);
  }
  return url;
}

/** Moves the issue to In Review, and returns what the answer says about it. */
async function review(ctx: Ctx, issue: string, url: string): Promise<string> {
  if (!ctx.hasConfig) {
    ctx.err(clean(`note: no devflow.config.json here, so ${issue} was not moved`, 160));
    return "";
  }
  const said = await linear(ctx, ["set", issue, "state=inReview", "from=inProgress"]);
  if (said.line.startsWith("OK ")) return `; ${issue} is ${ctx.config.linear.states.inReview}`;
  // A person or Linear itself moved it, and that stands.
  if (said.line.startsWith("REFUSED ")) {
    ctx.err(`note: ${said.line}`);
    return "";
  }
  const why = said.line.replace(/^FAILED /, "");
  ctx.err(`note: ${said.line}`);
  const start = `the pull request is open (${url}), but ${clean(issue, 40)} was not moved: `;
  const end = "; run the same command again";
  // The reason is what gets cut, never the advice after it.
  const room = ANSWER_MAX - "FAILED ".length - start.length - end.length;
  throw new Failure(`${start}${clean(why, Math.max(room, 20))}${end}`);
}

export const command: Command = {
  needsConfig: "optional",
  live: false,
  usage: `  devflow publish ID --title T  check that it is ready, then open the pull request
  T is "type(scope): title"; the text of the pull request is pr.md of the request folder
  devflow publish ID --check    only the checks, from local files and git
  --milestone M<n>              needed for a large request: its gate is what is checked`,
  async run(ctx, args) {
    const asked = parse(args);
    const r = readRequest(ctx, asked.id);
    if (r.size === "large" && asked.milestone === undefined) {
      throw new UsageError("a large request needs --milestone M<n>");
    }
    if ((r.size === "small" || r.size === "medium") && asked.milestone !== undefined) {
      throw new UsageError("--milestone is for a large request");
    }
    const { reasons, head, text, since } = await missing(ctx, r, asked.milestone);
    const [first] = reasons;
    if (first !== undefined) throw new Refusal(`${r.id} is not ready: ${first}`, reasons);
    if (since.merged) {
      const also = since.lockfile ? `; ${LOCKFILE} differs from a plain merge` : "";
      ctx.err(`note: main was merged in after Verify and only the check ran on it${also}`);
    }
    noteWaiting(ctx, r);
    if (asked.title === undefined) return ok(ctx, r.id, "is ready to publish");
    await noteShared(ctx, r.id);
    const url = await open(ctx, r, asked.title, text, head);
    const moved = r.issue === null ? "" : await review(ctx, r.issue, url);
    ok(ctx, r.id, `pull request ${url}${moved}`);
  },
};
