// The one file that starts another program, and only from a fixed list: reading git commands,
// `gh auth status` and five commands of scripts/team/request.sh. Never through a shell, and no
// program sees a DEVFLOW_ variable.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Ctx } from "../core/context.ts";
import { answer, Failure, Refusal } from "../core/output.ts";

export const GIT_READS = [
  "status",
  "rev-parse",
  "symbolic-ref",
  "worktree list",
  "remote get-url",
  "rev-list",
  "merge-tree",
  "diff-tree",
] as const;
export const STEPS = ["overlap", "new", "pr", "next", "close"] as const;

export type Ran = { code: number; out: string; err: string };
export type GitRead = (typeof GIT_READS)[number];
export type Step = (typeof STEPS)[number];
export type StepResult = {
  ok: boolean;
  word: string;
  rest: string;
  lines: string[];
  err: string[];
};

const STDERR_LINES = 5;

function withoutOurs(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("DEVFLOW_")));
}

/** A program that cannot be started answers like one that failed. */
function start(ctx: Ctx, program: string, args: string[]): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(program, args, {
      cwd: ctx.root,
      env: withoutOurs(ctx.env),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      err += chunk;
    });
    child.on("error", (error) => resolve({ code: 127, out, err: `${err}${error.message}` }));
    child.on("close", (code) => resolve({ code: code ?? 1, out, err }));
  });
}

/**
 * `symbolic-ref` also writes, and git takes its options cut short (`--del`) and joined (`-qd`).
 * So only these words and one name are let through.
 */
const REF_OPTIONS = new Set(["-q", "--quiet", "--short"]);
const readsRef = (args: string[]) =>
  args.every((a) => !a.startsWith("-") || REF_OPTIONS.has(a)) &&
  args.filter((a) => !a.startsWith("-")).length === 1;

/** `rev-list` has many options. Only these are let through, spelled in full. */
const LIST_OPTIONS = new Set(["--first-parent", "--parents", "--max-count=1", "--format=%s"]);
const listsOnly = (args: string[]) => args.every((a) => !a.startsWith("-") || LIST_OPTIONS.has(a));

/**
 * `merge-tree` and `diff-tree` only in one form each: these options and two full commit ids.
 * `merge-tree --write-tree` writes loose objects, but no ref, index or file.
 */
const PAIRS: Partial<Record<(typeof GIT_READS)[number], string[]>> = {
  "merge-tree": ["--write-tree"],
  // Without the last one, a committed .gitmodules can hide a submodule.
  "diff-tree": ["-r", "--name-only", "--no-renames", "--ignore-submodules=none"],
};
const ofTwo = (options: string[], args: string[]) =>
  args.length === options.length + 2 &&
  options.every((option, i) => args[i] === option) &&
  args.slice(options.length).every((id) => /^[0-9a-f]{40}$/.test(id));

export async function gitRead(ctx: Ctx, what: GitRead, ...args: string[]): Promise<Ran> {
  const pair = PAIRS[what];
  const refused =
    (what === "symbolic-ref" && !readsRef(args)) ||
    (what === "rev-list" && !listsOnly(args)) ||
    (pair !== undefined && !ofTwo(pair, args));
  if (!GIT_READS.includes(what) || refused) {
    throw new Failure("this git command is not one that only reads");
  }
  // No optional locks: `status` would otherwise write the index. No replace objects: a replace ref
  // shows another commit here than the one that is pushed.
  const flags = ["--no-optional-locks", "--no-replace-objects"];
  return start(ctx, "git", [...flags, ...what.split(" "), ...args]);
}

export async function ghSignedIn(ctx: Ctx): Promise<boolean> {
  return (await start(ctx, "gh", ["auth", "status"])).code === 0;
}

const linesOf = (text: string) => text.split("\n").filter((line) => line !== "");

export async function step(ctx: Ctx, name: Step, ...args: string[]): Promise<StepResult> {
  if (!STEPS.includes(name)) throw new Failure("this request.sh command is not one that is run");
  const script = join(ctx.root, "scripts", "team", "request.sh");
  if (!existsSync(script)) throw new Refusal("this project has no scripts/team/request.sh");
  const ran = await start(ctx, "bash", [script, name, ...args]);
  const lines = linesOf(ran.out);
  const at = lines.findLastIndex((line) => line.startsWith("RESULT "));
  const [, , word = "", ...rest] = (lines[at] ?? "").split(" ");
  return {
    ok: ran.code === 0,
    word,
    rest: rest.join(" "),
    lines: lines.filter((_, i) => i !== at),
    err: linesOf(ran.err),
  };
}

/** What to throw for a step that did not work. Its `details` are for stderr. */
export function stepFailed(result: StepResult): Refusal | Failure {
  const details = [
    ...result.lines.filter((line) => line.startsWith("CONFLICT_FILE ")),
    ...result.err.slice(-STDERR_LINES),
  ].map((line) => answer(line));
  if (result.word === "REFUSED") {
    return new Refusal(result.rest || "request.sh refused", details);
  }
  // The answer line starts with FAILED already.
  const word = result.word === "FAILED" ? "" : result.word;
  const why = `${word} ${result.rest}`.trim();
  return Object.assign(new Failure(why || "request.sh failed without a result"), { details });
}
