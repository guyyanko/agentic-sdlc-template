// `devflow finish`: request.sh closes the request (or prepares the next milestone), then the
// follow-ups go to the backlog and the Linear issue is set to Done. Each step can be run again.
import { appendFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Command, Ctx } from "../core/context.ts";
import { answer, clean, Failure, ok, Refusal, UsageError } from "../core/output.ts";
import { createState } from "../core/state.ts";
import { linear } from "./linear.ts";
import { boardRows, isOpen, type Request, readRequest, readRequests, readText } from "./request.ts";
import { gitRead, type StepResult, step, stepFailed } from "./run.ts";

const ENDINGS = ["--milestone", "--abandon", "--no-pr", "--handover"];
const LEFT_OVER = 20;
/** The lock is held for a moment, so one this old was left by a run that was stopped. */
const LOCK_LEFT_MS = 10 * 60_000;

function parse(args: string[]): { id: string | undefined; ending: string | undefined } {
  const ids = args.filter((a) => !a.startsWith("-"));
  const flags = args.filter((a) => a.startsWith("-"));
  const unknown = flags.find((f) => !ENDINGS.includes(f));
  if (unknown !== undefined) throw new UsageError(`unknown option ${clean(unknown, 40)}`);
  if (flags.length > 1) throw new UsageError("finish takes at most one ending");
  if (ids.length > 1) throw new UsageError("finish takes one request id");
  return { id: ids[0], ending: flags[0] };
}

/**
 * What `request.sh` refuses because work is not in main, in the words of this command: its own
 * advice names its commands, and a long line of it is cut. None of these may lead to --abandon.
 */
function notInMain(id: string, word: string, ending: string | undefined): string | undefined {
  if (word === "pr_not_into_main") {
    return `the pull request of ${id} was merged into another branch than main; nothing was removed. Publish it again to open one into main`;
  }
  if (word === "no_pr_base") {
    return `GitHub did not say which branch the pull request of ${id} was merged into; nothing was removed. Run it again`;
  }
  if (word !== "unmerged_commits") return undefined;
  return ending === "--no-pr"
    ? `--no-pr is for a spike. build/${id} has commits main does not have; nothing was removed. Publish them, finish after that merge`
    : `build/${id} has commits that main does not have; nothing was removed. Publish them, then finish again after that merge`;
}

async function closeStep(ctx: Ctx, id: string, ending: string | undefined): Promise<StepResult> {
  const result =
    ending === "--milestone"
      ? await step(ctx, "next", id)
      : await step(ctx, "close", id, ...(ending === undefined ? [] : [ending]));
  if (result.ok) return result;
  const words = result.word === "REFUSED" ? notInMain(id, result.rest, ending) : undefined;
  if (words !== undefined) throw new Refusal(words);
  const failed = stepFailed(result);
  if (result.word === "REFUSED" && result.rest === "pr_not_merged") {
    throw new Refusal(`the pull request of ${id} is not merged yet`, (failed as Refusal).details);
  }
  throw failed;
}

/** A heading, table row, quote, fence, rule or list marker: it starts something of its own. */
const OWN_BLOCK =
  /^(?:#{1,6}(?:\s|$)|[|>]|```|~~~|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$)|(?:[-*_] *){3,}$)/;

/**
 * The lines that hold something and are in no item: headings and comments do not count. A comment
 * that is not closed hides nothing.
 */
function linesLeft(text: string, taken: Set<number>): number {
  const bare = text.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ""));
  return bare.split("\n").filter((line, at) => {
    const words = line.trim();
    return words !== "" && !/^#{1,6}(?:\s|$)/.test(words) && !taken.has(at);
  }).length;
}

/**
 * The `- ` items of a list, each with the lines that continue it joined to one: the indented ones,
 * and the plain ones that follow with no empty line between. `left` counts what is in none.
 */
