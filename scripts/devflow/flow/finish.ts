// `devflow finish`: request.sh closes the request (or prepares the next milestone), then the
// follow-ups go to the backlog and the Linear issue is set to Done. Each step can be run again.
import { appendFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Command, Ctx } from "../core/context.ts";
import { answer, clean, Failure, ok, Refusal, UsageError } from "../core/output.ts";
import { createState } from "../core/state.ts";
import { linear } from "./linear.ts";
import { boardRows, type Request, readRequest, readText } from "./request.ts";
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

async function closeStep(ctx: Ctx, id: string, ending: string | undefined): Promise<StepResult> {
  const result =
    ending === "--milestone"
      ? await step(ctx, "next", id)
      : await step(ctx, "close", id, ...(ending === undefined ? [] : [ending]));
  if (result.ok) return result;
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
 * The `- ` items of a list, each with the lines that continue it joined to one: the indented ones,
 * and the plain ones that follow with no empty line between.
 */
function items(text: string): string[] {
  const found: { indent: number; parts: string[] }[] = [];
  let item: (typeof found)[number] | null = null;
  let apart = false;
  for (const line of text.split(/\r?\n/)) {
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
    apart = false;
  }
  return found.map((i) => i.parts.join(" "));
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

/** Adds the request's follow-ups to the backlog and returns how many were new there. */
async function moveFollowUps(ctx: Ctx, r: Request): Promise<number> {
  const text = readText(join(r.dir, "follow-ups.md"));
  if (text === null) return 0;
  const from = `(from ${r.id})`;
  const lines = items(text).map((i) => (i.endsWith(from) ? `- ${i}` : `- ${i} ${from}`));
  // A folder of its own: the lock makes its folder private.
  const locks = join(ctx.root, ".build", "locks");
  dropLeftLock(join(locks, "backlog.lock"));
  // So that of two runs at once only one looks and adds at a time.
  return createState(locks).lock("backlog", async () =>
    addToBacklog(join(ctx.root, ".build", "backlog.md"), lines),
  );
}

/** A developer's branch: never main or a request branch, never something git reads otherwise. */
const isTaskBranch = (name: string) =>
  name !== "" &&
  name !== "main" &&
  !name.startsWith("build/") &&
  !name.startsWith("-") &&
  // `a~1` and the like name a commit, not a branch.
  !/[\s~^:]|@\{/.test(name);

/** Names the task branches that are still here. It removes none. */
async function leftOvers(ctx: Ctx, r: Request): Promise<void> {
  const lines: string[] = [];
  for (const row of boardRows(r)) {
    const branch = row.branch.replace(/^`(.*)`$/, "$1");
    if (!isTaskBranch(branch)) continue;
    const there = await gitRead(ctx, "rev-parse", "--verify", "-q", `refs/heads/${branch}`);
    if (there.code !== 0) continue;
    lines.push(
      `left over: ${branch} (${row.task}, ${row.status}); look at it, then: request.sh cleanup ${r.id} ${branch}`,
    );
  }
  for (const line of lines.slice(0, LEFT_OVER)) ctx.out(answer(line));
  if (lines.length > LEFT_OVER) ctx.out(`... and ${lines.length - LEFT_OVER} more left over`);
}

const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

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
        moved = await moveFollowUps(ctx, r);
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
        const said = await linear(ctx, ["set", r.issue, "state=done", "from=inReview,inProgress"]);
        const name = ctx.config.linear.states.done;
        if (said.code === 0) issue = `; ${r.issue} is ${name}`;
        // Someone, or Linear itself, moved the issue: that stands.
        else if (said.line.startsWith("REFUSED ")) ctx.err(said.line);
        else {
          const reason = said.line.replace(/^FAILED /, "");
          problems.push(
            `${r.issue} was not set to ${name}; run the same command again (${reason})`,
          );
        }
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
