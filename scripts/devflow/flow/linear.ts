// Runs one Linear command from a lifecycle command, in this process: the same rules, the same key
// handling and the same words as on the command line.
import { command as check } from "../commands/check.ts";
import type { Command, Ctx } from "../core/context.ts";
import { knownKeys } from "../core/key.ts";
import { answer, Refusal, redact, SetupRefusal, UsageError } from "../core/output.ts";
import { LINEAR_COMMANDS } from "../linear/commands/index.ts";
import { flushQueue } from "../linear/queue.ts";

export type LinearAnswer = { code: number; line: string };

/** What an error that a command threw says, as the command line answers it. */
export function answerOf(error: unknown): { code: number; line: string; details: string[] } {
  const message = error instanceof Error ? error.message : String(error);
  const details = (error as { details?: string[] } | null)?.details ?? [];
  if (error instanceof UsageError) return { code: 2, line: message, details };
  if (error instanceof Refusal) return { code: 1, line: `REFUSED ${message}`, details };
  const known = error instanceof Error && ["Failure", "LinearError"].includes(error.name);
  return { code: 1, line: known ? `FAILED ${message}` : `FAILED unexpected: ${message}`, details };
}

const ANSWER = /^(?:OK|REFUSED|FAILED) /;
/** The runs that ran a Linear command in a project with settings: only those may read a key. */
const reached = new WeakSet<Ctx>();
export const reachedLinear = (ctx: Ctx): boolean => reached.has(ctx);
/** The runs whose waiting changes have been sent. */
const flushed = new WeakSet<Ctx>();

/** `setupFails`: a refusal of the set-up is answered as a failure. */
async function run(
  ctx: Ctx,
  command: Command,
  args: string[],
  setupFails = false,
): Promise<LinearAnswer> {
  let line = "";
  const note = (text: string) => ctx.err(text);
  // Over `ctx`, not a copy of it: a copy would read the settings, state and key at once.
  const inner: Ctx = Object.create(ctx, {
    err: { value: note },
    out: {
      value: (text: string) => {
        if (!ANSWER.test(text)) return note(text);
        if (line !== "") note(line);
        line = text;
      },
    },
  });
  if (ctx.hasConfig) reached.add(ctx);
  try {
    if (command.live && !flushed.has(ctx)) {
      flushed.add(ctx);
      await flushQueue(inner);
    }
    await command.run(inner, args);
    return { code: 0, line };
  } catch (error) {
    const said = answerOf(error);
    // The error may quote a key this run never asked for.
    const keys = reachedLinear(ctx) ? knownKeys(ctx.env, ctx.cwd) : [];
    const hidden = (text: string) => answer(keys.reduce((t, key) => redact(t, key), text));
    for (const detail of said.details) note(hidden(detail));
    // It says nothing about the issue, so the command is to be run again.
    const failed = setupFails && error instanceof SetupRefusal;
    const line = failed ? said.line.replace(/^REFUSED /, "FAILED ") : said.line;
    return { code: said.code, line: hidden(line) };
  }
}

/** `args` as after `devflow linear`, such as ["set", "ACME-14", "state=done"]. */
export function linear(ctx: Ctx, args: string[]): Promise<LinearAnswer> {
  const [name = "", ...rest] = args;
  const command = LINEAR_COMMANDS.get(name);
  if (command === undefined) {
    return Promise.resolve({ code: 2, line: answer(`no Linear command "${name}"`) });
  }
  return run(ctx, command, rest, true);
}

/** The line that `devflow check` answers. */
export const linearCheck = (ctx: Ctx): Promise<LinearAnswer> => run(ctx, check, []);