function items(text: string): { found: string[]; left: number } {
  const found: { indent: number; parts: string[] }[] = [];
  let item: (typeof found)[number] | null = null;
  let apart = false;
  const taken = new Set<number>();
  for (const [at, line] of text.split(/\r?\n/).entries()) {
    const words = line.trim();
    if (words === "") {
      apart = true;
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (item !== null && indent > item.indent) item.parts.push(words);
    else if (words.startsWith("- ")) {
      item = { indent, parts: [words.slice(2).trim()] };
      found.push(item);
    } else if (item !== null && !apart && !OWN_BLOCK.test(words)) item.parts.push(words);
    else item = null;
    if (item !== null) taken.add(at);
    apart = false;
  }
  return { found: found.map((i) => i.parts.join(" ")), left: linesLeft(text, taken) };
}

/** Adds the lines that the backlog does not hold yet and returns how many that were. */
function addToBacklog(path: string, lines: string[]): number {
  const old = readText(path) ?? "";
  const there = new Set(old.split("\n").map((line) => line.trimEnd()));
  const fresh = [...new Set(lines)].filter((line) => !there.has(line));
  if (fresh.length === 0) return 0;
  // Only added to, so what is there stays as it is.
  const gap = old === "" || old.endsWith("\n") ? "" : "\n";
  appendFileSync(path, `${gap}${fresh.join("\n")}\n`);
  return fresh.length;
}

/** Removes a lock that is too old to be held, also when its process number is in use again. */
function dropLeftLock(path: string): void {
  try {
    if (Date.now() - statSync(path).mtimeMs > LOCK_LEFT_MS) rmSync(path, { force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** Adds the request's follow-ups to the backlog: how many were new there, and lines not moved. */
async function moveFollowUps(ctx: Ctx, r: Request): Promise<{ moved: number; left: number }> {
  const text = readText(join(r.dir, "follow-ups.md"));
  if (text === null) return { moved: 0, left: 0 };
  const from = `(from ${r.id})`;
  const { found, left } = items(text);
  const lines = found.map((i) => (i.endsWith(from) ? `- ${i}` : `- ${i} ${from}`));
  // A folder of its own: the lock makes its folder private.
  const locks = join(ctx.root, ".build", "locks");
  dropLeftLock(join(locks, "backlog.lock"));
  // So that of two runs at once only one looks and adds at a time.
  const moved = await createState(locks).lock("backlog", async () =>
    addToBacklog(join(ctx.root, ".build", "backlog.md"), lines),
  );
  return { moved, left };
}

/** A developer's branch: never main or a request branch, never something git reads otherwise. */
const isTaskBranch = (name: string) =>
  name !== "" &&
  name !== "main" &&
  !name.startsWith("build/") &&
  !name.startsWith("-") &&
  // `a~1` and the like name a commit, not a branch.
  !/[\s~^:]|@\{/.test(name);

/**
 * A name that a shell takes as it is written. git allows `;`, `$(`, backticks and quotes, and the
 * names come from the board, so a command to copy is only ever made of these.
 */
const isPlainBranch = (name: string) => /^[A-Za-z0-9._/-]+$/.test(name);

/** Names the task branches that are still here. It removes none. */
async function leftOvers(ctx: Ctx, r: Request): Promise<void> {
  const lines: string[] = [];
  for (const row of boardRows(r)) {
    const branch = row.branch.replace(/^`(.*)`$/, "$1");
    if (!isTaskBranch(branch)) continue;
    const there = await gitRead(ctx, "rev-parse", "--verify", "-q", `refs/heads/${branch}`);
    if (there.code !== 0) continue;
    const then = isPlainBranch(branch)
      ? `look at it, then: request.sh cleanup ${r.id} ${branch}`
      : "its name has unusual characters, look at it by hand";
    lines.push(`left over: ${branch} (${row.task}, ${row.status}); ${then}`);
  }
  for (const line of lines.slice(0, LEFT_OVER)) ctx.out(answer(line));
  if (lines.length > LEFT_OVER) ctx.out(`... and ${lines.length - LEFT_OVER} more left over`);
}

const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The second line of the `issue` file: Linear answered about the issue, so it is not asked again. */
const FINISHED = "finished";

const dealtWith = (r: Request) =>
  (readText(join(r.dir, "issue")) ?? "").split(/\r?\n/).slice(1).includes(FINISHED);

function writeDealtWith(ctx: Ctx, r: Request, issue: string): void {
  try {
    const path = join(r.dir, "issue");
    const text = readText(path) ?? `${issue}\n`;
    appendFileSync(path, `${text.endsWith("\n") ? "" : "\n"}${FINISHED}\n`);
  } catch (error) {
    ctx.err(answer(`note: it was not written down that ${issue} was dealt with: ${why(error)}`));
  }
}

/** Sets the issue of a merged request to Done, once. */
async function setDone(ctx: Ctx, r: Request, id: string): Promise<{ done?: string; not?: string }> {
  if (dealtWith(r)) {
    ctx.err(answer(`note: ${id} was dealt with by an earlier finish and is unchanged in Linear`));
    return {};
  }
  const other = readRequests(ctx).find(
    (o) => o.id !== r.id && isOpen(o) && o.issue?.toUpperCase() === id.toUpperCase(),
  );
  if (other !== undefined) {
    const names = `the open request ${other.id} names it too`;
    ctx.err(answer(`note: ${id} is unchanged in Linear: ${names}`));
    return {};
  }
  // Closed before this run: someone else may work on the issue by now.
  const holder = isOpen(r) ? [] : ["holder=me"];
  const said = await linear(ctx, ["set", id, "state=done", "from=inReview,inProgress", ...holder]);
  const name = ctx.config.linear.states.done;
  // Someone, or Linear itself, moved or took the issue: that stands.
  const refused = said.line.startsWith("REFUSED ");
  if (said.code === 0 || refused) {
    if (refused) ctx.err(said.line);
    // The refusal says to restore it, which alone does not bring this command back to it.
    if (refused && said.line.includes("is archived in Linear")) {
      const then = `after restoring it, set it to ${name} by hand`;
      ctx.err(answer(`note: a later finish leaves ${id} as it is; ${then}`));
    }
    writeDealtWith(ctx, r, id);
    return refused ? {} : { done: `; ${id} is ${name}` };
  }
  // The answer line may cut the reason.
  ctx.err(said.line);
  const reason = said.line.replace(/^FAILED /, "");
  return { not: `${id} was not set to ${name}; run the same command again (${reason})` };
}

export const command: Command = {
  needsConfig: "optional",
  live: false,
  usage: `  devflow finish ID             after the merge: close it and move its follow-ups
  devflow finish ID [--milestone | --abandon | --no-pr | --handover]
  --milestone: get ready for the next one; --abandon: give up; --no-pr: a spike without a
  pull request; --handover: another builder takes it. Only a merged close sets the issue to Done`,
  async run(ctx, args) {
    const { id, ending } = parse(args);
    const r = readRequest(ctx, id);
    // Its branch is gone, so request.sh would now refuse.
    if (ending === "--handover" && r.status === "handed_over") {
      return ok(ctx, r.id, "was handed over already; nothing was done");
    }
    const result = await closeStep(ctx, r.id, ending);
    for (const line of result.lines.filter((l) => /^(?:CODEGRAPH_CALLS|OLD_TIP)=/.test(l))) {
      ctx.out(answer(line));
    }
    for (const line of result.err.filter((l) => l.startsWith("Note:"))) ctx.err(answer(line));
    if (result.rest === "branch_kept") {
      ctx.err(`note: ${r.branch} is checked out in another worktree and was kept`);
    }

    const next = ending === "--milestone";
    const done = next ? "is ready for the next milestone" : "is closed";
    const problems: string[] = [];
    let moved = 0;
    if (ending !== "--handover") {
      try {
        const followUps = await moveFollowUps(ctx, r);
        moved = followUps.moved;
        const { left } = followUps;
        if (left > 0) {
          const many = `${left} line${left === 1 ? "" : "s"}`;
          // Not moved by guess; the file stays in the request's folder.
          const file = `.build/requests/${r.id}/follow-ups.md`;
          ctx.err(
            answer(
              `note: not moved to the backlog: ${many} of ${file} (a follow-up starts with "- ")`,
            ),
          );
        }
      } catch (error) {
        // `next` cannot be run again; the last `finish` moves what is still there.
        const then = next ? "finish moves them at the end" : "run the same command again";
        problems.push(`the follow-ups were not moved to the backlog; ${then} (${why(error)})`);
      }
    }

    let issue = "";
    if (r.issue !== null) {
      if (ending !== undefined || !ctx.hasConfig) {
        ctx.err(answer(`note: ${r.issue} is unchanged in Linear`));
      } else {
        const { done, not } = await setDone(ctx, r, r.issue);
        issue = done ?? "";
        if (not !== undefined) problems.push(not);
      }
    }

    try {
      await leftOvers(ctx, r);
    } catch (error) {
      ctx.err(answer(`note: left over branches were not looked for: ${why(error)}`));
    }

    const [first] = problems;
    if (first !== undefined) {
      for (const problem of problems.slice(1)) ctx.err(answer(problem));
      throw new Failure(`${r.id} ${done}, but ${first}`);
    }
    const count = `${moved} follow-up${moved === 1 ? "" : "s"} moved to the backlog`;
    const what =
      ending === "--handover"
        ? "closed and handed over; its follow-ups stay in its folder"
        : `${next ? "ready for the next milestone" : "closed"}; ${count}${issue}`;
    ok(ctx, r.id, what);
  },
};
