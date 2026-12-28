// `devflow publish`: says all that keeps a request from its pull request, and only when nothing
// does, has request.sh open or update it. What cannot be read clearly counts as not ready. It can
// never merge.
import { readdirSync, statSync } from "node:fs";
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

function tasks(r: Request, reasons: string[]): void {
  const board = read(r, "board.md", reasons);
  if (board === undefined) return;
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
}

/** The first line that begins with `start`, also when markdown marks stand before it. */
const firstLine = (text: string, start: RegExp) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => start.test(line.replace(/^[\s#>*_`~+-]+/, "")));

function verdict(text: string, name: string, start: RegExp, pass: string, reasons: string[]) {
  const line = firstLine(text, start);
  if (line === pass) return;
  const found = line === undefined ? `has no "${pass}" line` : `says "${clean(line, 60)}"`;
  reasons.push(`${name} ${found}${line === undefined ? "" : `, not "${pass}"`}`);
}

const MERGED = /^(\S+) integrate (\S+) merged\b/;

/** A Verify from before the last task came in says nothing about what would be published. */
function stale(r: Request, reasons: string[]): void {
  const log = read(r, "log", reasons);
  if (typeof log !== "string") return;
  const last = log
    .split(/\r?\n/)
    .flatMap((line) => MERGED.exec(line) ?? [])
    .slice(-3);
  const [, time = "", task = ""] = last;
  if (task === "") return;
  const merged = Date.parse(time);
  if (Number.isNaN(merged)) {
    reasons.push(`log does not say when ${clean(task, 20)} was merged`);
  } else if (statSync(join(r.dir, "verify.md")).mtimeMs < merged) {
    reasons.push(`verify.md is older than the last merged task, ${clean(task, 20)}`);
  }
}

const VERIFY = /^verify\s*:/i;
const VERIFY_FAIL = /^verify\s*:[\s*_`~]*fail/i;

/** The first Verify line that is neither code nor a comment must pass, and no line may fail. */
function verify(r: Request, reasons: string[]): void {
  const text = read(r, "verify.md", reasons);
  if (text === null) reasons.push("verify.md is missing");
  if (typeof text !== "string") return;
  // A comment or a fence that is not closed hides a pass, but never a fail.
  const said = withoutFences(text.replace(/<!--[\s\S]*?(?:-->|$)/g, ""), false)
    .split("\n")
    .filter((line) => !/^(?: {4}|\t)/.test(line))
    .join("\n");
  const before = reasons.length;
  verdict(said, "verify.md", VERIFY, "Verify: pass", reasons);
  const fail = firstLine(withoutFences(text, true).replaceAll("<!--", " "), VERIFY_FAIL);
  if (fail !== undefined && reasons.length === before) {
    reasons.push(`verify.md also says "${clean(fail, 60)}"`);
  }
  stale(r, reasons);
}

/** The result with the highest run number, as a number: r10 is after r9. */
function gate(r: Request, milestone: string, reasons: string[]): void {
  const prefix = `gate-${milestone}-result`;
  const run = new RegExp(`^${prefix}-r([0-9]+)\\.md$`);
  let names: string[];
  try {
    names = readdirSync(r.dir);
  } catch {
    reasons.push("the request folder cannot be listed");
    return;
  }
  const results: { name: string; k: number }[] = [];
  for (const name of names.sort()) {
    if (!name.startsWith(prefix) || !name.endsWith(".md")) continue;
    const k = run.exec(name)?.[1];
    if (k === undefined) reasons.push(`${clean(name, 60)} is not named ${prefix}-r<k>.md`);
    else results.push({ name, k: Number(k) });
  }
  if (results.length === 0) {
    reasons.push(`${prefix}-r<k>.md is missing`);
    return;
  }
  const highest = Math.max(...results.map((result) => result.k));
  // All of them, should two names carry the same number.
  for (const { name, k } of results) {
    if (k !== highest) continue;
    const text = read(r, name, reasons);
    if (text === null) reasons.push(`${name} cannot be read`);
    else if (text !== undefined) {
      verdict(text, name, /^gate\b/i, `Gate ${milestone}: pass`, reasons);
    }
  }
}

function walk(r: Request, reasons: string[]): void {
  const text = read(r, "walk.md", reasons);
  if (typeof text === "string") {
    verdict(text, "walk.md", /^product walk\s*:/i, "Product walk: pass", reasons);
  }
}

/** The text without its fenced blocks. A fence that is not closed hides only when asked not to. */
function withoutFences(text: string, keepUnclosed: boolean): string {
  const out: string[] = [];
  let fence = "";
  let held: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (fence === "") {
      const open = /^\s*(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1];
      if (open === undefined) out.push(line);
      else {
        fence = open;
        held = [line];
      }
      continue;
    }
    held.push(line);
    const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line)?.[1];
    if (close !== undefined && close[0] === fence[0] && close.length >= fence.length) fence = "";
  }
  if (fence !== "" && keepUnclosed) out.push(...held);
  return out.join("\n");
}

/** The text without its fenced blocks and inline code. */
const outsideCode = (text: string) =>
  withoutFences(text, true).replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, " ");

/** The first "<...>" with a space or a bar inside. It may run over a line, not over a blank one. */
const templateSlot = (text: string) =>
  [...text.matchAll(/<(?![\s!])[^<>]*>/g)]
    .map((found) => found[0])
    .find((slot) => /[ |\n]/.test(slot) && !/\n[ \t]*\n/.test(slot));

function body(r: Request, reasons: string[]): void {
  const text = read(r, "pr.md", reasons);
  if (text === undefined) return;
  if (text === null) {
    reasons.push("pr.md is missing");
    return;
  }
  const last = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .findLast((line) => line !== "");
  if (last === undefined) {
    reasons.push("pr.md is empty");
    return;
  }
  if (last !== `Request: ${r.id}`) reasons.push(`the last line of pr.md is not "Request: ${r.id}"`);
  // Also inside code: the whole file goes to GitHub. Only the shape, so no key file is opened.
  if (hasKeyShape(text)) reasons.push("pr.md holds a Linear key or text like one");
  const plain = outsideCode(text);
  const slot = templateSlot(plain);
  if (slot !== undefined) reasons.push(`pr.md still holds template text: ${clean(slot, 60)}`);
  if (plain.includes("<!--")) reasons.push("pr.md still holds an HTML comment");
}

/** Everything that is missing, from local files and git only. */
async function missing(ctx: Ctx, r: Request, milestone: string | undefined): Promise<string[]> {
  const reasons: string[] = [];
  const branch = (await gitRead(ctx, "symbolic-ref", "-q", "HEAD")).out.trim();
  if (branch !== `refs/heads/build/${r.id}`) reasons.push(`build/${r.id} is not checked out`);
  const status = await gitRead(ctx, "status", "--porcelain");
  if (status.code !== 0) throw new Failure(`git status failed: ${clean(status.err.trim(), 120)}`);
  if (status.out.trim() !== "") reasons.push("there is uncommitted work");
  if (!isOpen(r)) reasons.push(`the request is closed: its status is ${r.status}`);
  if (!KINDS.includes(r.kind)) reasons.push("meta has no known kind");
  if (r.kind === "spike") reasons.push("a spike ends with: devflow finish ID --no-pr");
  if (!SIZES.includes(r.size)) reasons.push("meta has no known size");
  else if (r.size === "large") gate(r, milestone as string, reasons);
  else {
    tasks(r, reasons);
    verify(r, reasons);
  }
  walk(r, reasons);
  body(r, reasons);
  return reasons;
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

async function open(ctx: Ctx, r: Request, title: string): Promise<string> {
  const result = await step(ctx, "pr", r.id, "--title", title, "--body-file", join(r.dir, "pr.md"));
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
    const reasons = await missing(ctx, r, asked.milestone);
    const [first] = reasons;
    if (first !== undefined) throw new Refusal(`${r.id} is not ready: ${first}`, reasons);
    noteWaiting(ctx, r);
    if (asked.title === undefined) return ok(ctx, r.id, "is ready to publish");
    await noteShared(ctx, r.id);
    const url = await open(ctx, r, asked.title);
    const moved = r.issue === null ? "" : await review(ctx, r.issue, url);
    ok(ctx, r.id, `pull request ${url}${moved}`);
  },
};
