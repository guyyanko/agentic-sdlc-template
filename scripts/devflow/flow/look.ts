// `devflow look`: can a new request start here, or, with an id, what others change too. Changes
// nothing in the project.
import type { Command, Ctx } from "../core/context.ts";
import { clean, ok, Refusal, UsageError } from "../core/output.ts";
import { linearCheck } from "./linear.ts";
import { checkoutProblems, isOpen, readRequest, readRequests } from "./request.ts";
import { ghSignedIn, gitRead, type StepResult, step, stepFailed } from "./run.ts";

const OVERLAP_LINES = 20;
const OVERLAP = /^ *(?:BRANCH|AREA|CLAIM) /;
const SHARED = /^ *SHARED (.*)$/;
const NO_PR = "a request then ends without a pull request";

const say = (ctx: Ctx, text: string) => ctx.out(clean(text, 160));

/** At most 20 BRANCH, AREA and CLAIM lines, and every SHARED line. */
function printOverlap(ctx: Ctx, result: StepResult): void {
  let listed = 0;
  let more = 0;
  for (const line of result.lines) {
    if (SHARED.test(line)) say(ctx, line);
    else if (!OVERLAP.test(line)) continue;
    else if (listed < OVERLAP_LINES) {
      listed++;
      say(ctx, line);
    } else more++;
  }
  if (more > 0) say(ctx, `... and ${more} more`);
}

async function shared(ctx: Ctx, id: string): Promise<void> {
  const result = await step(ctx, "overlap", id);
  if (!result.ok) throw stepFailed(result);
  // Without a local branch nothing was compared, which is not "nothing shared".
  if (result.rest.includes("shared=n/a")) {
    throw new Refusal(`${id} has no local branch here to compare`);
  }
  printOverlap(ctx, result);
  const files = [...new Set(result.lines.flatMap((line) => SHARED.exec(line)?.[1] ?? []))];
  const what =
    files.length === 0
      ? "shares no file with another request"
      : `shares ${files.length} ${files.length === 1 ? "file" : "files"}: ${files.slice(0, 3).join(", ")}`;
  ok(ctx, `look ${id}`, what);
}

/** Its failure is a note: the work can go on without it. */
async function others(ctx: Ctx): Promise<void> {
  try {
    const result = await step(ctx, "overlap");
    if (result.ok) printOverlap(ctx, result);
    else {
      const why = `${result.word} ${result.rest}`.trim() || "request.sh failed";
      say(ctx, `overlap: not checked (${why})`);
    }
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    say(ctx, `overlap: not checked (${error.message})`);
  }
}

async function here(ctx: Ctx): Promise<void> {
  const reasons = await checkoutProblems(ctx);
  const head = (await gitRead(ctx, "symbolic-ref", "-q", "--short", "HEAD")).out.trim();
  const dirty = (await gitRead(ctx, "status", "--porcelain")).out.trim() !== "";
  say(ctx, `branch: ${head || "none (detached)"}, ${dirty ? "uncommitted work" : "clean"}`);
  const open = readRequests(ctx).filter(isOpen);
  say(ctx, `open requests: ${open.map((r) => r.id).join(", ") || "none"}`);
  const origin = (await gitRead(ctx, "remote get-url", "origin")).code === 0;
  say(ctx, origin ? "origin: yes" : `origin: none (${NO_PR})`);
  const signedIn = await ghSignedIn(ctx);
  say(ctx, signedIn ? "gh: signed in" : `gh: not signed in (${NO_PR})`);
  await others(ctx);
  if (ctx.hasConfig) {
    const check = await linearCheck(ctx);
    say(ctx, `linear: ${check.line}`);
    if (check.code !== 0) reasons.push(`linear: ${check.line}`);
  }
  const [first] = reasons;
  if (first !== undefined) throw new Refusal(`look: ${first}`, reasons);
  ok(ctx, "look", "you can start here");
}

export const command: Command = {
  needsConfig: "optional",
  live: false,
  usage: `  devflow look [ID]             can I start here; with ID: what others change too`,
  async run(ctx, args) {
    const [id] = args;
    if (args.length > 1 || id?.startsWith("-")) {
      throw new UsageError("look takes at most one request id");
    }
    if (id === undefined) await here(ctx);
    else await shared(ctx, readRequest(ctx, id).id);
  },
};
