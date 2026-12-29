// The devflow command line: finds the command, gives it its context and turns what it throws into
// one answer line and an exit code.
// Run with Node 24: node scripts/devflow/cli.ts --help
import { command as check } from "./commands/check.ts";
import { command as install } from "./commands/install.ts";
import { type Command, type Ctx, createContext, type Io } from "./core/context.ts";
import { knownKeys } from "./core/key.ts";
import { answer, redact } from "./core/output.ts";
import { command as finish } from "./flow/finish.ts";
import { answerOf, reachedLinear } from "./flow/linear.ts";
import { command as look } from "./flow/look.ts";
import { command as prompt } from "./flow/prompt.ts";
import { command as publish } from "./flow/publish.ts";
import { command as read } from "./flow/read.ts";
import { command as start } from "./flow/start.ts";
import { command as status } from "./flow/status.ts";
import { LINEAR_COMMANDS } from "./linear/commands/index.ts";
import { flushQueue } from "./linear/queue.ts";

export type { Io };

export const HELP = `devflow: a request from start to finish, and the project board, in short answers
  devflow look [ID]             can I start here; with ID: what others change too
  devflow start SLUG --kind K --size S [--issue ID --area A,B]
  devflow status [ID]           open requests, what waits for the person, the backlog
  devflow read ID/T3|DOC [SECTION]   one section of a file: a Summary, or a part of a document
  devflow prompt NAME ID [T3]   write an agent's whole prompt to a file; no NAME: the names
  devflow publish ID --title T  check that it is ready, then open the pull request
  devflow finish ID             after the merge: close it and move its follow-ups
  devflow check                 is the key there, does Linear answer, who am I
  devflow linear <command>      read and change the Linear board
  devflow install DIR           copy this tool into a project, or update it there
Help: devflow linear --help, or any command with --help
Answers: OK, REFUSED or FAILED on one line. Exit codes: 0 ok, 1 refused or failed, 2 usage`;

export const LINEAR_HELP = `devflow linear <command>        (text always comes from a FILE)
  board [mine|inflight|needs]   one line per issue
  next                          the next issue to pick up, with reasons
  show ID [SECTION|body]        one issue, one "## Section", or the description in a file
  find WORDS                    search the local copy
  claim ID --kind K [--size S] --area A,B [--again]
  new "TITLE" --type T [--parent ID] [--project P] [--milestone M] [--priority P] [--body FILE]
      [--kind K] [--size S] [--area A,B] [--label L] [--blocked-by ID]
  set ID [state="..."] [+label] [-label] [blocked-by=ID] [assignee=me|none]
      [body=FILE | section=FILE] [from=STATE,...]
  comment ID FILE
  doc get|put PROJECT|ID "TITLE" FILE
  project create "NAME" [--body FILE]
  project start "NAME"
  project update "NAME" FILE [--health onTrack|atRisk|offTrack]
  project milestones "NAME"
  project milestone "NAME" "TITLE" [--date YYYY-MM-DD]
  project complete "NAME"
  setup [--check]               create missing labels; never rename or remove`;

const TOP = new Map<string, Command>([
  ["look", look],
  ["start", start],
  ["status", status],
  ["read", read],
  ["prompt", prompt],
  ["publish", publish],
  ["finish", finish],
  ["check", check],
  ["install", install],
]);

const hideKeys = (line: string, keys: Iterable<string>) =>
  [...keys].reduce((l, key) => redact(l, key), redact(line, null));

const wantsHelp = (args: string[]) => args.includes("--help") || args.includes("-h");

/** Returns the exit code; never exits. Every line of both streams is redacted. */
export async function main(argv: string[], io: Io): Promise<number> {
  const keys = new Set<string>();
  const direct = io.env.DEVFLOW_LINEAR_KEY?.trim();
  if (direct) keys.add(direct);
  const hide = (line: string) => hideKeys(line, keys);
  const safe: Io = {
    ...io,
    out: (line) => io.out(hide(line)),
    err: (line) => io.err(hide(line)),
  };
  const print = (text: string, to: (line: string) => void) => {
    for (const line of text.split("\n")) to(line);
  };

  const inLinear = argv[0] === "linear";
  const [name, ...args] = inLinear ? argv.slice(1) : argv;
  const help = inLinear ? LINEAR_HELP : HELP;
  if (name === "--help" || name === "-h" || (name === undefined && !inLinear)) {
    print(help, safe.out);
    return 0;
  }
  const command = name === undefined ? undefined : (inLinear ? LINEAR_COMMANDS : TOP).get(name);
  if (command === undefined) {
    print(help, safe.err);
    return 2;
  }
  if (wantsHelp(args)) {
    print(command.usage, safe.out);
    return 0;
  }

  let ctx: Ctx | null = null;
  try {
    ctx = createContext(safe, command.needsConfig, (key) => keys.add(key));
    if (command.live) await flushQueue(ctx);
    await command.run(ctx, args);
    return 0;
  } catch (error) {
    // The error may quote a key this run never asked for, so look for all of them. A lifecycle
    // command opens no key file unless it ran a Linear command.
    if (command.needsConfig !== "optional" || (ctx !== null && reachedLinear(ctx))) {
      for (const key of knownKeys(io.env, io.cwd)) keys.add(key);
    }
    const { code, line, details } = answerOf(error);
    const shown = (text: string) => answer(hide(text));
    for (const detail of details) safe.err(shown(detail));
    if (code === 2) {
      safe.err(shown(line));
      print(command.usage, safe.err);
    } else safe.out(shown(line));
    return code;
  }
}

if (import.meta.main) {
  // A reader that stops early (head) is not a failure.
  process.stdout.on("error", () => {});
  process.stderr.on("error", () => {});
  // Last resort: an error outside any command still prints no stack and no key.
  process.on("uncaughtException", (error) => {
    const message = error instanceof Error ? error.message : String(error);
    // Redacted before it is cut to one answer line.
    const line = hideKeys(`FAILED unexpected: ${message}`, knownKeys(process.env, process.cwd()));
    process.stdout.write(`${answer(line)}\n`);
    process.exit(1);
  });
  process.exitCode = await main(process.argv.slice(2), {
    cwd: process.cwd(),
    env: process.env,
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
  });
}
