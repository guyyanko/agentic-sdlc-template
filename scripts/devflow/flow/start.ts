// `devflow start`: claim the issue, when one is named, then let request.sh make the branch and the
// folder, and begin the board. What can be checked is checked before the claim.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Command, Ctx } from "../core/context.ts";
import { answer, clean, Failure, ok, Refusal, UsageError } from "../core/output.ts";
import { linear } from "./linear.ts";
import { checkoutProblems, readRequest } from "./request.ts";
import { type StepResult, step, stepFailed } from "./run.ts";

// The patterns of request.sh, so that nothing is claimed for a request it would not make.
const SLUG = /^[a-z0-9][a-z0-9-]{1,40}$/;
export const KIND = /^(?:feat|bug-fix|refactor|security|infra-deploy|spike|chore)$/;
export const SIZE = /^(?:small|medium|large)$/;
const ISSUE = /^[A-Z][A-Z0-9]*-[1-9][0-9]*$/;
const OPTIONS = ["--kind", "--size", "--issue", "--area"];

type Asked = {
  slug: string;
  kind: string;
  size: string;
  issue: { id: string; area: string; again: boolean } | null;
};

function parse(args: string[]): Asked {
  const slugs: string[] = [];
  const options = new Map<string, string>();
  let again = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (!arg.startsWith("-")) {
      slugs.push(arg);
      continue;
    }
    if (arg === "--again") {
      if (again) throw new UsageError("--again is there twice");
      again = true;
      continue;
    }
    if (!OPTIONS.includes(arg)) throw new UsageError(`unknown option ${clean(arg, 40)}`);
    const value = args[++i];
    if (value === undefined || value === "" || value.startsWith("-")) {
      throw new UsageError(`${arg} needs a value`);
    }
    if (options.has(arg)) throw new UsageError(`${arg} is there twice`);
    options.set(arg, value);
  }
  const [slug] = slugs;
  if (slugs.length !== 1 || slug === undefined || !SLUG.test(slug)) {
    throw new UsageError("start takes one slug: 2 to 41 lowercase letters, digits and dashes");
  }
  const kind = options.get("--kind") ?? "";
  if (!KIND.test(kind)) {
    throw new UsageError(
      "--kind is feat, bug-fix, refactor, security, infra-deploy, spike or chore",
    );
  }
  const size = options.get("--size") ?? "";
  if (!SIZE.test(size)) throw new UsageError("--size is small, medium or large");
  const id = options.get("--issue");
  const area = options.get("--area");
  if (id === undefined) {
    if (area !== undefined || again) throw new UsageError("--area and --again go with --issue");
    return { slug, kind, size, issue: null };
  }
  if (!ISSUE.test(id)) throw new UsageError("--issue takes an issue id such as ACME-14");
  if (area === undefined) throw new UsageError("--issue needs --area");
  return { slug, kind, size, issue: { id, area, again } };
}

/** Claims the issue; a claim that is not OK ends the command with the claim's own answer. */
async function claim(ctx: Ctx, asked: Asked, issue: NonNullable<Asked["issue"]>): Promise<void> {
  if (!ctx.hasConfig) {
    throw new Refusal("this project has no devflow.config.json, so it has no Linear board");
  }
  // Known before the claim, so the issue is not held for a request that cannot be made.
  if (!existsSync(join(ctx.root, "scripts", "team", "request.sh"))) {
    throw new Refusal("this project has no scripts/team/request.sh");
  }
  const said = await linear(ctx, [
    "claim",
    issue.id,
    "--kind",
    asked.kind,
    "--size",
    asked.size,
    "--area",
    issue.area,
    ...(issue.again ? ["--again"] : []),
  ]);
  if (said.code === 2) throw new UsageError(said.line);
  if (said.code !== 0) {
    const why = said.line.replace(/^(?:REFUSED|FAILED) /, "");
    throw said.line.startsWith("REFUSED ") ? new Refusal(why) : new Failure(why);
  }
  // It may also say what blocks the issue.
  ctx.err(said.line);
}

/** `request.sh new`. When the issue is claimed already, its failure says so. */
async function make(ctx: Ctx, asked: Asked): Promise<StepResult> {
  const claimed = asked.issue?.id;
  let failed: Error & { details?: string[] };
  try {
    const result = await step(ctx, "new", asked.slug, "--kind", asked.kind, "--size", asked.size);
    if (result.ok) return result;
    failed = stepFailed(result);
  } catch (error) {
    failed = error as Error;
  }
  if (claimed === undefined) throw failed;
  const before = `${claimed} is claimed, but the request was not made: `;
  const after = "; fix it and run the same command with --again";
  // The reason is cut, never what to do next.
  const why = clean(failed.message, 190 - before.length - after.length);
  throw Object.assign(new Failure(`${before}${why}${after}`), { details: failed.details });
}

// No hint in a comment: `prompt` refuses a comment mark in the notes.
const notes = (id: string) => `# Notes for every prompt: ${id}

## All
`;

const board = (id: string) => `# Board: ${id}

| Task | Title | Group | Status | Rounds | Branch |
|---|---|---|---|---|---|
`;

/** Notes the issue with the request and begins its board and notes.md. */
function fill(ctx: Ctx, id: string, issue: string | undefined): { dir: string; branch: string } {
  const request = readRequest(ctx, id);
  if (issue !== undefined) writeFileSync(join(request.dir, "issue"), `${issue}\n`);
  for (const [name, text] of [
    ["board.md", board(id)],
    ["notes.md", notes(id)],
  ] as const) {
    try {
      writeFileSync(join(request.dir, name), text, { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  return request;
}

export const command: Command = {
  needsConfig: "optional",
  live: false,
  usage: `  devflow start SLUG --kind K --size S [--issue ID --area A,B]
  makes the branch build/<today>-SLUG, its folder, an empty board.md and notes.md
  --kind: feat, bug-fix, refactor, security, infra-deploy, spike or chore
  --size: small, medium or large
  --issue ID --area A,B: claims the issue in Linear first; --again: to go on with your own claim
  Example: devflow start sign-in --kind feat --size small --issue ACME-14 --area web`,
  async run(ctx, args) {
    const asked = parse(args);
    const [problem, ...more] = await checkoutProblems(ctx);
    if (problem !== undefined) throw new Refusal(problem, more);
    if (asked.issue !== null) await claim(ctx, asked, asked.issue);
    const result = await make(ctx, asked);
    for (const line of result.err.filter((l) => l.startsWith("Note:"))) ctx.err(answer(line));

    const issue = asked.issue?.id;
    const id = result.lines.findLast((line) => line.startsWith("ID="))?.slice(3);
    let request: { dir: string; branch: string };
    try {
      request = fill(ctx, id ?? "", issue);
    } catch (error) {
      const yours = issue === undefined ? "" : ` and ${issue} is yours`;
      const why = error instanceof Error ? error.message : String(error);
      const by = issue === undefined ? "board.md" : "issue and board.md";
      throw new Failure(
        `${id ?? asked.slug} was made${yours}, but its folder was not filled in; write ${by} by hand (${why})`,
      );
    }
    if (issue === undefined && ctx.hasConfig) ctx.err("note: no Linear issue is linked");
    ctx.out(clean(request.dir, 1000));
    const yours = issue === undefined ? "" : `; ${issue} is yours`;
    ok(ctx, id as string, `started on ${request.branch}${yours}`);
  },
};
